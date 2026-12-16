import type { SqlDatabase } from '../db/types'

import type {
  MemoryEntry,
  MemoryInput,
  MemoryListOptions,
  MemorySearchQuery,
  MemoryStats,
  MemoryStatus,
  MemoryStore,
  MemoryType,
  ScoredMemory,
} from '@aigirl/shared'

import { DEFAULT_CHARACTER_ID, MEMORY_STATUSES, MEMORY_TYPES } from '@aigirl/shared'

import {
  assessMemoryWrite,
  clamp01,
  clampLevel,
  createMemorySuppression,
  isLifeSensitiveFact,
  isSensitiveFact,
  matchesMemorySuppression,
  normalizeFactDescription,
} from './policy'

import type { MemorySuppression } from './policy'

interface MemoryRow {
  id: string
  type: string
  level: number
  description: string
  body: string
  tags: string
  status: string
  confidence: number
  importance: number
  stability: number
  sensitivity: string
  needs_confirmation: number
  source_message_ids: string
  valid_from: number | null
  valid_until: number | null
  last_accessed_at: number | null
  access_count: number
  created_at: number
  updated_at: number
  superseded_by: string | null
  version: number
}

interface MemorySuppressionRow {
  id: string
  description_fingerprint: string
  body_fingerprint: string
  description_token_hashes: string
  body_token_hashes: string
}

/**
 * Who owned the pre-character `data/memory.json`.
 *
 * The file predates CHARACTER_ID: every row in it is 麻衣's. Importing it under
 * whoever happens to be configured would put her private facts in front of a
 * different persona.
 */
const LEGACY_JSON_OWNER = DEFAULT_CHARACTER_ID

const MEMORY_TYPE_SET = new Set<string>(MEMORY_TYPES)
const MEMORY_STATUS_SET = new Set<string>(MEMORY_STATUSES)
const PUNCTUATION = /[\s，。！？、；：,.!?;:''""（）()[\]{}<>《》…—\-_/\\|]+/g

function parseStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  }
  catch {
    return []
  }
}

function stringifyArray(value: string[]): string {
  return JSON.stringify([...new Set(value.map(item => item.trim()).filter(Boolean))].slice(0, 50))
}

function memoryType(value: string): MemoryType {
  return MEMORY_TYPE_SET.has(value) ? value as MemoryType : 'other'
}

function memoryStatus(value: string): MemoryStatus {
  return MEMORY_STATUS_SET.has(value) ? value as MemoryStatus : 'active'
}

function rowToMemory(row: MemoryRow): MemoryEntry {
  return {
    id: row.id,
    type: memoryType(row.type),
    level: clampLevel(row.level),
    description: row.description,
    body: row.body,
    tags: parseStringArray(row.tags),
    status: memoryStatus(row.status),
    confidence: clamp01(row.confidence),
    importance: clamp01(row.importance),
    stability: Math.max(1, row.stability),
    sensitivity: row.sensitivity === 'sensitive' ? 'sensitive' : 'normal',
    needsConfirmation: row.needs_confirmation === 1,
    sourceMessageIds: parseStringArray(row.source_message_ids),
    ...(row.valid_from === null ? {} : { validFrom: row.valid_from }),
    ...(row.valid_until === null ? {} : { validUntil: row.valid_until }),
    ...(row.last_accessed_at === null ? {} : { lastAccessedAt: row.last_accessed_at }),
    accessCount: row.access_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.superseded_by === null ? {} : { supersededBy: row.superseded_by }),
    version: row.version,
  }
}

function tokenize(value: string): Set<string> {
  const normalized = value.toLocaleLowerCase('zh-CN').replace(PUNCTUATION, ' ')
  const tokens = new Set<string>()
  const cjk = [...normalized].filter(char => /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/.test(char))

  for (const char of cjk)
    tokens.add(char)
  for (let index = 0; index < cjk.length - 1; index += 1)
    tokens.add(`${cjk[index]}${cjk[index + 1]}`)
  for (const word of normalized.match(/[a-z0-9]{2,}/g) ?? [])
    tokens.add(word)

  return tokens
}

