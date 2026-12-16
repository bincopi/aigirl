/**
 * Moving a desktop database into the phone app.
 *
 * Self-use only: the laptop and the phone belong to the same person, so the
 * files this reads are the user's own data, not untrusted uploads. Even so the
 * read side is deliberately narrow — a small header, then only the tables this
 * app owns — because a half-written or foreign SQLite file must fail with a
 * sentence, not a stack trace.
 *
 * The format is a JSON envelope rather than the `.db` file itself. Copying the
 * SQLite file across would mean the phone's savepoint pool has to import a WAL
 * database it did not create, and the pool is the one part of sqlite-wasm the
 * on-device probe found fragile. A JSON export is also readable and diffable,
 * which matters for a file the user is about to copy by hand.
 *
 * What travels: memories with their version history, suppression fingerprints
 * for forgotten/rejected facts (never their plaintext), pending extraction
 * jobs (completed jobs have their copied payload cleared), the relationship and
 * character state, the conversation and its messages, the life simulation
 * (clock, days, events, threads, share queue). What does not: attachments —
 * the desktop keeps none of this machine's messages they reference, and the
 * bytes live outside the database anyway.
 */

import type { SqlDatabase, SqlValue } from '../db/types'

export const EXPORT_FORMAT = 'aigirl-backup'
export const EXPORT_VERSION = 1

/**
 * Tables in an order that respects foreign keys (parents first).
 *
 * `meta` is intentionally absent: it holds migration bookkeeping for the
 * machine that wrote the file, and the phone computes its own.
 */
const TABLES = [
  'conversations',
  'messages',
  'memories',
  'memory_versions',
  'memory_relations',
  'memory_suppressions',
  'memory_extraction_jobs',
  'character_state',
  'relationship_state',
  'relationship_shifts',
  'life_clock',
  'life_days',
  'life_events',
  'life_threads',
  'life_share_queue',
] as const

type TableName = (typeof TABLES)[number]

export interface BackupEnvelope {
  format: typeof EXPORT_FORMAT
  version: number
  /** When the file was written, for the confirmation screen. */
  exportedAt: number
  /** Character ids present in the file, so the UI can say who is coming over. */
  characters: string[]
  tables: Partial<Record<TableName, Array<Record<string, SqlValue>>>>
}

/** A row count per table, for the "what will be imported" summary. */
export type BackupCounts = Partial<Record<TableName, number>>

const INSERT_CHUNK = 200

function tableColumns(db: SqlDatabase, table: TableName): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  return rows.map(row => row.name)
}

/**
 * Reads every table into a plain object.
 *
 * Columns are taken from the *live* schema and rows are emitted as means of
 * those columns, so a file written by an older build imports into a newer one
 * without the reader knowing which columns once existed: missing ones stay
 * absent and the insert falls back to the column's default.
 */
/**
 * Remove plaintext copies of deleted memories from a table set.
 *
 * Current builds purge forgotten/rejected rows immediately, but an older
 * database or backup can still carry status='deleted' rows plus their version
 * snapshots. Neither exporting nor importing may resurrect that plaintext.
 */
function stripDeletedMemories(
  tables: BackupEnvelope['tables'],
): BackupEnvelope['tables'] {
  const memories = tables.memories ?? []
  const deletedIds = new Set(
    memories
      .filter(row => row.status === 'deleted')
      .map(row => row.id)
      .filter((id): id is string => typeof id === 'string'),
  )
  if (deletedIds.size === 0)
    return tables
  return {
    ...tables,
    memories: memories.filter(row => row.status !== 'deleted'),
    memory_versions: (tables.memory_versions ?? []).filter(row => (
      typeof row.memory_id !== 'string' || !deletedIds.has(row.memory_id)
    )),
    memory_relations: (tables.memory_relations ?? []).filter(row => (
      (typeof row.from_memory_id !== 'string' || !deletedIds.has(row.from_memory_id))
      && (typeof row.to_memory_id !== 'string' || !deletedIds.has(row.to_memory_id))
    )),
  }
}

export function exportBackup(db: SqlDatabase, now = Date.now()): BackupEnvelope {
  const tables: BackupEnvelope['tables'] = {}
  const characters = new Set<string>()

  for (const table of TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, SqlValue>>
    tables[table] = rows
    for (const row of rows) {
      const owner = row.character_id
      if (typeof owner === 'string' && owner)
        characters.add(owner)
    }
  }

  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now,
    characters: [...characters].sort(),
    tables: stripDeletedMemories(tables),
  }
}

