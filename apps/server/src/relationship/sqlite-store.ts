import type { DatabaseSync } from 'node:sqlite'

import type { RelationshipSnapshot, RelationshipStage } from '@aigirl/shared'
import { clampAffinity, relationshipStageForAffinity, relationshipStageLabel } from '@aigirl/shared'

interface StoredRelationship {
  affinity: number
  dailyDate: string
  dailyDelta: number
  lastDelta: number
  lastReason: string
  updatedAt: number
}

const DEFAULT_AFFINITY = 55

export interface RelationshipStoreOptions {
  /** Starting affinity for a character that has no stored state yet. */
  initialAffinity?: number | undefined
  /** Card-specific stage labels; anything missing keeps the shared wording. */
  labels?: Partial<Record<RelationshipStage, string>> | undefined
}

function chinaDateKey(now: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'Asia/Shanghai',
  }).format(new Date(now))
}

function defaultState(now: number, initialAffinity = DEFAULT_AFFINITY): StoredRelationship {
  return {
    affinity: clampAffinity(initialAffinity),
    dailyDate: chinaDateKey(now),
    dailyDelta: 0,
    lastDelta: 0,
    lastReason: '初始关系状态',
    updatedAt: now,
  }
}

function parseState(raw: string, now: number): StoredRelationship {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredRelationship>
    return {
      affinity: clampAffinity(Number(parsed.affinity ?? DEFAULT_AFFINITY)),
      dailyDate: typeof parsed.dailyDate === 'string' ? parsed.dailyDate : chinaDateKey(now),
      dailyDelta: Number.isFinite(parsed.dailyDelta) ? Number(parsed.dailyDelta) : 0,
      lastDelta: Number.isFinite(parsed.lastDelta) ? Number(parsed.lastDelta) : 0,
      lastReason: typeof parsed.lastReason === 'string' ? parsed.lastReason : '',
      updatedAt: Number.isFinite(parsed.updatedAt) ? Number(parsed.updatedAt) : now,
    }
  }
  catch {
    return defaultState(now)
  }
}

export interface RelationshipShift {
  id: string
  delta: number
  reason: string
  affinityAfter: number
  occurredAt: number
}

interface ShiftRow {
  id: string
  delta: number
  reason: string
  affinity_after: number
  occurred_at: number
}

export class SqliteRelationshipStore {
  private readonly initialAffinity: number
  private readonly options: RelationshipStoreOptions

  constructor(private readonly db: DatabaseSync, options: RelationshipStoreOptions = {}) {
    this.options = options
    this.initialAffinity = options.initialAffinity ?? DEFAULT_AFFINITY
  }

  get(characterId: string): RelationshipSnapshot {
    const state = this.readState(characterId)
    const stage = relationshipStageForAffinity(state.affinity)
    return {
      affinity: state.affinity,
      stage,
      stageLabel: this.labelFor(stage),
      lastDelta: state.lastDelta,
      lastReason: state.lastReason,
      updatedAt: state.updatedAt,
    }
  }

  /**
   * Recent meaningful shifts, newest first.
   *
   * Internal only; this feeds the model's sense of what has been happening
   * between them. It is never returned to the browser.
   */
  recentShifts(characterId: string, limit = 6): RelationshipShift[] {
    const rows = this.db.prepare(`
      SELECT id, delta, reason, affinity_after, occurred_at
      FROM relationship_shifts
      WHERE character_id = ?
      ORDER BY occurred_at DESC
      LIMIT ?
    `).all(characterId, limit) as unknown as ShiftRow[]

    return rows.map(row => ({
      id: row.id,
      delta: row.delta,
      reason: row.reason,
      affinityAfter: row.affinity_after,
      occurredAt: row.occurred_at,
    }))
  }

  applyDelta(
    characterId: string,
    rawDelta: number,
    reason: string,
    now = Date.now(),
  ): RelationshipSnapshot {
    const state = this.readState(characterId)
    const dateKey = chinaDateKey(now)
    const dailyDelta = state.dailyDate === dateKey ? state.dailyDelta : 0
    const requested = Math.max(-3, Math.min(3, Math.round(Number(rawDelta) || 0)))
    const cappedDaily = Math.max(-10, Math.min(10, dailyDelta + requested))
    const actualDelta = cappedDaily - dailyDelta

    state.affinity = clampAffinity(state.affinity + actualDelta)
    state.dailyDate = dateKey
    state.dailyDelta = cappedDaily
    state.lastDelta = actualDelta
    state.lastReason = reason.trim().slice(0, 200)
    state.updatedAt = now
    this.writeState(characterId, state)

    // Only record a shift that actually moved the score: the daily cap can turn
    // a request into a no-op, and those would be noise in the model's history.
    if (actualDelta !== 0) {
      this.db.prepare(`
        INSERT INTO relationship_shifts (id, character_id, delta, reason, affinity_after, occurred_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        characterId,
        actualDelta,
        state.lastReason,
        state.affinity,
        now,
      )
    }

    const stage = relationshipStageForAffinity(state.affinity)
    return {
      affinity: state.affinity,
      stage,
      stageLabel: this.labelFor(stage),
      lastDelta: state.lastDelta,
      lastReason: state.lastReason,
      updatedAt: state.updatedAt,
    }
  }

  /** Card-specific label, falling back to the shared ladder. */
  private labelFor(stage: RelationshipStage): string {
    return this.options.labels?.[stage] ?? relationshipStageLabel(stage)
  }

  private readState(characterId: string): StoredRelationship {
    const row = this.db.prepare(
      'SELECT state FROM relationship_state WHERE character_id = ?',
    ).get(characterId) as { state?: string } | undefined
    const now = Date.now()
    if (!row?.state) {
      const created = defaultState(now, this.initialAffinity)
      this.writeState(characterId, created)
      return created
    }
    return parseState(row.state, now)
  }

  private writeState(characterId: string, state: StoredRelationship) {
    this.db.prepare(`
      INSERT INTO relationship_state (character_id, state, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(character_id) DO UPDATE SET
        state = excluded.state,
        updated_at = excluded.updated_at
    `).run(characterId, JSON.stringify(state), state.updatedAt)
  }
}