/**
 * Minimum length for a matching token.
 *
 * In Chinese a single character matches almost any sentence, so only bigrams
 * and whole Latin words carry signal. A one-character query ("嗯") matches
 * nothing rather than everything, which is the safe default here.
 */
const MIN_TOKEN_LENGTH = 2

/**
 * How well a memory matches a query.
 *
 * Tags are the primary signal, not a decoration. A memory's literal wording is
 * whatever the extractor happened to write; the tags are written specifically
 * as "words the user may use later for this". So a tag match scores as a
 * *phrase* match — the query contains the tag, not just shares a bigram with
 * it — while body matches are still allowed to contribute a partial score.
 *
 * That distinction is what keeps "你在干嘛" from surfacing a memory that merely
 * contains 干嘛 somewhere; nothing in that memory was tagged 干嘛.
 */
const TAG_PHRASE_WEIGHT = 0.75
const TAG_TERM_WEIGHT = 0.5

/**
 * Floor for a memory to surface on its wording alone.
 *
 * Below this it is only kept by the level/type exemptions in search(), so a
 * boundary or core fact is still always visible.
 */
const MIN_BODY_ONLY_SCORE = 0.5

/**
 * A body-only match must share at least this many distinct content words.
 *
 * One shared bigram is not evidence of a topic in Chinese: "知道啦" and a body
 * containing "不知道能干嘛" share only 知/道, and "想喝点东西" and "收拾东西"
 * share only 东西. Requiring two separate words makes those coincidences miss
 * while a real question ("无糖乌龙茶") still lights up the whole phrase.
 */
const MIN_BODY_ONLY_HITS = 2

/**
 * Body-only matches rank below tag-backed ones at the same nominal score, so a
 * curated tag outranks a coincidental overlap.
 */
const BODY_ONLY_DISCOUNT = 0.8

function relevanceOf(
  queryText: string,
  query: Set<string>,
  memory: MemoryEntry,
): number {
  if (query.size === 0)
    return 0

  const normalizedQuery = normalizeForPhrase(queryText)
  let tagScore = 0
  for (const tag of memory.tags) {
    const normalizedTag = normalizeForPhrase(tag)
    if (normalizedTag.length < MIN_TOKEN_LENGTH)
      continue
    // Whole tag appears in the query, e.g. tag "工作变动" in "最近工作变动很大".
    if (normalizedQuery.includes(normalizedTag)) {
      tagScore = Math.max(tagScore, TAG_PHRASE_WEIGHT)
      continue
    }
    // The query's content words appear inside the tag, e.g. tag "培训" and the
    // query "培训的事定了没". This is the direction that matters: the user's
    // wording should find the tag, not the reverse.
    const tagTokens = tokenize(tag)
    let hits = 0
    let total = 0
    for (const token of query) {
      if (token.length < MIN_TOKEN_LENGTH)
        continue
      total += 1
      if (tagTokens.has(token))
        hits += 1
    }
    if (total > 0)
      tagScore = Math.max(tagScore, (hits / total) * TAG_TERM_WEIGHT)
  }

  const bodyTokens = tokenize(`${memory.description} ${memory.body}`)
  let hits = 0
  let total = 0
  for (const token of query) {
    if (token.length < MIN_TOKEN_LENGTH)
      continue
    total += 1
    if (bodyTokens.has(token))
      hits += 1
  }
  const bodyScore = total > 0 ? hits / total : 0

  // A body-only match has to clear a higher bar. Tags are curated for retrieval;
  // the body is not. In Chinese a single shared bigram is nearly always a
  // coincidence across words: "知道啦" vs a body containing "不知道能干嘛"
  // shares only 知/道, and "好的" vs "比较好" shares only 好/的. Requiring two
  // separate hits removes that class of false positive. A one-word user query
  // is still served, but through its tags, not the body.
  // When a tag does match, the body is allowed to add on top of it.
  if (tagScore > 0)
    return Math.min(1, Math.max(tagScore, bodyScore))

  if (hits < MIN_BODY_ONLY_HITS)
    return 0
  return bodyScore >= MIN_BODY_ONLY_SCORE ? bodyScore * BODY_ONLY_DISCOUNT : 0
}

