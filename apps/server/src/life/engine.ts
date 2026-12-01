import type { DatabaseSync } from 'node:sqlite'

import type {
  LifeBlockKind,
  LifeEvent,
  LifeMood,
  LifePreset,
  LifeScheduleBlock,
  LifeState,
  LifeTemplateSet,
  LifeThread,
  LifeTodaySnapshot,
} from '@aigirl/shared'

import { estimateTokens } from '@aigirl/shared'

import { generateDayPlan } from './planner'
import { LifeStore } from './store'
import {
  addDays,
  atTime,
  dateKey,
  dateKeyToTimestamp,
  endOfDay,
  formatClock,
  LIFE_TIMEZONE,
  relativeDayLabel,
  startOfDay,
} from './time'

import type { QueuedShare } from './store'

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_CATCH_UP_DAYS = 14
/** How long a lived-through event stays worth mentioning. */
const SHARE_TTL_MS = 3 * DAY_MS
/** Items older than this are dropped even if their TTL somehow says otherwise. */
const SHARE_RETENTION_MS = 14 * DAY_MS
/**
 * Only a real absence counts as "she lived through this without him".
 *
 * Between two turns of an ongoing conversation the clock also advances, but
 * nothing is missed there: the event was already part of the life context the
 * model was handed. Ninety minutes is roughly the line between "stepped away"
 * and "still here".
 */
const SHARE_MIN_GAP_MS = 90 * 60 * 1000
/** Event kinds that are never worth bringing up on her own. */
const SHARE_QUIET_KINDS = new Set(['sleep', 'routine', 'meal', 'rest'])

const MOOD_LABELS: Record<LifeMood, string> = {
  calm: '平静',
  happy: '有点开心',
  irritated: '有点烦躁',
  sad: '低落',
  tired: '疲惫',
  anxious: '有点紧张',
  excited: '兴奋',
}

function clamp(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)))
}

/**
 * Where her state settles when nothing unusual is going on.
 *
 * The daily rhythm drains and refills; these are the levels it drains and
 * refills around. Without a pull toward them the numbers only ever ratchet in
 * one direction, ending at 0 energy or 100 stress within a week.
 */
const BASELINE_MOOD = 62
const BASELINE_SOCIAL = 58
const BASELINE_STRESS = 34
const BASELINE_ENERGY = 68
const BASELINE_FOCUS = 65

function energyLabel(value: number): string {
  if (value >= 70)
    return '还可以'
  if (value >= 40)
    return '一般'
  return '不太够'
}

function stressLabel(value: number): string {
  if (value >= 70)
    return '高'
  if (value >= 40)
    return '中'
  return '低'
}

function deriveMood(state: LifeState): LifeMood {
  if (state.stress >= 70)
    return 'anxious'
  if (state.energy <= 30)
    return 'tired'
  if (state.moodScore >= 72)
    return 'happy'
  if (state.moodScore <= 35)
    return 'sad'
  if (state.stress >= 55 && state.moodScore < 52)
    return 'irritated'
  return 'calm'
}

function applyEvent(state: LifeState, event: LifeEvent, now: number): void {
  if (event.kind === 'work') {
    state.energy -= 8
    state.focus -= 4
    state.stress += 6
    if (/顺利|不错/.test(event.outcome))
      state.moodScore += 6
    if (/等通知|改|难/.test(event.outcome))
      state.stress += 5
  }
  else if (event.kind === 'social') {
    state.moodScore += 6
    state.socialBattery += 8
    state.energy -= 4
  }
  else if (event.kind === 'personal') {
    state.moodScore += 3
    state.stress -= 3
  }
  // routine / meal / rest / free events carry no state change of their own:
  // the block recovery below already accounts for them, and counting both would
  // pay her twice for the same hour.

  state.moodScore = clamp(state.moodScore)
  state.energy = clamp(state.energy)
  state.stress = clamp(state.stress)
  state.focus = clamp(state.focus)
  state.socialBattery = clamp(state.socialBattery)
  state.mood = deriveMood(state)
  state.updatedAt = now
}

