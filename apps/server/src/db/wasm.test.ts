import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { describe, expect, it } from 'vitest'

import { openDatabase } from './database'
import { prepareDatabase } from './schema'
import { wrapSqliteWasm } from './wasm'

import type { SqlDatabase } from './types'
import type { SqliteWasmModule } from './wasm'

/**
 * The stores and migrations against the WebAssembly implementation.
 *
 * The desktop tests exercise `node:sqlite`; this file points the same code at
 * `db/wasm.ts`, because "the stores depend on an interface" only means
 * something if the second implementation actually runs them.
 *
 * In memory, under Node. The two things that only exist on a phone are not
 * here: OPFS (`openOpfsDatabase`), and a database file that survives a restart.
 * The Node build of sqlite-wasm registers a `unix` VFS but cannot open any real
 * file (`SQLITE_CANTOPEN`, relative and absolute paths alike), so WAL and the
 * second launch are covered by the on-device probe rather than by this suite.
 * Everything those two share with this file — statement finalization,
 * zero-argument statements, transactions, the schema and its migrations — runs
 * here.
 */

const sqlite3 = await sqlite3InitModule() as unknown as SqliteWasmModule

function openWasm(): SqlDatabase {
  return wrapSqliteWasm(new sqlite3.oo1.DB(':memory:'))
}

describe('schema and migrations on sqlite-wasm', () => {
  it('applies the project schema verbatim', () => {
    const db = openWasm()
    // What openOpfsDatabase does on a phone, minus the OPFS pool.
    db.exec('PRAGMA locking_mode=exclusive')
    prepareDatabase(db)

    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>
    const names = tables.map(row => row.name)
    const expectedTables = [
      'memories', 'memory_suppressions', 'memory_extraction_jobs', 'messages',
      'conversations', 'life_events', 'relationship_state', 'life_share_queue',
      'memories_fts', 'model_usage', 'messages_fts', 'conversation_contexts', 'backup_snapshots', 'custom_characters', 'attachment_summaries',
    ]
    for (const table of expectedTables)
      expect(names).toContain(table)
    expect(names).toHaveLength(33)
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 15 })
    // An in-memory database cannot use a journal file, so the schema's
    // `PRAGMA journal_mode = WAL` reports `memory` here and WAL on a phone.
    expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'memory' })
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
    db.close()
  })

  it('reaches the same schema version and tables as node:sqlite', () => {
    const node = openDatabase(':memory:')
    const wasm = openWasm()
    wasm.exec('PRAGMA locking_mode=exclusive')
    prepareDatabase(wasm)

    const list = (db: SqlDatabase) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>)
      .map(row => row.name)
    expect(list(wasm)).toEqual(list(node))
    expect(wasm.prepare('PRAGMA user_version').get()).toEqual(node.prepare('PRAGMA user_version').get())
    node.close()
    wasm.close()
  })
})

describe('statement wrapper', () => {
  it('reads zero-argument statements, which oo1 refuses to bind', () => {
    const db = openWasm()
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)')
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').all()).toEqual([{ n: 0 }])
    db.close()
  })

  it('binds values, returns undefined for no row, and an empty array for no rows', () => {
    const db = openWasm()
    db.exec('CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER, b BLOB, s TEXT)')
    db.prepare('INSERT INTO t (id, n, b, s) VALUES (?, ?, ?, ?)').run('a', 1, new Uint8Array([1, 2]), null)

    expect(db.prepare('SELECT id, n, s FROM t WHERE id = ?').get('a')).toEqual({ id: 'a', n: 1, s: null })
    expect(db.prepare('SELECT id FROM t WHERE id = ?').get('missing')).toBeUndefined()
    expect(db.prepare('SELECT id FROM t WHERE id = ?').all('missing')).toEqual([])
    expect((db.prepare('SELECT b FROM t WHERE id = ?').get('a') as { b: Uint8Array }).b).toEqual(new Uint8Array([1, 2]))
    db.close()
  })

  it('reads column names from SELECT *', () => {
    const db = openWasm()
    db.exec('CREATE TABLE t (first TEXT, second INTEGER)')
    db.prepare('INSERT INTO t (first, second) VALUES (?, ?)').run('x', 2)
    expect(db.prepare('SELECT * FROM t').get()).toEqual({ first: 'x', second: 2 })
    db.close()
  })

  it('does not leak statement handles across many calls', () => {
    const db = openWasm()
    db.exec('CREATE TABLE t (n INTEGER)')
    // A store writes once per turn for the life of the app; if statements were
    // never finalized the handle count would grow with every call.
    for (let index = 0; index < 500; index += 1)
      db.prepare('INSERT INTO t (n) VALUES (?)').run(index)
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 500 })
    expect((db as unknown as { openStatementCount?: () => number }).openStatementCount?.() ?? 0).toBe(0)
    db.close()
  })

  it('rolls back and commits like LifeEngine does', () => {
    const db = openWasm()
    db.exec('CREATE TABLE t (n INTEGER)')
    db.exec('BEGIN IMMEDIATE')
    db.prepare('INSERT INTO t (n) VALUES (?)').run(1)
    db.exec('ROLLBACK')
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 0 })
    db.exec('BEGIN IMMEDIATE')
    db.prepare('INSERT INTO t (n) VALUES (?)').run(1)
    db.exec('COMMIT')
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 1 })
    db.close()
  })

  it('keeps millisecond timestamps exact', () => {
    const db = openWasm()
    db.exec('CREATE TABLE t (at INTEGER NOT NULL)')
    const now = Date.now()
    db.prepare('INSERT INTO t (at) VALUES (?)').run(now)
    // A timestamp that came back as a float or lost precision would break every
    // ordering and freshness calculation in the stores.
    expect(db.prepare('SELECT at FROM t').get()).toEqual({ at: now })
    db.close()
  })
})
