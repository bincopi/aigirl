import type { SqlDatabase } from '../db/types'

export type MemoryExtractionJobStatus = 'pending' | 'running' | 'completed' | 'failed'

export interface MemoryExtractionJob {
  id: string
  characterId: string
  idempotencyKey: string
  userMessageId: string
  assistantMessageId: string
  sourceCreatedAt: number
  payload?: unknown
  result?: unknown
  status: MemoryExtractionJobStatus
  attempts: number
  nextAttemptAt: number
  leaseUntil?: number | undefined
  model: string
  lastError?: string | undefined
  savedCount: number
  createdAt: number
  updatedAt: number
  completedAt?: number | undefined
}

interface JobRow {
  id: string
  character_id: string
  idempotency_key: string
  user_message_id: string
  assistant_message_id: string
  source_created_at: number
  payload_json: string | null
  result_json: string | null
  status: string
  attempts: number
  next_attempt_at: number
  lease_until: number | null
  model: string
  last_error: string | null
  saved_count: number
  created_at: number
  updated_at: number
  completed_at: number | null
}

function parseJson(raw: string | null): unknown {
  if (!raw)
    return undefined
  try {
    return JSON.parse(raw) as unknown
  }
  catch {
    return undefined
  }
}

function rowToJob(row: JobRow): MemoryExtractionJob {
  const status: MemoryExtractionJobStatus = row.status === 'running'
    || row.status === 'completed'
    || row.status === 'failed'
    ? row.status
    : 'pending'
  return {
    id: row.id,
    characterId: row.character_id,
    idempotencyKey: row.idempotency_key,
    userMessageId: row.user_message_id,
    assistantMessageId: row.assistant_message_id,
    sourceCreatedAt: row.source_created_at,
    ...(row.payload_json ? { payload: parseJson(row.payload_json) } : {}),
    ...(row.result_json ? { result: parseJson(row.result_json) } : {}),
    status,
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    ...(row.lease_until === null ? {} : { leaseUntil: row.lease_until }),
    model: row.model,
    ...(row.last_error ? { lastError: row.last_error } : {}),
    savedCount: row.saved_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.completed_at === null ? {} : { completedAt: row.completed_at }),
  }
}

/**
 * Durable queue for post-turn memory extraction.
 *
 * The important property is ordering: enqueue first, call the model second,
 * apply effects and mark completion in one database transaction last. A
 * crash can therefore leave a pending/running job to resume, but it cannot
 * leave half-applied memories with the job already marked done.
 */
export class SqliteMemoryExtractionJobStore {
  constructor(
    private readonly db: SqlDatabase,
    private readonly characterId: string,
  ) {}

  enqueue(input: {
    idempotencyKey: string
    userMessageId: string
    assistantMessageId: string
    sourceCreatedAt: number
    payload: unknown
    model: string
    now?: number | undefined
  }): { job: MemoryExtractionJob, created: boolean } {
    const now = input.now ?? Date.now()
    const id = crypto.randomUUID()
    this.db.prepare(`
      INSERT OR IGNORE INTO memory_extraction_jobs (
        id, character_id, idempotency_key, user_message_id, assistant_message_id,
        source_created_at, payload_json, result_json, status, attempts,
        next_attempt_at, lease_until, model, last_error, saved_count,
        created_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'pending', 0, ?, NULL, ?, NULL, 0, ?, ?, NULL)
    `).run(
      id,
      this.characterId,
      input.idempotencyKey,
      input.userMessageId,
      input.assistantMessageId,
      input.sourceCreatedAt,
      JSON.stringify(input.payload),
      now,
      input.model,
      now,
      now,
    )
    const changed = this.db.prepare('SELECT changes() AS changes').get() as { changes?: number } | undefined
    const job = this.getByIdempotencyKey(input.idempotencyKey)
    if (!job)
      throw new Error('记忆提取任务创建失败。')
    return { job, created: Number(changed?.changes ?? 0) > 0 }
  }

  get(id: string): MemoryExtractionJob | undefined {
    const row = this.db.prepare(`
      SELECT * FROM memory_extraction_jobs
      WHERE id = ? AND character_id = ?
    `).get(id, this.characterId) as unknown as JobRow | undefined
    return row ? rowToJob(row) : undefined
  }

  getByIdempotencyKey(idempotencyKey: string): MemoryExtractionJob | undefined {
    const row = this.db.prepare(`
      SELECT * FROM memory_extraction_jobs
      WHERE character_id = ? AND idempotency_key = ?
    `).get(this.characterId, idempotencyKey) as unknown as JobRow | undefined
    return row ? rowToJob(row) : undefined
  }

  /**
   * Claim the oldest due job. Expired running jobs are claimable again: that
   * is the restart/crash recovery path. A saved result is kept, so recovery
   * after the model call does not need to pay for (or repeat) that call.
   */
  claimDue(now = Date.now(), leaseMs = 120_000): MemoryExtractionJob | undefined {
    const row = this.db.prepare(`
      SELECT * FROM memory_extraction_jobs
      WHERE character_id = ?
        AND (
          (status = 'pending' AND next_attempt_at <= ?)
          OR (status = 'running' AND (lease_until IS NULL OR lease_until <= ?))
        )
      ORDER BY source_created_at ASC, created_at ASC
      LIMIT 1
    `).get(this.characterId, now, now) as unknown as JobRow | undefined
    if (!row)
      return undefined
    return this.claim(row.id, now, leaseMs)
  }

