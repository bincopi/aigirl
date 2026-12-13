/**
 * The `SqlDatabase` implementation over `@sqlite.org/sqlite-wasm`.
 *
 * This is what the phone shell uses: the same stores, the same schema and the
 * same migrations as the desktop, on a database that lives in the browser's
 * origin-private file system. Nothing in here is loaded on the desktop — the
 * module is only imported by the Web Worker entry — so the laptop never
 * downloads the WASM binary.
 *
 * Three differences from `node:sqlite` are handled here, all found on a phone:
 *
 * 1. **WAL needs exclusive locking.** The WASM build has no shared memory, so
 *    it cannot coordinate the `-shm` file WAL needs. `PRAGMA journal_mode=WAL`
 *    is silently ignored without it, and a database that was ever put into WAL
 *    mode fails to open at all (`SQLITE_CANTOPEN`). The pragma therefore runs
 *    first, on every open, before the schema is applied.
 * 2. **Statements must be finalized.** `node:sqlite` relies on garbage
 *    collection; sqlite-wasm does not have a collector for native handles, so
 *    each of `get` / `all` / `run` finalizes the statement it used. That is why
 *    `SqlStatement` is single-use.
 * 3. **Binding an empty list throws.** oo1 rejects `bind([])` on a statement
 *    without parameters, and the stores call `prepare('PRAGMA user_version').get()`
 *    with no arguments, so binding is skipped for a zero-argument call.
 */

import { prepareDatabase } from './schema'

import type { SqlDatabase, SqlStatement, SqlValue } from './types'

/**
 * The subset of oo1 this adapter touches.
 *
 * Declared rather than imported from the package: the package ships its types
 * as `.d.mts`, which `verbatimModuleSyntax` and the Node resolver do not pick
 * up the same way, and pinning the surface here documents exactly how much of
 * sqlite-wasm the server depends on.
 */
interface Oo1Statement {
  bind(values: SqlValue[]): unknown
  step(): boolean
  get(index: number): unknown
  getColumnNames(): string[]
  finalize(): unknown
}

interface Oo1Database {
  prepare(sql: string): Oo1Statement
  exec(sql: string): unknown
  close(): void
}

interface Oo1DbConstructor {
  new (filename: string, flags?: string): Oo1Database
}

interface PoolUtil {
  OpfsSAHPoolDb: Oo1DbConstructor
}

export interface SqliteWasmModule {
  oo1: {
    DB: Oo1DbConstructor
  }
  installOpfsSAHPoolVfs(options?: {
    name?: string
    directory?: string
    initialCapacity?: number
  }): Promise<PoolUtil>
}

type SqlRow = Record<string, unknown>

function wrapStatement(statement: Oo1Statement): SqlStatement {
  const readRow = (): SqlRow => {
    const names = statement.getColumnNames()
    const row: SqlRow = {}
    for (let index = 0; index < names.length; index += 1)
      row[names[index]!] = statement.get(index)
    return row
  }
  // oo1 rejects bind([]) on a statement without parameters, and the stores
  // prepare such statements often (`PRAGMA user_version`, `PRAGMA table_info`).
  const bind = (values: SqlValue[]) => {
    if (values.length > 0)
      statement.bind(values)
  }
  const release = () => {
    statement.finalize()
  }
  return {
    get(...values) {
      bind(values)
      try {
        return statement.step() ? readRow() : undefined
      }
      finally {
        release()
      }
    },
    all(...values) {
      bind(values)
      try {
        const rows: SqlRow[] = []
        while (statement.step())
          rows.push(readRow())
        return rows
      }
      finally {
        release()
      }
    },
    run(...values) {
      bind(values)
      try {
        statement.step()
      }
      finally {
        release()
      }
    },
  }
}

/**
 * Wraps an open oo1 handle.
 *
 * Does not open anything itself, so the same wrapper serves an OPFS database
 * on a phone and an in-memory one under Node, where the test suite runs the
 * stores against this implementation.
 */
export function wrapSqliteWasm(db: Oo1Database): SqlDatabase {
  return {
    prepare: sql => wrapStatement(db.prepare(sql)),
    exec: sql => {
      db.exec(sql)
    },
    close: () => db.close(),
  }
}

/**
 * Opens a database in the origin-private file system, for the phone.
 *
 * The pool VFS does not need cross-origin isolation headers, which the
 * WebView's local server does not send. Capacity has to cover the database,
 * its journal and the temporary files SQLite creates: four slots per database
 * is the smallest number that survived every section of the probe.
 *
 * The schema is applied here, not by the caller, for the same reason the
 * exclusive-locking pragma is: it must happen on every open, before any store
 * touches a table. The caller gets a database that is ready to use, and a
 * failed migration fails the boot rather than the first chat message.
 */
export async function openOpfsDatabase(
  sqlite3: SqliteWasmModule,
  filename: string,
  options: { name?: string, directory?: string, capacity?: number } = {},
): Promise<SqlDatabase> {
  const name = options.name ?? 'aigirl'
  const pool = await sqlite3.installOpfsSAHPoolVfs({
    name,
    directory: options.directory ?? `.${name}`,
    initialCapacity: options.capacity ?? 4,
  })
  const db = new pool.OpfsSAHPoolDb(filename)
  // Before anything else: see the note on WAL at the top of this file.
  db.exec('PRAGMA locking_mode=exclusive')
  const wrapped = wrapSqliteWasm(db)
  prepareDatabase(wrapped)
  return wrapped
}