/**
 * Recovery that comes from simply living through a block.
 *
 * This is the counterweight to work draining her. Before it existed the only
 * recovery ran on days with zero events, which never happened on a weekday
 * (two work events are always scheduled), so energy fell to 0 and stress stuck
 * at 100 after a week. Sleep never produces an event, so it has to be handled
 * at the block level.
 */
function recoverFromBlock(state: LifeState, kind: LifeBlockKind): void {
  if (kind === 'sleep') {
    state.energy += 8
    state.focus += 3
    // Overnight is where everything drifts back toward its baseline. Each field
    // is otherwise monotonic — work only drains focus, the weekend only refills
    // it — so without this pull one direction eventually pins at 0 or 100.
    state.stress += Math.round((BASELINE_STRESS - state.stress) * 0.3)
    state.moodScore += Math.round((BASELINE_MOOD - state.moodScore) * 0.3)
    state.socialBattery += Math.round((BASELINE_SOCIAL - state.socialBattery) * 0.2)
    state.energy += Math.round((BASELINE_ENERGY - state.energy) * 0.25)
    state.focus += Math.round((BASELINE_FOCUS - state.focus) * 0.25)
  }
  else if (kind === 'routine') {
    state.stress -= 2
  }
  else if (kind === 'meal') {
    state.energy += 1
    state.stress -= 1
  }
  else if (kind === 'rest') {
    state.energy += 4
    state.stress -= 4
    state.focus += 2
  }
  else {
    return
  }

  state.moodScore = clamp(state.moodScore)
  state.energy = clamp(state.energy)
  state.stress = clamp(state.stress)
  state.focus = clamp(state.focus)
  state.socialBattery = clamp(state.socialBattery)
}

function buildContext(input: {
  now: number
  state: LifeState
  current: LifeScheduleBlock | null
  upcoming: LifeScheduleBlock[]
  recentEvents: LifeEvent[]
  threads: LifeThread[]
  pastDays?: Array<{ date: string, summary: string }> | undefined
  today?: string | undefined
}): string {
  const current = input.current
  const activity = current
    ? `正在${current.kind === 'sleep' ? '休息' : current.title}${current.location ? `（${current.location}）` : ''}`
    : '暂时空着'
  const upcoming = input.upcoming.length > 0
    ? input.upcoming.map(block => `${formatClock(block.startAt)} ${block.title}`).join('；')
    : '没有特别的安排'
  const recent = input.recentEvents.length > 0
    ? [...new Set(
        input.recentEvents
          .map(event => (event.outcome || event.title).replace(/[。；]+$/, '').trim())
          .filter(Boolean),
      )].join('；')
    : '今天暂时没什么特别的事'
  const thread = input.threads[0]?.title || '没有特别惦记的事'

  const lines = [
    '当前生活（背景，不要逐条播报）：',
    `- 现在 ${formatClock(input.now)}，${activity}；${MOOD_LABELS[input.state.mood]}，精力${energyLabel(input.state.energy)}，压力${stressLabel(input.state.stress)}。`,
    `- 今天剩下：${upcoming}。`,
    `- 最近：${recent}。`,
    `- 最近在忙：${thread}。`,
  ]

  if (input.pastDays?.length && input.today) {
    const review = input.pastDays
      .map((day) => {
        // Stored summaries join outcomes with "；"; dedupe and normalize the
        // tail so the line does not end up with "。；" or repeated phrases.
        const parts = [...new Set(
          day.summary
            .split(/[；;]/)
            .map(part => part.trim().replace(/[。；;]+$/, ''))
            .filter(Boolean),
        )]
        if (parts.length === 0)
          return ''
        return `${relativeDayLabel(day.date, input.today as string)}${parts.join('、')}`
      })
      .filter(Boolean)
      .join('；')
    if (review)
      lines.push(`- 这几天：${review}。`)
  }

  let text = lines.join('\n')
  while (estimateTokens(text) > 420 && lines.length > 3) {
    lines.pop()
    text = lines.join('\n')
  }
  return text
}

