import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { prepareDatabase } from './schema'

import type { SqlDatabase } from './types'

/**
 * Opens the SQLite file on a laptop or a server.
 *
 * Only this function knows about Node: the schema and the migrations live in
 * `schema.ts` and run against any `SqlDatabase`, so the WebAssembly build in
 * the phone shell applies exactly the same ones.
 */
export function openDatabase(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  prepareDatabase(db)
  return db
}