/** Lowercase and strip punctuation, keeping the characters for phrase checks. */
function normalizeForPhrase(value: string): string {
  return value.toLocaleLowerCase('zh-CN').replace(PUNCTUATION, '')
}

/**
 * Upper bound for a memory's retention half-life, in days.
 *
 * Stability grows every time a memory is retrieved, so without a ceiling an
 * old ephemeral event can reach hundreds of days and stop decaying entirely,
 * which crowds out newer and more relevant memories in ranking. The cap is
 * type-scoped: a one-off event should never become as durable as a boundary.
 */
function stabilityCap(type: MemoryType): number {
  if (type === 'boundary' || type === 'identity')
    return 730
  if (type === 'promise' || type === 'relationship' || type === 'preference' || type === 'profile')
    return 365
  if (type === 'event' || type === 'other')
    return 90
  if (type === 'state')
    return 30
  return 180
}

function effectiveStability(memory: MemoryEntry): number {
  return Math.min(Math.max(1, memory.stability), stabilityCap(memory.type))
}

/**
 * Freshness is measured from when the fact was true, not from when it was last
 * retrieved. Using access time creates a feedback loop: the more a memory is
 * retrieved, the fresher it looks, so it keeps winning retrieval forever.
 */
function freshnessOf(memory: MemoryEntry, now: number): number {
  const contentTime = memory.validFrom ?? memory.createdAt
  const days = Math.max(0, now - contentTime) / 86_400_000
  return Math.exp(-days / effectiveStability(memory))
}

/**
 * A memory is only reinforced when the query actually matched it. Retrieval
 * returns a fixed-size window, so without this gate a small memory set would
 * bump every row on every turn purely for being in the top N.
 */
const MIN_REINFORCE_RELEVANCE = 0.15

function shouldReinforce(memory: MemoryEntry, relevance: number): boolean {
  if (relevance >= MIN_REINFORCE_RELEVANCE)
    return true
  return memory.level >= 3 || memory.type === 'boundary' || memory.type === 'promise'
}

function typeBoost(type: MemoryType): number {
  if (type === 'boundary' || type === 'promise')
    return 0.12
  if (type === 'identity')
    return 0.08
  if (type === 'relationship')
    return 0.06
  if (type === 'preference')
    return 0.04
  return 0
}

export class SqliteMemoryStore implements MemoryStore {
  private transactionDepth = 0
  private readyPromise: Promise<void> = Promise.resolve()

  constructor(
    private readonly db: SqlDatabase,
    options: { legacyJsonPath?: string | undefined, characterId?: string | undefined } = {},
  ) {
    this.characterId = options.characterId ?? 'mai'
    if (options.legacyJsonPath)
      this.readyPromise = this.migrateLegacyJson(options.legacyJsonPath)
  }

  /**
   * Every row this store can see belongs to one character.
   *
   * Memory is the most intimate data in the app; without this scope, pointing
   * CHARACTER_ID at another card would let the new persona read (and the model
   * cite) facts the previous one was told in confidence.
   */
  private readonly characterId: string

  async list(options: MemoryListOptions = {}): Promise<MemoryEntry[]> {
    await this.readyPromise
    const statuses = options.status === undefined
      ? ['active']
      : options.status === 'all'
        ? ['candidate', 'active', 'superseded', 'corrected']
        : Array.isArray(options.status)
          ? options.status
          : [options.status]
    const clauses = [`character_id = ?`, `status IN (${statuses.map(() => '?').join(',')})`]
    const values: Array<string | number> = [this.characterId, ...statuses]

    if (options.types?.length) {
      clauses.push(`type IN (${options.types.map(() => '?').join(',')})`)
      values.push(...options.types)
    }

    values.push(options.limit ?? 500)
    const rows = this.db.prepare(`
      SELECT * FROM memories
      WHERE ${clauses.join(' AND ')}
      ORDER BY updated_at DESC
      LIMIT ?
    `).all(...values) as unknown as MemoryRow[]

    return rows.map(rowToMemory)
  }