  claimById(id: string, now = Date.now(), leaseMs = 120_000): MemoryExtractionJob | undefined {
    const job = this.get(id)
    if (!job || job.status === 'completed' || job.status === 'failed')
      return undefined
    if (job.status === 'running' && job.leaseUntil !== undefined && job.leaseUntil > now)
      return undefined
    if (job.status === 'pending' && job.nextAttemptAt > now)
      return undefined
    return this.claim(id, now, leaseMs)
  }

  private claim(id: string, now: number, leaseMs: number): MemoryExtractionJob | undefined {
    this.db.prepare(`
      UPDATE memory_extraction_jobs
      SET status = 'running',
          attempts = attempts + 1,
          lease_until = ?,
          updated_at = ?
      WHERE id = ? AND character_id = ?
        AND (
          (status = 'pending' AND next_attempt_at <= ?)
          OR (status = 'running' AND (lease_until IS NULL OR lease_until <= ?))
        )
    `).run(now + leaseMs, now, id, this.characterId, now, now)
    const changed = this.db.prepare('SELECT changes() AS changes').get() as { changes?: number } | undefined
    if (Number(changed?.changes ?? 0) === 0)
      return undefined
    return this.get(id)
  }

  /** Put a claimed job back without consuming the attempt (e.g. no model client). */
  release(id: string, now = Date.now(), delayMs = 60_000): void {
    this.db.prepare(`
      UPDATE memory_extraction_jobs
      SET status = 'pending',
          attempts = MAX(attempts - 1, 0),
          next_attempt_at = ?,
          lease_until = NULL,
          updated_at = ?
      WHERE id = ? AND character_id = ? AND status = 'running'
    `).run(now + delayMs, now, id, this.characterId)
  }

  saveResult(id: string, result: unknown, now = Date.now(), leaseMs = 120_000): void {
    this.db.prepare(`
      UPDATE memory_extraction_jobs
      SET result_json = ?,
          lease_until = ?,
          updated_at = ?
      WHERE id = ? AND character_id = ? AND status = 'running'
    `).run(JSON.stringify(result), now + leaseMs, now, id, this.characterId)
  }

  complete(id: string, savedCount: number, now = Date.now()): void {
    // Clear the copied conversation and model result. The completed row is
    // only an idempotency receipt; keeping plaintext would make thorough
    // conversation deletion and backup exclusion much harder to reason about.
    this.db.prepare(`
      UPDATE memory_extraction_jobs
      SET status = 'completed',
          payload_json = NULL,
          result_json = NULL,
          lease_until = NULL,
          last_error = NULL,
          saved_count = ?,
          updated_at = ?,
          completed_at = ?
      WHERE id = ? AND character_id = ?
    `).run(savedCount, now, now, id, this.characterId)
  }

  fail(
    id: string,
    error: unknown,
    options: { now?: number | undefined, maxAttempts: number, baseDelayMs: number },
  ): MemoryExtractionJob | undefined {
    const job = this.get(id)
    if (!job)
      return undefined
    const now = options.now ?? Date.now()
    const message = error instanceof Error ? error.message : String(error)
    const exhausted = job.attempts >= options.maxAttempts && (job.result === undefined || job.attempts >= options.maxAttempts + 2)
    const delay = Math.min(
      15 * 60_000,
      options.baseDelayMs * 2 ** Math.max(0, job.attempts - 1),
    )
    this.db.prepare(`
      UPDATE memory_extraction_jobs
      SET status = ?,
          next_attempt_at = ?,
          lease_until = NULL,
          last_error = ?,
          updated_at = ?
      WHERE id = ? AND character_id = ?
    `).run(
      exhausted ? 'failed' : 'pending',
      exhausted ? now : now + delay,
      message.slice(0, 500),
      now,
      id,
      this.characterId,
    )
    return this.get(id)
  }

  dueCount(now = Date.now()): number {
    const row = this.db.prepare(`
      SELECT COUNT(*) AS count FROM memory_extraction_jobs
      WHERE character_id = ?
        AND ((status = 'pending' AND next_attempt_at <= ?)
          OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?))
    `).get(this.characterId, now, now) as { count?: number } | undefined
    return Number(row?.count ?? 0)
  }

  nextDueAt(now = Date.now()): number | undefined {
    const row = this.db.prepare(`
      SELECT MIN(due_at) AS due_at FROM (
        SELECT next_attempt_at AS due_at
        FROM memory_extraction_jobs
        WHERE character_id = ? AND status = 'pending' AND next_attempt_at > ?
        UNION ALL
        SELECT lease_until AS due_at
        FROM memory_extraction_jobs
        WHERE character_id = ? AND status = 'running' AND lease_until IS NOT NULL AND lease_until > ?
      )
    `).get(this.characterId, now, this.characterId, now) as { due_at?: number | null } | undefined
    return row?.due_at ?? undefined
  }

  stats(): Record<MemoryExtractionJobStatus, number> {
    const rows = this.db.prepare(`
      SELECT status, COUNT(*) AS count
      FROM memory_extraction_jobs
      WHERE character_id = ?
      GROUP BY status
    `).all(this.characterId) as Array<{ status: string, count: number }>
    const stats: Record<MemoryExtractionJobStatus, number> = {
      pending: 0,
      running: 0,
      completed: 0,
      failed: 0,
    }
    for (const row of rows) {
      if (row.status in stats)
        stats[row.status as MemoryExtractionJobStatus] = Number(row.count)
    }
    return stats
  }
}