export class LifeEngine {
  private readonly store: LifeStore

  constructor(
    private readonly db: DatabaseSync,
    private readonly characterId: string,
    private readonly seedVersion = 1,
    private readonly preset?: LifePreset | undefined,
    private readonly template?: LifeTemplateSet | undefined,
  ) {
    this.store = new LifeStore(db, characterId)
  }

  advanceTo(now: Date): void {
    const nowMs = now.getTime()
    let clock = this.store.readClock()
    if (!clock) {
      clock = {
        simulatedAt: startOfDay(nowMs),
        lastAdvancedAt: startOfDay(nowMs),
        seedVersion: this.seedVersion,
        timezone: LIFE_TIMEZONE,
      }
      this.store.writeClock(clock)
    }

    if (nowMs < clock.lastAdvancedAt) {
      clock.simulatedAt = nowMs
      clock.lastAdvancedAt = nowMs
      this.store.writeClock(clock)
      return
    }

    const fromDate = dateKey(clock.lastAdvancedAt)
    const toDate = dateKey(nowMs)
    const elapsedDays = Math.floor((startOfDay(nowMs) - startOfDay(clock.lastAdvancedAt)) / DAY_MS)
    const startDate = elapsedDays > MAX_CATCH_UP_DAYS
      ? dateKey(startOfDay(nowMs) - MAX_CATCH_UP_DAYS * DAY_MS)
      : fromDate

    let date = startDate
    while (date <= toDate) {
      const dayEnd = endOfDay(dateKeyToTimestamp(date))
      const cutoff = date === toDate ? nowMs : dayEnd
      const previous = clock.lastAdvancedAt

      this.withTransaction(() => {
        this.ensureDay(date, nowMs, clock.seedVersion)
        this.resolveDue(date, cutoff, nowMs)
        this.recoverDueBlocks(date, cutoff, nowMs)
        // Any event resolved after the user last looked at the app is something
        // she can bring up herself on the next visit.
        this.queueShareableEvents(previous, cutoff, cutoff - previous)
        if (cutoff >= dayEnd)
          this.finishDay(date, nowMs)
        this.store.writeClock({
          simulatedAt: cutoff,
          lastAdvancedAt: cutoff,
          seedVersion: clock.seedVersion,
          timezone: LIFE_TIMEZONE,
        })
      })

      // Keep the in-memory clock in step with the store so the next day only
      // scans its own window instead of re-walking the whole gap.
      clock.simulatedAt = cutoff
      clock.lastAdvancedAt = cutoff
      date = addDays(date, 1)
    }

    this.store.closeOldThreads(startOfDay(nowMs) - 7 * DAY_MS, nowMs)
  }

  getToday(now: Date): LifeTodaySnapshot {
    this.advanceTo(now)
    const nowMs = now.getTime()
    const date = dateKey(nowMs)
    const clock = this.store.readClock() ?? {
      simulatedAt: nowMs,
      lastAdvancedAt: nowMs,
      seedVersion: this.seedVersion,
      timezone: LIFE_TIMEZONE,
    }
    const state = this.store.readState(nowMs)
    const day = this.store.readDay(date)
    const plan = day?.blocks ?? []
    const events = this.store.listEvents(date)
    const current = plan.find(block => block.startAt <= nowMs && nowMs < block.endAt) ?? null
    const upcoming = plan.filter(block => block.startAt > nowMs).slice(0, 2)
    const recentEvents = events
      .filter(event => event.status === 'resolved' && event.endAt <= nowMs && event.importance >= 0.3)
      // Work and social matter more to recall than whether she ate noodles.
      // Rank by importance first, then recency, so the two shown are not just
      // the two most recent small things.
      .sort((left, right) => right.importance - left.importance || right.endAt - left.endAt)
      .slice(0, 2)
    const threads = this.store.listActiveThreads()
    const pastDays = this.store.listRecentDaySummaries(date, 2)

    return {
      clock,
      state,
      date,
      plan,
      current,
      upcoming,
      recentEvents,
      threads,
      pastDays,
      context: buildContext({ now: nowMs, state, current, upcoming, recentEvents, threads, pastDays, today: date }),
    }
  }