  async read(id: string): Promise<MemoryEntry | undefined> {
    await this.readyPromise
    return this.readNow(id)
  }

  async write(input: MemoryInput): Promise<MemoryEntry> {
    await this.readyPromise
    return this.writeNow(input)
  }

  private writeNow(input: MemoryInput): MemoryEntry {
    // An explicit id may belong to another character. `readNow` is scoped, so
    // the row looks absent here and the INSERT would hit the conflict path and
    // re-parent (i.e. steal) it. A store must only ever touch its own rows.
    if (input.id && this.otherCharacterOwns(input.id))
      throw new Error('这条记忆属于另一个角色，不能在这里写入。')
    let existing = input.id ? this.readNow(input.id) : undefined
    const now = Date.now()
    const body = input.body.trim()
    if (!body)
      throw new Error('记忆内容不能为空。')
    const description = (input.description.trim() || body.slice(0, 80)).slice(0, 150)
    const type = input.type ?? existing?.type ?? 'other'
    const confidence = clamp01(input.confidence ?? existing?.confidence ?? 0.8)

    // A soft-deleted row can only arrive from an old backup. Purge it and
    // record its suppression before deciding whether this write may proceed;
    // writing over it would resurrect a fact the user already removed.
    if (existing?.status === 'deleted') {
      this.purgeMemory(existing, 'legacy-deleted')
      existing = undefined
    }

    const matchingSuppressions = this.matchingSuppressions(description, body)
    if (matchingSuppressions.length > 0 && !input.allowSuppressed)
      throw new Error('这条记忆已被遗忘或拒绝，不会重新保存。')

    const assessment = assessMemoryWrite({
      description,
      body,
      type,
      confidence,
      sensitivity: input.sensitivity ?? existing?.sensitivity,
      needsConfirmation: input.needsConfirmation ?? existing?.needsConfirmation,
      requestedStatus: input.status ?? existing?.status,
      source: input.source ?? 'system',
      explicitUserRequest: input.explicitUserRequest,
    })
    if (assessment.blocked)
      throw new Error('这类敏感信息不会保存到长期记忆。')

    const status = assessment.status
    const entry: MemoryEntry = {
      id: existing?.id ?? input.id ?? crypto.randomUUID(),
      type,
      level: input.level ?? existing?.level ?? 2,
      description,
      body,
      tags: [...new Set(input.tags ?? existing?.tags ?? [])].slice(0, 10),
      status,
      confidence,
      importance: clamp01(input.importance ?? existing?.importance ?? 0.5),
      stability: Math.max(1, input.stability ?? existing?.stability ?? 30),
      sensitivity: assessment.sensitivity,
      needsConfirmation: assessment.needsConfirmation,
      sourceMessageIds: [...new Set(input.sourceMessageIds ?? existing?.sourceMessageIds ?? [])],
      ...(input.validFrom ?? existing?.validFrom ? { validFrom: input.validFrom ?? existing?.validFrom } : {}),
      ...(input.validUntil ?? existing?.validUntil ? { validUntil: input.validUntil ?? existing?.validUntil } : {}),
      ...(existing?.lastAccessedAt ? { lastAccessedAt: existing.lastAccessedAt } : {}),
      accessCount: existing?.accessCount ?? 0,
      createdAt: existing?.createdAt ?? input.createdAt ?? now,
      updatedAt: input.updatedAt ?? now,
      ...(existing?.supersededBy ? { supersededBy: existing.supersededBy } : {}),
      version: existing ? existing.version + 1 : 1,
    }

    return this.transaction(() => {
      if (input.allowSuppressed) {
        for (const suppression of matchingSuppressions)
          this.db.prepare('DELETE FROM memory_suppressions WHERE id = ?').run(suppression.id)
      }
      if (existing)
        this.saveVersion(existing, 'update')

      this.db.prepare(`
        INSERT INTO memories (
          id, character_id, type, level, description, body, tags, status, confidence, importance,
          stability, sensitivity, needs_confirmation, source_message_ids, valid_from,
          valid_until, last_accessed_at, access_count, created_at, updated_at,
          superseded_by, version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          type = excluded.type,
          level = excluded.level,
          description = excluded.description,
          body = excluded.body,
          tags = excluded.tags,
          status = excluded.status,
          confidence = excluded.confidence,
          importance = excluded.importance,
          stability = excluded.stability,
          sensitivity = excluded.sensitivity,
          needs_confirmation = excluded.needs_confirmation,
          source_message_ids = excluded.source_message_ids,
          valid_from = excluded.valid_from,
          valid_until = excluded.valid_until,
          last_accessed_at = excluded.last_accessed_at,
          access_count = excluded.access_count,
          updated_at = excluded.updated_at,
          superseded_by = excluded.superseded_by,
          version = excluded.version
      `).run(
        entry.id,
        this.characterId,
        entry.type,
        entry.level,
        entry.description,
        entry.body,
        stringifyArray(entry.tags),
        entry.status,
        entry.confidence,
        entry.importance,
        entry.stability,
        entry.sensitivity,
        entry.needsConfirmation ? 1 : 0,
        stringifyArray(entry.sourceMessageIds),
        entry.validFrom ?? null,
        entry.validUntil ?? null,
        entry.lastAccessedAt ?? null,
        entry.accessCount,
        entry.createdAt,
        entry.updatedAt,
        entry.supersededBy ?? null,
        entry.version,
      )

      if (!existing)
        this.saveVersion(entry, 'create')

      return entry
    })
  }

