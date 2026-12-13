import type { SqlDatabase } from '../db/types'

import type {
  LifeClock,
  LifeEvent,
  LifeBlockKind,
  LifeMood,
  LifeScheduleBlock,
  LifeState,
  LifeThread,
} from '@aigirl/shared'

interface ClockRow {
  simulated_at: number
  last_advanced_at: number
  seed_version: number
  timezone: string
}

interface DayRow {
  id: string
  date: string
  template_id: string
  seed: string
  plan_json: string
  summary: string
  status: string
}

interface EventRow {
  id: string
  date: string
  start_at: number
  end_at: number
  kind: string
  title: string
  summary: string
  outcome: string
  importance: number
  status: string
  thread_id: string | null
}

interface ThreadRow {
  id: string
  title: string
  status: string
  importance: number
  summary: string
  opened_at: number
  closed_at: number | null
  last_event_at: number | null
}

interface StateRow {
  state: string
}

export interface QueuedShare {
  eventId: string
  date: string
  kind: string
  title: string
  detail: string
  importance: number
  queuedAt: number
  expiresAt: number
  offerCount: number
}

interface ShareRow {
  event_id: string
  date: string
  kind: string
  title: string
  detail: string
  importance: number
  queued_at: number
  expires_at: number
  offer_count: number
}

const BLOCK_KINDS = new Set<string>([
  'sleep',
  'routine',
  'work',
  'meal',
  'rest',
  'social',
  'personal',
  'commute',
  'free',
])

const MOODS = new Set<string>([
  'calm',
  'happy',
  'irritated',
  'sad',
  'tired',
  'anxious',
  'excited',
])

function clamp(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)))
}

export function defaultLifeState(now: number): LifeState {
  return {
    mood: 'calm',
    moodScore: 60,
    energy: 70,
    stress: 30,
    focus: 65,
    socialBattery: 60,
    updatedAt: now,
  }
}

function normalizeState(value: unknown, now: number): LifeState {
  if (!value || typeof value !== 'object')
    return defaultLifeState(now)
  const record = value as Record<string, unknown>
  const mood = typeof record.mood === 'string' && MOODS.has(record.mood)
    ? record.mood as LifeMood
    : 'calm'
  const number = (key: string, fallback: number) => (
    typeof record[key] === 'number' && Number.isFinite(record[key])
      ? clamp(record[key] as number)
      : fallback
  )
  return {
    mood,
    moodScore: number('moodScore', 60),
    energy: number('energy', 70),
    stress: number('stress', 30),
    focus: number('focus', 65),
    socialBattery: number('socialBattery', 60),
    updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : now,
  }
}

function parseBlocks(value: string): LifeScheduleBlock[] {
  try {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed))
      return []
    return parsed.flatMap((item) => {
      if (!item || typeof item !== 'object')
        return []
      const record = item as Record<string, unknown>
      if (
        typeof record.id !== 'string'
        || typeof record.startAt !== 'number'
        || typeof record.endAt !== 'number'
        || typeof record.title !== 'string'
        || typeof record.kind !== 'string'
        || !BLOCK_KINDS.has(record.kind)
      )
        return []
      const status = record.status === 'done' || record.status === 'skipped' ? record.status : 'planned'
      return [{
        id: record.id,
        startAt: record.startAt,
        endAt: record.endAt,
        kind: record.kind as LifeBlockKind,
        title: record.title,
        ...(typeof record.location === 'string' ? { location: record.location } : {}),
        status,
      }]
    })
  }
  catch {
    return []
  }
}

function rowToEvent(row: EventRow): LifeEvent {
  return {
    id: row.id,
    startAt: row.start_at,
    endAt: row.end_at,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    outcome: row.outcome,
    importance: row.importance,
    status: row.status === 'resolved' ? 'resolved' : row.status === 'cancelled' ? 'cancelled' : 'scheduled',
    ...(row.thread_id ? { threadId: row.thread_id } : {}),
  }
}

function rowToThread(row: ThreadRow): LifeThread {
  return {
    id: row.id,
    title: row.title,
    status: row.status === 'closed' ? 'closed' : 'active',
    importance: row.importance,
    summary: row.summary,
    openedAt: row.opened_at,
    ...(row.closed_at !== null ? { closedAt: row.closed_at } : {}),
    ...(row.last_event_at !== null ? { lastEventAt: row.last_event_at } : {}),
  }
}

export class LifeStore {
  constructor(
    private readonly db: SqlDatabase,
    private readonly characterId: string,
  ) {}

  readClock(): LifeClock | undefined {
    const row = this.db.prepare(`
      SELECT simulated_at, last_advanced_at, seed_version, timezone
      FROM life_clock
      WHERE character_id = ?
    `).get(this.characterId) as unknown as ClockRow | undefined
    if (!row)
      return undefined
    return {
      simulatedAt: row.simulated_at,
      lastAdvancedAt: row.last_advanced_at,
      seedVersion: row.seed_version,
      timezone: row.timezone,
    }
  }