  getContext(now: Date): string {
    return this.getToday(now).context
  }

  /**
   * One advance, then everything the chat turn needs from the life system.
   *
   * Both are read in the same call so a turn never advances the clock twice and
   * the life slice and the share queue always describe the same moment.
   */
  getChatView(now: Date): { context: string, shares: QueuedShare[], nextStartAt?: number } {
    const snapshot = this.getToday(now)
    const nowMs = now.getTime()
    this.store.pruneShareQueue(nowMs, nowMs - SHARE_RETENTION_MS)
    // Anything already shown as "最近" in the life slice is in the prompt; the
    // share block must not repeat it back to her in the same turn.
    const alreadyTold = new Set(snapshot.recentEvents.map(event => event.id))
    const shares = this.store.listPendingShares(nowMs, 4)
      .filter(item => !alreadyTold.has(item.eventId))
      .slice(0, 2)
    const nextBlock = snapshot.plan.find(block => block.startAt > nowMs)
    return {
      context: snapshot.context,
      shares,
      ...(nextBlock ? { nextStartAt: nextBlock.startAt } : {}),
    }
  }

  /**
   * Whether she is asleep right now, and when she is due to wake.
   *
   * Used to answer a very late message with a short "she's asleep" reply
   * instead of a model call. The morning block is not part of the sleep window
   * — waking up and getting ready is fine to be interrupted.
   */
  sleepWindow(now: Date): { asleep: boolean, wakeAt?: number } {
    this.advanceTo(now)
    const nowMs = now.getTime()
    const date = dateKey(nowMs)
    const day = this.store.readDay(date)
    const plan = day?.blocks ?? []

    const sleep = plan.find(block => block.kind === 'sleep')
    if (sleep) {
      // A sleeping block can start the previous evening (endAt next day) or,
      // for the night in progress, still be today's 00:00 block.
      if (sleep.startAt <= nowMs && nowMs < sleep.endAt)
        return { asleep: true, wakeAt: sleep.endAt }
      return { asleep: false }
    }

    // No plan yet for today: fall back to a plain clock window, so a first-ever
    // message at 3am still gets a sensible answer.
    const hour = Number(formatClock(nowMs).slice(0, 2))
    if (hour >= 0 && hour < 7) {
      const wakeAt = atTime(date, 7, 30)
      return { asleep: true, ...(wakeAt > nowMs ? { wakeAt } : {}) }
    }
    return { asleep: false }
  }

  /**
   * Everything she could bring up herself on this visit.
   *
   * Reading is separate from marking as offered: opening the app and reading
   * the page must not use up an item's chances.
   */
  getPendingShares(now: Date): QueuedShare[] {
    return this.getChatView(now).shares
  }

  markSharesOffered(eventIds: string[]): void {
    this.store.markSharesOffered(eventIds)
  }

