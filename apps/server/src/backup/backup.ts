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
export const EXPORT_VERSION = 2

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
  'conversation_contexts',
  'custom_characters',
  'attachment_summaries',
] as const

export interface BackupAttachment {
  characterId: string
  attachment: Record<string, unknown>
  dataBase64: string
}

export interface BackupClientData {
  settings?: Record<string, unknown> | undefined
  contexts?: Record<string, unknown> | undefined
}

type TableName = (typeof TABLES)[number]

export interface BackupEnvelope {
  format: typeof EXPORT_FORMAT
  version: number
  /** When the file was written, for the confirmation screen. */
  exportedAt: number
  /** Character ids present in the file, so the UI can say who is coming over. */
  characters: string[]
  tables: Partial<Record<TableName, Array<Record<string, SqlValue>>>>
  attachments?: BackupAttachment[] | undefined
  clientData?: BackupClientData | undefined
}

export type BackupImportMode = 'replace' | 'merge'

export interface BackupConflictPreview {
  table: string
  incoming: number
  existing: number
  conflicting: number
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

  const attachments = Array.isArray(envelope.attachments)
    ? envelope.attachments.filter((item): item is BackupAttachment => Boolean(
        item && typeof item === 'object'
        && typeof (item as BackupAttachment).characterId === 'string'
        && typeof (item as BackupAttachment).dataBase64 === 'string'
        && (item as BackupAttachment).attachment
        && typeof (item as BackupAttachment).attachment === 'object',
      ))
    : undefined
  const clientData = envelope.clientData && typeof envelope.clientData === 'object'
    ? envelope.clientData as BackupClientData
    : undefined
  return {
    format: EXPORT_FORMAT,
    version: envelope.version,
    exportedAt: typeof envelope.exportedAt === 'number' ? envelope.exportedAt : 0,
    characters: Array.isArray(envelope.characters)
      ? envelope.characters.filter((id): id is string => typeof id === 'string')
      : [],
    tables: stripDeletedMemories(tables),
    ...(attachments ? { attachments } : {}),
    ...(clientData ? { clientData } : {}),
  }
}

const PRIMARY_KEYS: Partial<Record<TableName, string>> = {
  conversations: 'id',
  messages: 'id',
  memories: 'id',
  memory_versions: 'id',
  memory_relations: 'id',
  memory_suppressions: 'id',
  memory_extraction_jobs: 'id',
  character_state: 'character_id',
  relationship_state: 'character_id',
  relationship_shifts: 'id',
  life_clock: 'character_id',
  life_days: 'id',
  life_events: 'id',
  life_threads: 'id',
  life_share_queue: 'event_id',
  conversation_contexts: 'character_id',
  custom_characters: 'id',
  attachment_summaries: 'attachment_id',
}

/** How many incoming rows already exist locally, per table. Read-only. */
export function backupConflictPreview(
  db: SqlDatabase,
  envelope: BackupEnvelope,
): BackupConflictPreview[] {
  const preview: BackupConflictPreview[] = []
  for (const table of TABLES) {
    const incoming = envelope.tables[table] ?? []
    if (incoming.length === 0)
      continue
    const key = PRIMARY_KEYS[table]
    let conflicting = 0
    if (key) {
      const existingIds = new Set(
        (db.prepare(`SELECT ${key} AS key FROM ${table}`).all() as Array<{ key: unknown }>)
          .map(row => String(row.key)),
      )
      conflicting = incoming.filter(row => existingIds.has(String(row[key]))).length
    }
    const countRow = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count?: number } | undefined
    preview.push({
      table,
      incoming: incoming.length,
      existing: Number(countRow?.count ?? 0),
      conflicting,
    })
  }
  return preview
}

/** Save the current database as the single rollback snapshot. */
export function saveBackupSnapshot(db: SqlDatabase, envelope: BackupEnvelope): void {
  db.prepare('DELETE FROM backup_snapshots').run()
  db.prepare('INSERT INTO backup_snapshots (id, created_at, envelope) VALUES (?, ?, ?)')
    .run('latest', Date.now(), JSON.stringify(envelope))
}

export function loadBackupSnapshot(db: SqlDatabase): BackupEnvelope | undefined {
  const row = db.prepare('SELECT envelope FROM backup_snapshots WHERE id = ?')
    .get('latest') as { envelope?: string } | undefined
  if (!row?.envelope)
    return undefined
  try {
    return parseBackup(row.envelope)
  }
  catch {
    return undefined
  }
}

export function backupCounts(envelope: BackupEnvelope): BackupCounts & { attachments: number } {
  const counts: BackupCounts & { attachments: number } = { attachments: envelope.attachments?.length ?? 0 }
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
export async function importBackup(
  db: SqlDatabase,
  envelope: BackupEnvelope,
  knownCards: ReadonlyArray<{ id: string }>,
  mode: BackupImportMode = 'replace',
): Promise<{
  rows: number
  characters: string[]
  unknownCharacters: string[]
  mode: BackupImportMode
}> {
  const known = knownCharacterIds(knownCards)
  const present = new Set<string>()
  let rows = 0

  db.exec('BEGIN')
  try {
    if (mode === 'replace') {
      for (const table of [...TABLES].reverse())
        db.exec(`DELETE FROM ${table}`)
      db.exec('DELETE FROM model_usage')
    }
    // FTS is derived; clear it in both modes so stale rows cannot match
    // replaced/merged content. It rebuilds on next search.
    db.exec('DELETE FROM memories_fts')
    db.exec('DELETE FROM messages_fts')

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
          if (mode === 'merge') {
            const key = PRIMARY_KEYS[table]
            const existing = key
              ? db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`).get(row[key] as SqlValue) as Record<string, SqlValue> | undefined
              : undefined
            if (existing) {
              const incomingUpdated = typeof row.updated_at === 'number' ? row.updated_at : 0
              const existingUpdated = typeof existing.updated_at === 'number' ? existing.updated_at : 0
              if (incomingUpdated <= existingUpdated)
                continue
              db.prepare(`DELETE FROM ${table} WHERE ${key} = ?`).run(row[key as string] as SqlValue)
            }
            try {
              db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`)
                .run(...columns.map(column => row[column] ?? null))
            }
            catch {
              // Unique-index conflicts (e.g. life_days character+date) keep local row.
              continue
            }
          }
          else {
            db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`)
              .run(...columns.map(column => row[column] ?? null))
          }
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
    mode,
  }
}