  writeClock(clock: LifeClock): void {
    this.db.prepare(`
      INSERT INTO life_clock (character_id, simulated_at, last_advanced_at, seed_version, timezone)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(character_id) DO UPDATE SET
        simulated_at = excluded.simulated_at,
        last_advanced_at = excluded.last_advanced_at,
        seed_version = excluded.seed_version,
        timezone = excluded.timezone
    `).run(
      this.characterId,
      clock.simulatedAt,
      clock.lastAdvancedAt,
      clock.seedVersion,
      clock.timezone,
    )
  }

  readDay(date: string): { id: string, templateId: string, summary: string, status: string, blocks: LifeScheduleBlock[] } | undefined {
    const row = this.db.prepare(`
      SELECT id, date, template_id, seed, plan_json, summary, status
      FROM life_days
      WHERE character_id = ? AND date = ?
    `).get(this.characterId, date) as unknown as DayRow | undefined
    if (!row)
      return undefined
    return {
      id: row.id,
      templateId: row.template_id,
      summary: row.summary,
      status: row.status,
      blocks: parseBlocks(row.plan_json),
    }
  }

  insertDay(input: {
    id: string
    date: string
    templateId: string
    seed: string
    blocks: LifeScheduleBlock[]
    now: number
  }): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO life_days
        (id, character_id, date, template_id, seed, plan_json, summary, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, '', 'planned', ?, ?)
    `).run(
      input.id,
      this.characterId,
      input.date,
      input.templateId,
      input.seed,
      JSON.stringify(input.blocks),
      input.now,
      input.now,
    )
  }

  updateDaySummary(date: string, summary: string, status: 'planned' | 'simulated'): void {
    this.db.prepare(`
      UPDATE life_days
      SET summary = ?, status = ?, updated_at = ?
      WHERE character_id = ? AND date = ?
    `).run(summary, status, Date.now(), this.characterId, date)
  }

  updateDayBlocks(date: string, blocks: LifeScheduleBlock[]): void {
    this.db.prepare(`
      UPDATE life_days
      SET plan_json = ?, updated_at = ?
      WHERE character_id = ? AND date = ?
    `).run(JSON.stringify(blocks), Date.now(), this.characterId, date)
  }

  insertEvent(event: LifeEvent, date: string, now: number): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO life_events
        (id, character_id, date, start_at, end_at, kind, title, summary, outcome,
         importance, status, thread_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.id,
      this.characterId,
      date,
      event.startAt,
      event.endAt,
      event.kind,
      event.title,
      event.summary,
      event.outcome,
      event.importance,
      event.status,
      event.threadId ?? null,
      now,
      now,
    )
  }

  listEvents(date: string): LifeEvent[] {
    const rows = this.db.prepare(`
      SELECT id, date, start_at, end_at, kind, title, summary, outcome,
             importance, status, thread_id
      FROM life_events
      WHERE character_id = ? AND date = ?
      ORDER BY start_at ASC
    `).all(this.characterId, date) as unknown as EventRow[]
    return rows.map(rowToEvent)
  }

  /**
   * Recent finished days with a non-empty summary, newest first.
   *
   * This is what lets her answer "这几天你都干嘛了" after the app has been
   * closed for a while: the state numbers come from today, the narrative comes
   * from these stored daily summaries.
   */
  listRecentDaySummaries(beforeDate: string, limit = 2): Array<{ date: string, summary: string }> {
    const rows = this.db.prepare(`
      SELECT date, summary
      FROM life_days
      WHERE character_id = ? AND date < ? AND status = 'simulated' AND summary != ''
      ORDER BY date DESC
      LIMIT ?
    `).all(this.characterId, beforeDate, limit) as unknown as Array<{ date: string, summary: string }>
    return rows.map(row => ({ date: row.date, summary: row.summary }))
  }

  listDueEvents(date: string, cutoff: number): LifeEvent[] {
    const rows = this.db.prepare(`
      SELECT id, date, start_at, end_at, kind, title, summary, outcome,
             importance, status, thread_id
      FROM life_events
      WHERE character_id = ? AND date = ? AND status = 'scheduled' AND end_at <= ?
      ORDER BY end_at ASC
    `).all(this.characterId, date, cutoff) as unknown as EventRow[]
    return rows.map(rowToEvent)
  }

  resolveEvent(id: string, now: number): void {
    this.db.prepare(`
      UPDATE life_events
      SET status = 'resolved', updated_at = ?
      WHERE id = ? AND status = 'scheduled'
    `).run(now, id)
  }

  insertThread(thread: LifeThread, now: number): void {
    this.db.prepare(`
      INSERT INTO life_threads
        (id, character_id, title, status, importance, summary, opened_at, closed_at, last_event_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        last_event_at = MAX(COALESCE(life_threads.last_event_at, 0), excluded.last_event_at)
    `).run(
      thread.id,
      this.characterId,
      thread.title,
      thread.status,
      thread.importance,
      thread.summary,
      thread.openedAt,
      thread.closedAt ?? null,
      thread.lastEventAt ?? now,
    )
  }

  listActiveThreads(): LifeThread[] {
    const rows = this.db.prepare(`
      SELECT id, title, status, importance, summary, opened_at, closed_at, last_event_at
      FROM life_threads
      WHERE character_id = ? AND status = 'active'
      ORDER BY importance DESC, opened_at DESC
      LIMIT 3
    `).all(this.characterId) as unknown as ThreadRow[]
    return rows.map(rowToThread)
  }

  touchThread(id: string, timestamp: number): void {
    this.db.prepare(`
      UPDATE life_threads
      SET last_event_at = MAX(COALESCE(last_event_at, 0), ?)
      WHERE id = ? AND character_id = ?
    `).run(timestamp, id, this.characterId)
  }

  closeOldThreads(before: number, now: number): void {
    this.db.prepare(`
      UPDATE life_threads
      SET status = 'closed', closed_at = ?
      WHERE character_id = ? AND status = 'active' AND opened_at < ?
    `).run(now, this.characterId, before)
  }

  /**
   * Events that ended while the user was away, in the order she lived them.
   *
   * Only meaningful, non-sensitive events are queued; sleep and meals are noise.
   */
  listEventsForSharing(after: number, cutoff: number): LifeEvent[] {
    const rows = this.db.prepare(`
      SELECT id, date, start_at, end_at, kind, title, summary, outcome,
             importance, status, thread_id
      FROM life_events
      WHERE character_id = ?
        AND status = 'resolved'
        AND end_at > ?
        AND end_at <= ?
        AND importance >= 0.3
      ORDER BY end_at ASC
    `).all(this.characterId, after, cutoff) as unknown as EventRow[]
    return rows.map(rowToEvent)
  }

  /**
   * Only recent events, and only those that happened while the user was gone.
   *
   * An event from an earlier session was already visible in the life context of
   * that session; re-offering it weeks later would be her repeating herself.
   */
  enqueueShare(input: {
    eventId: string
    date: string
    kind: string
    title: string
    detail: string
    importance: number
    queuedAt: number
    expiresAt: number
  }): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO life_share_queue
        (event_id, character_id, date, kind, title, detail, importance,
         queued_at, expires_at, offer_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    `).run(
      input.eventId,
      this.characterId,
      input.date,
      input.kind,
      input.title,
      input.detail,
      input.importance,
      input.queuedAt,
      input.expiresAt,
    )
  }

  /**
   * Pending items, best first: important, fresh, and not yet offered twice.
   *
   * An item offered once can come back if it still did not fit, but it must not
   * be offered forever.
   */
  listPendingShares(now: number, limit = 3): QueuedShare[] {
    const rows = this.db.prepare(`
      SELECT event_id, date, kind, title, detail, importance, queued_at, expires_at, offer_count
      FROM life_share_queue
      WHERE character_id = ?
        AND expires_at > ?
        AND offer_count < 2
      ORDER BY importance DESC, queued_at DESC
      LIMIT ?
    `).all(this.characterId, now, limit) as unknown as ShareRow[]
    return rows.map(row => ({
      eventId: row.event_id,
      date: row.date,
      kind: row.kind,
      title: row.title,
      detail: row.detail,
      importance: row.importance,
      queuedAt: row.queued_at,
      expiresAt: row.expires_at,
      offerCount: row.offer_count,
    }))
  }

  markSharesOffered(eventIds: string[]): void {
    if (eventIds.length === 0)
      return
    // Prepared per id rather than once for the loop: a statement is single-use
    // under SqlDatabase, because the WebAssembly implementation finalizes the
    // native handle on every call and has no garbage collector to do it later.
    for (const eventId of eventIds) {
      this.db.prepare(`
        UPDATE life_share_queue
        SET offer_count = offer_count + 1
        WHERE character_id = ? AND event_id = ?
      `).run(this.characterId, eventId)
    }
  }

  pruneShareQueue(now: number, keepUntil: number): void {
    this.db.prepare(`
      DELETE FROM life_share_queue
      WHERE character_id = ? AND (expires_at <= ? OR queued_at < ?)
    `).run(this.characterId, now, keepUntil)
  }

  readState(now: number): LifeState {    const row = this.db.prepare(`
      SELECT state FROM character_state WHERE character_id = ?
    `).get(this.characterId) as unknown as StateRow | undefined
    if (!row)
      return defaultLifeState(now)
    try {
      return normalizeState(JSON.parse(row.state) as unknown, now)
    }
    catch {
      return defaultLifeState(now)
    }
  }

  writeState(state: LifeState): void {
    this.db.prepare(`
      INSERT INTO character_state (character_id, state, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(character_id) DO UPDATE SET
        state = excluded.state,
        updated_at = excluded.updated_at
    `).run(this.characterId, JSON.stringify(state), state.updatedAt)
  }
}