  async search(query: MemorySearchQuery): Promise<ScoredMemory[]> {
    await this.readyPromise
    const now = query.now ?? Date.now()
    const queryText = query.text ?? ''
    const queryTokens = tokenize(queryText)
    const memories = (await this.list({
      status: 'active',
      ...(query.types ? { types: query.types } : {}),
      limit: 500,
    })).filter(memory => (
      (!query.levels || query.levels.includes(memory.level))
      && (!memory.validUntil || memory.validUntil > now)
    ))

    const scored = memories.map((memory) => {
      const relevance = relevanceOf(queryText, queryTokens, memory)
      const freshness = freshnessOf(memory, now)
      const levelWeight = [0.05, 0.15, 0.3, 0.5][memory.level] ?? 0.3
      const score = relevance * 0.45
        + memory.importance * 0.2
        + memory.confidence * 0.1
        + freshness * 0.15
        + levelWeight * 0.1
        + typeBoost(memory.type)

      return { memory, score, relevance, freshness }
    })
      .filter(item => (
        queryTokens.size === 0
        || item.relevance > 0
        || item.memory.level >= 3
        || item.memory.type === 'boundary'
        || item.memory.type === 'promise'
      ))
      .sort((left, right) => right.score - left.score)
      .slice(0, query.limit ?? 8)

    for (const item of scored) {
      if (!shouldReinforce(item.memory, item.relevance))
        continue
      const cap = stabilityCap(item.memory.type)
      this.db.prepare(`
        UPDATE memories
        SET last_accessed_at = ?,
            access_count = access_count + 1,
            stability = MIN(stability * 1.03, ?)
        WHERE id = ?
      `).run(now, cap, item.memory.id)
    }

    return scored
  }

