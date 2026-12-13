/**
 * The database surface the server core actually uses.
 *
 * Every store here was written against `node:sqlite`'s `DatabaseSync`, and the
 * probe on a phone showed that `@sqlite.org/sqlite-wasm` offers the same
 * synchronous shape. Declaring the surface in one place, instead of importing
 * `node:sqlite` in six files, is what lets the same stores run on a laptop and
 * inside a Web Worker: `db/database.ts` hands them a `node:sqlite` handle and
 * `db/wasm.ts` hands them a sqlite-wasm one.
 *
 * The return types are `unknown` on purpose. `node:sqlite` returns `unknown`
 * for `get` and `unknown[]` for `all`, and every call site already narrows
 * with an `as` cast to its own row shape. Keeping that means `DatabaseSync`
 * satisfies this interface structurally — no wrapper on the desktop — and the
 * existing casts stay valid.
 *
 * A statement is single-use: prepare it, call one of `get` / `all` / `run`
 * once, and drop it. sqlite-wasm has no garbage collector for native
 * statement handles, so the WebAssembly implementation finalizes the statement
 * in each call; a second call on the same statement would fail there.
 */

/** A value SQLite can bind. Mirrors `node:sqlite`'s `SQLInputValue`. */
export type SqlValue = string | number | bigint | Uint8Array | null

export interface SqlStatement {
  /** First row, or `undefined` when the query matched nothing. */
  get(...values: SqlValue[]): unknown
  /** Every row. An empty array when nothing matched. */
  all(...values: SqlValue[]): unknown[]
  /**
   * Executes the statement and discards any rows.
   *
   * The result is void even though `node:sqlite` returns change counts: no
   * call site in this codebase reads them, so the WebAssembly implementation
   * does not have to provide them and nobody can start depending on one
   * implementation's answer.
   */
  run(...values: SqlValue[]): void
}

export interface SqlDatabase {
  prepare(sql: string): SqlStatement
  /** Runs every statement in `sql`. Throws on the first error. */
  exec(sql: string): void
  close(): void
}
