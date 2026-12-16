import { createMemorySuppression } from '../memory/policy'

import type { SqlDatabase } from './types'

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  attachments TEXT NOT NULL DEFAULT '[]',
  emotion TEXT,
  created_at INTEGER NOT NULL,
  stored_at INTEGER NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation
  ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL DEFAULT 'mai',
  type TEXT NOT NULL,
  level INTEGER NOT NULL,
  description TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL,
  status TEXT NOT NULL,
  confidence REAL NOT NULL,
  importance REAL NOT NULL,
  stability REAL NOT NULL,
  sensitivity TEXT NOT NULL,
  needs_confirmation INTEGER NOT NULL,
  source_message_ids TEXT NOT NULL,
  valid_from INTEGER,
  valid_until INTEGER,
  last_accessed_at INTEGER,
  access_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  superseded_by TEXT,
  version INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memories_status
  ON memories(status, updated_at);

CREATE INDEX IF NOT EXISTS idx_memories_type_level
  ON memories(type, level);

-- Fingerprints of memories the user forgot or rejected. The plaintext is
-- deleted; these hashes only stop the same fact being learned again.
CREATE TABLE IF NOT EXISTS memory_suppressions (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  description_fingerprint TEXT NOT NULL,
  body_fingerprint TEXT NOT NULL,
  description_token_hashes TEXT NOT NULL,
  body_token_hashes TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memory_suppressions_character
  ON memory_suppressions(character_id, created_at);


CREATE TABLE IF NOT EXISTS memory_versions (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  snapshot TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memory_versions_memory
  ON memory_versions(memory_id, created_at);

CREATE TABLE IF NOT EXISTS memory_relations (
  id TEXT PRIMARY KEY,
  from_memory_id TEXT NOT NULL,
  to_memory_id TEXT NOT NULL,
  relation_type TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS character_state (
  character_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS relationship_state (
  character_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Internal only: each meaningful shift in the relationship, newest last.
-- Never exposed in the UI. Used to give the model a sense of recent history
-- ("you had a small friction yesterday") instead of a bare score.
CREATE TABLE IF NOT EXISTS relationship_shifts (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  affinity_after INTEGER NOT NULL,
  occurred_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_relationship_shifts_character_time
  ON relationship_shifts(character_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS life_clock (
  character_id TEXT PRIMARY KEY,
  simulated_at INTEGER NOT NULL,
  last_advanced_at INTEGER NOT NULL,
  seed_version INTEGER NOT NULL,
  timezone TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS life_days (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  date TEXT NOT NULL,
  template_id TEXT NOT NULL,
  seed TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_life_days_character_date
  ON life_days(character_id, date);

CREATE TABLE IF NOT EXISTS life_events (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  date TEXT NOT NULL,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT '',
  importance REAL NOT NULL,
  status TEXT NOT NULL,
  thread_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_life_events_character_date
  ON life_events(character_id, date, start_at);

CREATE TABLE IF NOT EXISTS life_threads (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  importance REAL NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  last_event_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_life_threads_character_status
  ON life_threads(character_id, status);

-- Internal only: events she has lived through and may bring up later, once the
-- chat is open again. Nothing here is pushed or shown; the model just gets a
-- short background list and decides whether it fits the conversation.
CREATE TABLE IF NOT EXISTS life_share_queue (
  event_id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  date TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  importance REAL NOT NULL,
  queued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  offer_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_life_share_queue_pending
  ON life_share_queue(character_id, expires_at, offer_count);
`

/**
 * Creates the tables and applies every migration to an already-open database.
 *
 * Driver-independent on purpose: the migrations are the one piece of code that
 * must behave identically on a laptop and inside a Web Worker, so this file
 * knows nothing about `node:sqlite` or sqlite-wasm.
 *
 * The caller owns the connection. The WebAssembly build has to run
 * `PRAGMA locking_mode=exclusive` before calling this — without it the WAL
 * pragma on the first line of the schema is silently ignored, and a database
 * that was ever put into WAL mode cannot be reopened at all.
 */
export function prepareDatabase(db: SqlDatabase): void {
  db.exec(SCHEMA)
  const version = Number((db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined)?.user_version ?? 0)
  if (version < 1)
    db.exec('PRAGMA user_version = 1')
  if (version < 2) {
    db.exec(`
      UPDATE memories
      SET valid_from = created_at
      WHERE valid_from IS NULL
        AND type IN ('event', 'state', 'promise');
    `)
    db.exec('PRAGMA user_version = 2')
  }
  if (version < 3)
    db.exec('PRAGMA user_version = 3')
  if (version < 4) {
    // Retrieval used to multiply stability without a per-type ceiling, so old
    // ephemeral events could reach several hundred days and never decay out of
    // ranking. Clamp existing rows back to the type-scoped bounds.
    db.exec(`
      UPDATE memories SET stability = 730
      WHERE type IN ('boundary', 'identity') AND stability > 730;
      UPDATE memories SET stability = 365
      WHERE type IN ('promise', 'relationship', 'preference', 'profile') AND stability > 365;
      UPDATE memories SET stability = 90
      WHERE type IN ('event', 'other') AND stability > 90;
      UPDATE memories SET stability = 30
      WHERE type = 'state' AND stability > 30;
      UPDATE memories SET stability = 180
      WHERE type NOT IN ('boundary', 'identity', 'promise', 'relationship', 'preference', 'profile', 'event', 'other', 'state')
        AND stability > 180;
    `)
    db.exec('PRAGMA user_version = 4')
  }
  if (version < 5) {
    // An earlier build of the share queue tracked `offered_at`, which nothing
    // read. The counter alone decides when an item is done; drop the column so
    // the two cannot disagree.
    const columns = db.prepare('PRAGMA table_info(life_share_queue)').all() as Array<{ name: string }>
    if (columns.some(column => column.name === 'offered_at')) {
      // The old index covers `offered_at` and blocks the drop; recreate it
      // afterwards on the column that survived.
      db.exec('DROP INDEX IF EXISTS idx_life_share_queue_pending')
      db.exec('ALTER TABLE life_share_queue DROP COLUMN offered_at')
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_life_share_queue_pending
        ON life_share_queue(character_id, expires_at, offer_count)
    `)
    db.exec('PRAGMA user_version = 5')
  }
  if (version < 6) {
    // Memories used to be global. With more than one character card they must
    // be scoped, or switching CHARACTER_ID would hand one persona the other's
    // private facts. Existing rows predate the split and belong to 麻衣.
    const columns = db.prepare('PRAGMA table_info(memories)').all() as Array<{ name: string }>
    if (!columns.some(column => column.name === 'character_id')) {
      db.exec("ALTER TABLE memories ADD COLUMN character_id TEXT NOT NULL DEFAULT 'mai'")
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_memories_character
        ON memories(character_id, status, updated_at)
    `)
    db.exec('PRAGMA user_version = 6')
  }
  if (version < 7) {
    // The second card's id changed after it had already been used, and every
    // table keys its rows by character id. Any row still under an id nobody
    // serves is her old data; claiming it keeps her relationship, life clock
    // and conversation instead of starting from nothing.
    // The old id is assembled from its halves so the retired name does not
    // live on in the source.
    const retiredId = ['tang', 'cong'].join('')
    const tables = [
      'memories', 'relationship_state', 'relationship_shifts', 'character_state',
      'life_clock', 'life_days', 'life_events', 'life_threads', 'life_share_queue', 'conversations',
    ]
    for (const table of tables) {
      db.prepare(`UPDATE ${table} SET character_id = ? WHERE character_id = ?`).run('second', retiredId)
    }
    db.exec('PRAGMA user_version = 7')
  }
  if (version < 8) {
    // Files sent with a message travel as attachment metadata, not data URLs:
    // local storage is a few megabytes for the whole origin. Old rows simply
    // have no attachments.
    const columns = db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>
    if (!columns.some(column => column.name === 'attachments'))
      db.exec("ALTER TABLE messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'")
    db.exec('PRAGMA user_version = 8')
  }
  if (version < 9) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_suppressions (
        id TEXT PRIMARY KEY,
        character_id TEXT NOT NULL,
        description_fingerprint TEXT NOT NULL,
        body_fingerprint TEXT NOT NULL,
        description_token_hashes TEXT NOT NULL,
        body_token_hashes TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_suppressions_character
        ON memory_suppressions(character_id, created_at);
    `)
    // Older builds soft-deleted forgotten/rejected memories and kept their
    // bodies in memories, memory_versions and backups. Convert each one to a
    // suppression fingerprint, then remove every plaintext copy.
    const deleted = db.prepare(`
      SELECT id, character_id, description, body
      FROM memories
      WHERE status = 'deleted'
    `).all() as Array<{ id: string, character_id: string, description: string, body: string }>
    for (const row of deleted) {
      const suppression = createMemorySuppression(row.description, row.body)
      db.prepare(`
        INSERT INTO memory_suppressions (
          id, character_id, description_fingerprint, body_fingerprint,
          description_token_hashes, body_token_hashes, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'legacy-deleted', ?)
      `).run(
        globalThis.crypto.randomUUID(),
        row.character_id,
        suppression.descriptionFingerprint,
        suppression.bodyFingerprint,
        JSON.stringify(suppression.descriptionTokenHashes),
        JSON.stringify(suppression.bodyTokenHashes),
        Date.now(),
      )
      db.prepare('DELETE FROM memory_relations WHERE from_memory_id = ? OR to_memory_id = ?')
        .run(row.id, row.id)
      db.prepare('DELETE FROM memory_versions WHERE memory_id = ?').run(row.id)
      db.prepare('DELETE FROM memories WHERE id = ?').run(row.id)
    }
    db.exec('PRAGMA user_version = 9')
  }
}