  async confirm(id: string): Promise<MemoryEntry | undefined> {
    await this.readyPromise
    const existing = this.readNow(id)
    if (!existing)
      return undefined
    if (existing.status === 'deleted') {
      this.purgeMemory(existing, 'legacy-deleted')
      return undefined
    }

    return this.transaction(() => {
      this.saveVersion(existing, 'confirm')
      const now = Date.now()
      this.db.prepare(`
        UPDATE memories
        SET status = 'active',
            needs_confirmation = 0,
            confidence = MAX(confidence, 0.85),
            version = version + 1,
            updated_at = ?
        WHERE id = ? AND character_id = ?
      `).run(now, id, this.characterId)
      return this.readNow(id)
    })
  }

  async reject(id: string): Promise<boolean> {
    await this.readyPromise
    const existing = this.readNow(id)
    if (!existing)
      return false
    this.purgeMemory(existing, 'rejected')
    return true
  }

  async correct(id: string, input: MemoryInput, reason = 'user correction'): Promise<MemoryEntry | undefined> {
    await this.readyPromise
    const existing = this.readNow(id)
    if (!existing)
      return undefined
    if (existing.status === 'deleted') {
      this.purgeMemory(existing, 'legacy-deleted')
      return undefined
    }

    return this.transaction(() => {
      const next = this.writeNow({
        ...input,
        id: undefined,
        type: input.type ?? existing.type,
        level: input.level ?? existing.level,
        status: input.status ?? 'active',
        confidence: input.confidence ?? Math.max(existing.confidence, 0.85),
        importance: input.importance ?? existing.importance,
        stability: input.stability ?? existing.stability,
        sensitivity: input.sensitivity ?? existing.sensitivity,
        needsConfirmation: input.needsConfirmation ?? false,
        sourceMessageIds: input.sourceMessageIds ?? existing.sourceMessageIds,
        tags: input.tags ?? existing.tags,
      })

      this.saveVersion(existing, `correct:${reason}`)
      this.db.prepare(`
        UPDATE memories
        SET status = 'corrected',
            superseded_by = ?,
            needs_confirmation = 0,
            version = version + 1,
            updated_at = ?
        WHERE id = ? AND character_id = ?
      `).run(next.id, Date.now(), id, this.characterId)

      this.db.prepare(`
        INSERT INTO memory_relations (id, from_memory_id, to_memory_id, relation_type, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(crypto.randomUUID(), id, next.id, 'corrects', Date.now())

      return next
    })
  }

  async forget(id: string): Promise<boolean> {
    await this.readyPromise
    const existing = this.readNow(id)
    if (!existing)
      return false
    this.purgeMemory(existing, 'forgotten')
    return true
  }

  async isSuppressed(description: string, body: string): Promise<boolean> {
    await this.readyPromise
    return this.matchingSuppressions(description, body).length > 0
  }

  async clear(): Promise<void> {
    await this.readyPromise
    this.transaction(() => {
      const ids = (this.db.prepare('SELECT id FROM memories WHERE character_id = ?')
        .all(this.characterId) as Array<{ id: string }>).map(row => row.id)
      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(',')
        this.db.prepare(`DELETE FROM memory_relations WHERE from_memory_id IN (${placeholders}) OR to_memory_id IN (${placeholders})`)
          .run(...ids, ...ids)
        this.db.prepare(`DELETE FROM memory_versions WHERE memory_id IN (${placeholders})`).run(...ids)
        this.db.prepare('DELETE FROM memories WHERE character_id = ?').run(this.characterId)
      }
      // Clearing memory is a reset, so the derived suppression fingerprints
      // go too rather than remaining as hidden memory-derived data.
      this.db.prepare('DELETE FROM memory_suppressions WHERE character_id = ?').run(this.characterId)
    })
  }

  async stats(): Promise<MemoryStats> {
    await this.readyPromise
    const row = this.db.prepare(`
      SELECT
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN status = 'candidate' THEN 1 ELSE 0 END) AS candidates,
        COUNT(*) AS total
      FROM memories
      WHERE status != 'deleted' AND character_id = ?
    `).get(this.characterId) as { active?: number | null, candidates?: number | null, total?: number | null } | undefined

    return {
      active: Number(row?.active ?? 0),
      candidates: Number(row?.candidates ?? 0),
      total: Number(row?.total ?? 0),
    }
  }

  private transaction<T>(work: () => T): T {
    if (this.transactionDepth > 0)
      return work()
    this.db.exec('BEGIN IMMEDIATE')
    this.transactionDepth += 1
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    }
    catch (error) {
      try {
        this.db.exec('ROLLBACK')
      }
      catch {
        // Preserve the original failure.
      }
      throw error
    }
    finally {
      this.transactionDepth -= 1
    }
  }

  private suppressions(): Array<MemorySuppression & { id: string }> {
    const rows = this.db.prepare(`
      SELECT id, description_fingerprint, body_fingerprint,
             description_token_hashes, body_token_hashes
      FROM memory_suppressions
      WHERE character_id = ?
    `).all(this.characterId) as unknown as MemorySuppressionRow[]
    return rows.map(row => ({
      id: row.id,
      descriptionFingerprint: row.description_fingerprint,
      bodyFingerprint: row.body_fingerprint,
      descriptionTokenHashes: parseStringArray(row.description_token_hashes),
      bodyTokenHashes: parseStringArray(row.body_token_hashes),
    }))
  }

  private matchingSuppressions(
    description: string,
    body: string,
  ): Array<MemorySuppression & { id: string }> {
    return this.suppressions().filter(suppression => (
      matchesMemorySuppression(description, body, [suppression])
    ))
  }

  /**
   * Remove every plaintext copy of one memory.
   *
   * Only a suppression fingerprint remains, so the extractor cannot learn the
   * same fact again while no readable version survives in the database.
   */
  private purgeMemory(memory: MemoryEntry, reason: string): void {
    this.transaction(() => {
      const suppression = createMemorySuppression(memory.description, memory.body)
      this.db.prepare(`
        INSERT INTO memory_suppressions (
          id, character_id, description_fingerprint, body_fingerprint,
          description_token_hashes, body_token_hashes, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        this.characterId,
        suppression.descriptionFingerprint,
        suppression.bodyFingerprint,
        JSON.stringify(suppression.descriptionTokenHashes),
        JSON.stringify(suppression.bodyTokenHashes),
        reason,
        Date.now(),
      )
      this.db.prepare('DELETE FROM memory_relations WHERE from_memory_id = ? OR to_memory_id = ?')
        .run(memory.id, memory.id)
      this.db.prepare('DELETE FROM memory_versions WHERE memory_id = ?').run(memory.id)
      this.db.prepare('DELETE FROM memories WHERE id = ? AND character_id = ?')
        .run(memory.id, this.characterId)
    })
  }