  /**
   * Queue events that ended while the user was away.
   *
   * Both gates matter: the event must have ended after the user last looked,
   * and the gap must be long enough that they actually missed it. A long gap is
   * also what keeps the queue from filling up during an ordinary conversation —
   * between turns nothing is missed, because the event was part of the life
   * context the last turn's prompt carried.
   */
  private queueShareableEvents(after: number, cutoff: number, sinceLastVisit: number): void {
    if (sinceLastVisit < SHARE_MIN_GAP_MS)
      return
    const ended = this.store.listEventsForSharing(after, cutoff)
    if (ended.length === 0)
      return

    const pending = this.store.listPendingShares(cutoff, 50)
    const queuedIds = new Set(pending.map(item => item.eventId))
    // The same outcome text means the same moment; do not offer it twice.
    const queuedDetails = new Set(pending.map(item => item.detail))

    for (const event of ended) {
      if (SHARE_QUIET_KINDS.has(event.kind) || event.importance < 0.3)
        continue
      const detail = (event.outcome || event.summary || event.title).replace(/[。；;]+$/, '').trim().slice(0, 120)
      if (!detail || queuedIds.has(event.id) || queuedDetails.has(detail))
        continue

      queuedIds.add(event.id)
      queuedDetails.add(detail)
      this.store.enqueueShare({
        eventId: event.id,
        date: dateKey(event.endAt),
        kind: event.kind,
        title: event.title,
        detail,
        importance: event.importance,
        queuedAt: cutoff,
        // Measured from when it ended, not from when it was queued: after a
        // two-week catch-up the oldest days are already stale.
        expiresAt: event.endAt + SHARE_TTL_MS,
      })
    }
  }

  private ensureDay(date: string, now: number, seedVersion: number): void {
    if (this.store.readDay(date))
      return

    const plan = generateDayPlan({
      characterId: this.characterId,
      date,
      seedVersion,
      ...(this.preset ? { preset: this.preset } : {}),
      ...(this.template ? { template: this.template } : {}),
    })
    this.store.insertDay({
      id: `day:${this.characterId}:${date}`,
      date,
      templateId: plan.templateId,
      seed: plan.seed,
      blocks: plan.blocks,
      now,
    })
    for (const event of plan.events)
      this.store.insertEvent(event, date, now)
    if (plan.thread)
      this.store.insertThread(plan.thread, now)
  }

  private resolveDue(date: string, cutoff: number, now: number): LifeEvent[] {
    const due = this.store.listDueEvents(date, cutoff)
    if (due.length === 0)
      return []

    const state = this.store.readState(now)
    for (const event of due) {
      this.store.resolveEvent(event.id, now)
      applyEvent(state, event, now)
      if (event.threadId)
        this.store.touchThread(event.threadId, event.endAt)
    }
    this.store.writeState(state)
    return due
  }

  /**
   * Apply the recovery each finished block owes her, once.
   *
   * Blocks are marked `done` as they are credited, so a second advance in the
   * same hour does not recover twice. Events carry their own effects in
   * applyEvent; this is only the living-through-it part.
   */
  private recoverDueBlocks(date: string, cutoff: number, now: number): void {
    const day = this.store.readDay(date)
    if (!day)
      return
    const pending = day.blocks.filter(block => block.status === 'planned' && block.endAt <= cutoff)
    if (pending.length === 0)
      return

    const state = this.store.readState(now)
    for (const block of pending)
      recoverFromBlock(state, block.kind)
    state.mood = deriveMood(state)
    state.updatedAt = now
    this.store.writeState(state)

    const doneIds = new Set(pending.map(block => block.id))
    this.store.updateDayBlocks(
      date,
      day.blocks.map(block => (doneIds.has(block.id) ? { ...block, status: 'done' as const } : block)),
    )
  }

  private finishDay(date: string, now: number): void {
    const day = this.store.readDay(date)
    if (!day || day.status === 'simulated')
      return

    const resolved = this.store.listEvents(date)
      .filter(event => event.status === 'resolved')
    const summary = resolved
      .filter(event => event.importance >= 0.3)
      .map(event => event.outcome || event.title)
      .join('；')

    this.store.updateDaySummary(
      date,
      summary.slice(0, 300) || '今天比较安静，按自己的节奏过了一天。',
      'simulated',
    )
  }

  private withTransaction(work: () => void): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      work()
      this.db.exec('COMMIT')
    }
    catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
