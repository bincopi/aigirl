import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { AttachmentStore } from '../attachments/store'
import { openDatabase } from '../db/database'
import { prepareDatabase } from '../db/schema'
import { wrapSqliteWasm } from '../db/wasm'
import { bootPhone } from '../phone/app'

import type { SqliteWasmModule } from '../db/wasm'

/**
 * The phone entry, exercised under Node.
 *
 * `bootPhone` is deliberately free of `node:` imports and of anything that only
 * exists on a phone, so this file can boot the whole app — Hono routes, every
 * store, schema and migrations — on an in-memory WebAssembly database and talk
 * to it over `app.request`. That is the closest this suite can get to the
 * Worker without a WebView; what it does not cover (OPFS, the transport, the
 * packed APK) was verified on a device by the probe.
 */

const sqlite3 = await sqlite3InitModule() as unknown as SqliteWasmModule

const temporaryDirectories: string[] = []

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'aigirl-phone-'))
  temporaryDirectories.push(directory)
  return directory
}

function boot(settings: Record<string, string> = {}) {
  const database = wrapSqliteWasm(new sqlite3.oo1.DB(':memory:'))
  prepareDatabase(database)
  return bootPhone({
    database,
    settings: { OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: 'https://api.example.com/v1', ...settings },
    attachmentStore: new AttachmentStore(tempDir()),
  })
}

describe('phone app', () => {
  it('boots the desktop app on a WebAssembly database', async () => {
    const { app, hub } = boot()

    const response = await app.request('/api/v1/health')
    const body = await response.json() as { character: { name: string }, model: { configured: boolean } }

    expect(response.status).toBe(200)
    expect(body.character.name).toBe('樱岛麻衣')
    expect(body.model.configured).toBe(true)
    expect(hub.availableIds).toContain('mai')
  })

  it('applies the schema before the first request', async () => {
    const { runtime } = boot()
    // A store reading a table that never existed would throw; the fact that it
    // answers at all is the assertion.
    const stats = await runtime.memoryStore.stats()
    expect(stats.active).toBe(0)
  })

  it('runs the life simulation, which writes several tables in one turn', async () => {
    const { app } = boot()
    const response = await app.request('/api/v1/life/today')
    const body = await response.json() as { plan: unknown[] }
    expect(response.status).toBe(200)
    expect(body.plan.length).toBeGreaterThan(0)
  })

  it('reports speech as unavailable when the build supplies no provider', async () => {
    const { runtime } = boot()
    expect(runtime.speech.serverTts).toBe(false)
    expect(runtime.speech.active.available).toBe(false)
  })

  it('stores and serves an attachment through the same route as the desktop', async () => {
    const { app } = boot()
    const upload = await app.request('/api/v1/attachments', {
      method: 'POST',
      body: (() => {
        const form = new FormData()
        form.append('file', new File(['你好，附件'], 'note.txt', { type: 'text/plain' }))
        return form
      })(),
    })
    expect(upload.status).toBe(200)
    const { attachment } = await upload.json() as { attachment: { id: string } }

    const download = await app.request(`/api/v1/attachments/mai/${attachment.id}`)
    expect(download.status).toBe(200)
    expect(await download.text()).toBe('你好，附件')
  })

  it('answers a chat turn with the fixed sleep notice instead of the model', async () => {
    // The model client is configured, but she is asleep at 02:00 in her time
    // zone, so this exercises the route without a network call at any hour the
    // suite happens to run.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-28T02:00:00+08:00'))
    try {
      const { app } = boot()
      const response = await app.request('/api/v1/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: '在吗' }] }),
      })
      expect(response.status).toBe(200)
      const text = await response.text()
      expect(text.length).toBeGreaterThan(0)
    }
    finally {
      vi.useRealTimers()
    }
  })
})

afterAll(() => {
  for (const directory of temporaryDirectories.splice(0, temporaryDirectories.length))
    rmSync(directory, { recursive: true, force: true })
})