  private saveVersion(memory: MemoryEntry, reason: string) {
    this.db.prepare(`
      INSERT INTO memory_versions (id, memory_id, version, snapshot, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      memory.id,
      memory.version,
      JSON.stringify(memory),
      reason,
      Date.now(),
    )
  }

  private readNow(id: string): MemoryEntry | undefined {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ? AND character_id = ?')
      .get(id, this.characterId) as unknown as MemoryRow | undefined
    return row ? rowToMemory(row) : undefined
  }

  /** Whether an id exists at all, for a different character. */
  private otherCharacterOwns(id: string): boolean {
    const row = this.db.prepare('SELECT character_id FROM memories WHERE id = ?').get(id) as { character_id?: string } | undefined
    return row !== undefined && row.character_id !== this.characterId
  }

  private async migrateLegacyJson(path: string) {
    const migrated = this.db.prepare('SELECT value FROM meta WHERE key = ?').get('legacy_json_migrated') as { value?: string } | undefined
    if (migrated)
      return

    try {
      // Read through a dynamically imported `node:fs` so this module stays
      // importable in a Web Worker: the phone never calls this method (its
      // only caller is the desktop entry), and a static import would put Node
      // built-ins in the Worker bundle.
      const { readFileSync } = await import('node:fs')
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
      const records = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { entries?: unknown }).entries)
          ? (parsed as { entries: unknown[] }).entries
          : []

      for (const raw of records) {
        if (!raw || typeof raw !== 'object')
          continue
        const entry = raw as Record<string, unknown>
        if (typeof entry.description !== 'string' || typeof entry.body !== 'string')
          continue

        const text = `${entry.description}\n${entry.body}`
        const input: MemoryInput = {
          ...(typeof entry.id === 'string' ? { id: entry.id } : {}),
          type: 'other',
          level: 2,
          description: entry.description,
          body: entry.body,
          status: 'active',
          confidence: 0.8,
          importance: 0.6,
          stability: 90,
          sensitivity: isSensitiveFact(text) || isLifeSensitiveFact(text) ? 'sensitive' : 'normal',
          needsConfirmation: false,
          sourceMessageIds: [],
          tags: ['migrated'],
          ...(typeof entry.createdAt === 'number' ? { createdAt: entry.createdAt } : {}),
          ...(typeof entry.updatedAt === 'number' ? { updatedAt: entry.updatedAt } : {}),
        }
        // `data/memory.json` predates characters and holds 麻衣's facts. Writing
        // it through this store's character would stamp the old persona's
        // memories as whoever happens to be the configured default, and the
        // migration marker would then make that permanent.
        if (this.characterId === LEGACY_JSON_OWNER)
          this.writeNow(input)
        else
          this.insertForCharacter(LEGACY_JSON_OWNER, input)
      }

      this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('legacy_json_migrated', String(Date.now()))
    }
    catch (error) {
      console.warn('[memory] Failed to migrate legacy JSON:', error)
    }
  }

  /**
   * Insert a row for another character, used only by the legacy JSON migration.
   *
   * Deliberately does not go through `writeNow`: that method refuses ids owned
   * by a different character, which is exactly what this one-time import is.
   * Existing rows of the target character are left alone.
   */
  private insertForCharacter(characterId: string, input: MemoryInput): void {
    const body = input.body.trim()
    const description = (input.description.trim() || body.slice(0, 80)).slice(0, 150)
    const status = input.status ?? 'active'
    const entry: MemoryEntry = {
      id: input.id ?? crypto.randomUUID(),
      type: input.type ?? 'other',
      level: input.level ?? 2,
      description,
      body,
      tags: [...new Set(input.tags ?? [])].slice(0, 10),
      status,
      confidence: clamp01(input.confidence ?? 0.8),
      importance: clamp01(input.importance ?? 0.5),
      stability: Math.max(1, input.stability ?? 30),
      sensitivity: input.sensitivity ?? 'normal',
      needsConfirmation: input.needsConfirmation ?? status === 'candidate',
      sourceMessageIds: [...new Set(input.sourceMessageIds ?? [])],
      accessCount: 0,
      createdAt: input.createdAt ?? Date.now(),
      updatedAt: input.updatedAt ?? Date.now(),
      version: 1,
    }

    this.db.prepare(`
      INSERT OR IGNORE INTO memories (
        id, character_id, type, level, description, body, tags, status, confidence, importance,
        stability, sensitivity, needs_confirmation, source_message_ids, valid_from,
        valid_until, last_accessed_at, access_count, created_at, updated_at,
        superseded_by, version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.id,
      characterId,
      entry.type,
      entry.level,
      entry.description,
      entry.body,
      stringifyArray(entry.tags),
      entry.status,
      entry.confidence,
      entry.importance,
      entry.stability,
      entry.sensitivity,
      entry.needsConfirmation ? 1 : 0,
      stringifyArray(entry.sourceMessageIds),
      entry.validFrom ?? null,
      entry.validUntil ?? null,
      entry.lastAccessedAt ?? null,
      entry.accessCount,
      entry.createdAt,
      entry.updatedAt,
      entry.supersededBy ?? null,
      entry.version,
    )
    this.saveVersion(entry, 'migrate')
  }
}
