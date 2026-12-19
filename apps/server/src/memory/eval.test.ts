import { readFile } from 'node:fs/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { openDatabase } from '../db/database'
import { SqliteMemoryStore } from './sqlite-store'

interface EvalCase {
  id: string
  kind: string
  seed: Array<{ type: string, description: string, body: string, tags: string[] }>
  query: string
  expect: string[]
}

/**
 * Chinese memory evaluation set (docs/memory-eval.json): recall, temporal,
 * negation, third-party, joke, hypothetical, conflict and no-match cases.
 * Seeds each case in isolation and checks the expected fact surfaces.
 */
describe('memory evaluation set', () => {
  it('recalls expected facts and stays quiet on no-match', async () => {
    const raw = await readFile(join(process.cwd(), '../../docs/memory-eval.json'), 'utf8')
      .catch(() => readFile(join(process.cwd(), 'docs/memory-eval.json'), 'utf8'))
    const dataset = JSON.parse(raw) as { cases: EvalCase[] }
    expect(dataset.cases.length).toBeGreaterThanOrEqual(30)

    let passed = 0
    const failures: string[] = []
    for (const testCase of dataset.cases) {
      const directory = await mkdtemp(join(tmpdir(), 'aigirl-eval-'))
      const database = openDatabase(join(directory, 'memory.db'))
      try {
        const store = new SqliteMemoryStore(database)
        for (const seed of testCase.seed) {
          await store.write({
            type: seed.type as never,
            description: seed.description,
            body: seed.body,
            tags: seed.tags,
            source: 'manual',
          })
        }
        const results = await store.search({ text: testCase.query, limit: 5 })
        const text = results.map(item => `${item.memory.description} ${item.memory.body}`).join('\n')
        const ok = testCase.expect.length === 0
          ? results.length === 0 || !testCase.seed.some(seed => text.includes(seed.description))
          : testCase.expect.every(expected => text.includes(expected))
        if (ok)
          passed += 1
        else
          failures.push(testCase.id)
      }
      finally {
        database.close()
        await rm(directory, { recursive: true, force: true })
      }
    }
    // Record the score in the failure message when it regresses.
    expect(passed, `failed: ${failures.join(', ')}`).toBeGreaterThanOrEqual(
      Math.ceil(dataset.cases.length * 0.85),
    )
  }, 60_000)
})