export class BackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupError'
  }
}

/**
 * Validates an uploaded file and reports what it holds.
 *
 * Kept separate from `importBackup` so the confirmation screen can show the
 * counts before anything is written, and a cancelled import never touches the
 * database.
 */
export function parseBackup(raw: string): BackupEnvelope {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    throw new BackupError('这不是一个有效的备份文件（不是 JSON）。')
  }
  if (!parsed || typeof parsed !== 'object')
    throw new BackupError('这不是一个有效的备份文件。')

  const envelope = parsed as Partial<BackupEnvelope>
  if (envelope.format !== EXPORT_FORMAT)
    throw new BackupError('文件不是 Aigirl 的备份。')
  if (typeof envelope.version !== 'number' || envelope.version > EXPORT_VERSION)
    throw new BackupError(`备份版本（${String(envelope.version)}）比这个 App 新，无法导入。`)
  if (!envelope.tables || typeof envelope.tables !== 'object')
    throw new BackupError('备份里没有数据。')

  const tables: BackupEnvelope['tables'] = {}
  for (const table of TABLES) {
    const rows = envelope.tables[table]
    if (rows === undefined)
      continue
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row)))
      throw new BackupError(`备份里的 ${table} 表格式不对。`)
    tables[table] = rows as Array<Record<string, SqlValue>>
  }

  return {
    format: EXPORT_FORMAT,
    version: envelope.version,
    exportedAt: typeof envelope.exportedAt === 'number' ? envelope.exportedAt : 0,
    characters: Array.isArray(envelope.characters)
      ? envelope.characters.filter((id): id is string => typeof id === 'string')
      : [],
    tables: stripDeletedMemories(tables),
  }
}

export function backupCounts(envelope: BackupEnvelope): BackupCounts {
  const counts: BackupCounts = {}
  for (const table of TABLES)
    counts[table] = envelope.tables[table]?.length ?? 0
  return counts
}

/** Card ids the running app knows, used to warn about unknown characters. */
export function knownCharacterIds(cards: ReadonlyArray<{ id: string }>): Set<string> {
  return new Set(cards.map(card => card.id))
}

/**
 * Writes the backup over the live database.
 *
 * Replacement, not merge: the phone's database is the copy, and a merge would
 * leave two histories that disagree about what was said. The whole write is a
 * single transaction, so a failure halfway leaves the phone exactly as it was.
 *
 * Character ids the running app does not know are kept as-is — the data stays
 * on disk and becomes visible if that card is ever bundled. Dropping them
 * would make importing an older laptop backup silently lossy.
 */
export async function importBackup(db: SqlDatabase, envelope: BackupEnvelope, knownCards: ReadonlyArray<{ id: string }>): Promise<{
  rows: number
  characters: string[]
  unknownCharacters: string[]
}> {
  const known = knownCharacterIds(knownCards)
  const present = new Set<string>()
  let rows = 0

  db.exec('BEGIN')
  try {
    for (const table of [...TABLES].reverse())
      db.exec(`DELETE FROM ${table}`)
    // Derived/local-only tables: FTS rebuilds from memories on next search,
    // usage stats belong to this device and do not travel in backups.
    db.exec('DELETE FROM memories_fts')
    db.exec('DELETE FROM model_usage')

    for (const table of TABLES) {
      const incoming = envelope.tables[table]
      if (!incoming?.length)
        continue
      const live = new Set(tableColumns(db, table))

      for (let start = 0; start < incoming.length; start += INSERT_CHUNK) {
        const chunk = incoming.slice(start, start + INSERT_CHUNK)
        for (const row of chunk) {
          const columns = Object.keys(row).filter(column => live.has(column))
          if (columns.length === 0)
            continue
          const owner = row.character_id
          if (typeof owner === 'string' && owner)
            present.add(owner)
          const placeholders = columns.map(() => '?').join(', ')
          db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`)
            .run(...columns.map(column => row[column] ?? null))
          rows += 1
        }
      }
    }
    db.exec('COMMIT')
  }
  catch (error) {
    try {
      db.exec('ROLLBACK')
    }
    catch {
      // The original error is the one worth reporting.
    }
    throw error
  }

  return {
    rows,
    characters: [...present].sort(),
    unknownCharacters: [...present].filter(id => !known.has(id)).sort(),
  }
}
