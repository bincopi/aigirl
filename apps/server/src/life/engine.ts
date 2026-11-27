import type { DatabaseSync } from 'node:sqlite'

import type {
  LifeEvent,
  LifeMood,
  LifeScheduleBlock,
  LifeState,
  LifeThread,
  LifeTodaySnapshot,
} from '@aigirl/shared'

import { estimateTokens } from '@aigirl/shared'

import { generateDayPlan } from './planner'
import { LifeStore } from './store'
import {
  addDays,
  dateKey,
  dateKeyToTimestamp,
  endOfDay,
  formatClock,
  LIFE_TIMEZONE,
  startOfDay,
} from './time'

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_CATCH_UP_DAYS = 14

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

function energyLabel(value: number): string {
  if (value >= 70)
    return '充沛'
  if (value >= 40)
    return '一般'
  return '疲惫'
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
  else {
    state.energy += 4
    state.stress -= 3
  }

  state.moodScore = clamp(state.moodScore)
  state.energy = clamp(state.energy)
  state.stress = clamp(state.stress)
  state.focus = clamp(state.focus)
  state.socialBattery = clamp(state.socialBattery)
  state.mood = deriveMood(state)
  state.updatedAt = now
}

function relativeDayLabel(date: string, today: string): string {
  const dayMs = 86_400_000
  const diff = Math.round((dateKeyToTimestamp(today) - dateKeyToTimestamp(date)) / dayMs)
  if (diff === 1)
    return '昨天'
  if (diff === 2)
    return '前天'
  if (diff > 2 && diff <= 7)
    return `${diff} 天前`
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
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
    ? input.recentEvents
        .map(event => (event.outcome || event.title).replace(/[。；]+$/, ''))
        .join('；')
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

      this.withTransaction(() => {
        this.ensureDay(date, nowMs, clock.seedVersion)
        this.resolveDue(date, cutoff, nowMs)
        if (cutoff >= dayEnd)
          this.finishDay(date, nowMs)
        this.store.writeClock({
          simulatedAt: cutoff,
          lastAdvancedAt: cutoff,
          seedVersion: clock.seedVersion,
          timezone: LIFE_TIMEZONE,
        })
      })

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
      .sort((left, right) => right.endAt - left.endAt)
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

  private ensureDay(date: string, now: number, seedVersion: number): void {
    if (this.store.readDay(date))
      return

    const plan = generateDayPlan({
      characterId: this.characterId,
      date,
      seedVersion,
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

    if (resolved.length === 0) {
      const state = this.store.readState(now)
      state.energy = clamp(state.energy + 4)
      state.stress = clamp(state.stress - 3)
      state.socialBattery = clamp(state.socialBattery + 2)
      state.mood = deriveMood(state)
      state.updatedAt = now
      this.store.writeState(state)
    }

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
