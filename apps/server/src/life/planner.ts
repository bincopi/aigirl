import type {
  LifeBlockKind,
  LifeEvent,
  LifeScheduleBlock,
  LifeThread,
} from '@aigirl/shared'

import { chance, hashString, mulberry32, pick } from './random'
import {
  atTime,
  dateKeyToTimestamp,
  addDays,
  startOfDay,
  weekStart,
  weekday,
} from './time'

interface BlockTemplate {
  kind: LifeBlockKind
  title: string
  start: readonly [number, number]
  end: readonly [number, number]
}

interface WorkVariant {
  title: string
  location: string
  thread: string
}

const WEEKDAY_TEMPLATE: readonly BlockTemplate[] = [
  { kind: 'sleep', title: '睡眠', start: [0, 0], end: [7, 30] },
  { kind: 'routine', title: '起床、洗漱、早餐', start: [7, 30], end: [9, 0] },
  { kind: 'work', title: '工作', start: [9, 30], end: [11, 30] },
  { kind: 'meal', title: '午餐', start: [12, 0], end: [13, 0] },
  { kind: 'work', title: '工作', start: [14, 0], end: [17, 0] },
  { kind: 'meal', title: '晚餐', start: [18, 0], end: [19, 0] },
  { kind: 'personal', title: '自由时间', start: [20, 0], end: [22, 30] },
  { kind: 'routine', title: '准备休息', start: [22, 30], end: [24, 0] },
]

const FRIDAY_TEMPLATE: readonly BlockTemplate[] = [
  { kind: 'sleep', title: '睡眠', start: [0, 0], end: [7, 30] },
  { kind: 'routine', title: '起床、洗漱、早餐', start: [7, 30], end: [9, 0] },
  { kind: 'work', title: '工作', start: [9, 30], end: [11, 30] },
  { kind: 'meal', title: '午餐', start: [12, 0], end: [13, 0] },
  { kind: 'work', title: '工作', start: [14, 0], end: [16, 30] },
  { kind: 'meal', title: '晚餐', start: [18, 0], end: [19, 0] },
  { kind: 'social', title: '和朋友见面', start: [20, 0], end: [22, 30] },
  { kind: 'routine', title: '准备休息', start: [22, 30], end: [24, 0] },
]

const SATURDAY_TEMPLATE: readonly BlockTemplate[] = [
  { kind: 'sleep', title: '睡眠', start: [0, 0], end: [8, 30] },
  { kind: 'routine', title: '起床、洗漱、早餐', start: [8, 30], end: [10, 0] },
  { kind: 'personal', title: '出门走走', start: [10, 30], end: [12, 0] },
  { kind: 'meal', title: '午餐', start: [12, 0], end: [13, 0] },
  { kind: 'social', title: '和朋友见面', start: [14, 0], end: [17, 0] },
  { kind: 'meal', title: '晚餐', start: [18, 0], end: [19, 0] },
  { kind: 'personal', title: '自由时间', start: [20, 0], end: [23, 0] },
]

const SUNDAY_TEMPLATE: readonly BlockTemplate[] = [
  { kind: 'sleep', title: '睡眠', start: [0, 0], end: [9, 0] },
  { kind: 'routine', title: '起床、洗漱、早餐', start: [9, 0], end: [10, 30] },
  { kind: 'personal', title: '读书、听音乐', start: [11, 0], end: [12, 30] },
  { kind: 'meal', title: '午餐', start: [12, 30], end: [13, 30] },
  { kind: 'rest', title: '午休', start: [14, 0], end: [16, 0] },
  { kind: 'personal', title: '整理房间', start: [17, 0], end: [18, 0] },
  { kind: 'meal', title: '晚餐', start: [18, 30], end: [19, 30] },
  { kind: 'rest', title: '安静地待着', start: [20, 0], end: [23, 0] },
]

const WORK_VARIANTS: readonly WorkVariant[] = [
  { title: '新剧拍摄', location: '摄影棚', thread: '新剧拍摄' },
  { title: '广告试镜', location: '试镜间', thread: '广告试镜' },
  { title: '剧本围读', location: '公司会议室', thread: '新剧本围读' },
  { title: '杂志采访', location: '采访间', thread: '杂志采访' },
]

const PERSONAL_PLACES = ['常去的咖啡店', '书店', '健身房', '家里'] as const

const WORK_OUTCOMES = [
  '结束得比预想晚，但整体还算顺利。',
  '临场改了一段，她回来路上还在想。',
  '导演让她回去等通知。',
  '现场气氛不错，收工后还多聊了几句。',
] as const

const SOCIAL_OUTCOMES = [
  '朋友迟到了半小时，不过聊得还算开心。',
  '听到一件让她有点在意的事。',
  '路过一家新开的店，记下了地址。',
] as const

const PERSONAL_OUTCOMES = [
  '在咖啡店坐了一会儿，脑子清静了些。',
  '没买到想要的东西，随便逛了逛。',
  '回家路上买了点吃的。',
] as const

/**
 * Everyday things that happen between the "real" events.
 *
 * Without these the life slice showed work twice a day and almost nothing else,
 * so she read as if her whole life were auditions. These are ordinary, low
 * importance and mostly domestic — the point is that she has a life outside
 * work, not that something dramatic happened.
 */
const ROUTINE_OUTCOMES = [
  '起得比闹钟早，磨蹭了一会儿才离开床。',
  '早餐煎了蛋，厨房收拾得比平时干净。',
  '洗澡时想通了昨天没想明白的一件事。',
  '换了身衣服，顺手把晾着的衣服收了。',
] as const

const MEAL_OUTCOMES = [
  '随便煮了点面。',
  '中午吃的是昨晚剩下的。',
  '一个人吃饭，顺便刷了会儿手机。',
  '楼下那家店今天排队，她没等。',
] as const

const REST_OUTCOMES = [
  '窝在沙发上没做什么，一抬头就过了两小时。',
  '午睡睡得有点沉，醒来愣了一会儿。',
  '靠在床头翻了很久的旧照片。',
] as const

const FREE_OUTCOMES = [
  '晚上在看剧本，边看边记了几笔。',
  '开了部电影，看到一半睡着了。',
  '整理了一下房间，丢掉一些一直没用的东西。',
  '在阳台上站了一会儿，没做别的。',
] as const

/** Kinds that are ordinary enough to only sometimes become a sharable event. */
const EVERYDAY_KINDS = new Set<LifeBlockKind>(['routine', 'meal', 'rest']);
const FREE_KINDS = new Set<LifeBlockKind>(['personal'])

export interface GeneratedDayPlan {
  templateId: string
  seed: string
  blocks: LifeScheduleBlock[]
  events: LifeEvent[]
  thread?: LifeThread
}

function boundary(date: string, hour: number, minute: number): number {
  if (hour >= 24)
    return dateKeyToTimestamp(addDays(date, 1))
  return atTime(date, hour, minute)
}

function templateFor(date: string): { id: string, blocks: readonly BlockTemplate[] } {
  const day = weekday(date)
  if (day === 0)
    return { id: 'sunday', blocks: SUNDAY_TEMPLATE }
  if (day === 6)
    return { id: 'saturday', blocks: SATURDAY_TEMPLATE }
  if (day === 5)
    return { id: 'friday', blocks: FRIDAY_TEMPLATE }
  return { id: 'weekday', blocks: WEEKDAY_TEMPLATE }
}

function normalizeBlocks(blocks: LifeScheduleBlock[]): LifeScheduleBlock[] {
  const sorted = [...blocks].sort((left, right) => left.startAt - right.startAt)
  const result: LifeScheduleBlock[] = []
  for (const block of sorted) {
    if (block.endAt <= block.startAt)
      continue
    const previous = result.at(-1)
    if (previous && block.startAt < previous.endAt)
      continue
    result.push(block)
  }
  return result
}

export function generateDayPlan(input: {
  characterId: string
  date: string
  seedVersion: number
}): GeneratedDayPlan {
  const seed = `${input.characterId}|${input.date}|${input.seedVersion}`
  const random = mulberry32(hashString(seed))
  const template = templateFor(input.date)
  const firstWork = pick(random, WORK_VARIANTS)
  const remainingWork = WORK_VARIANTS.filter(variant => variant !== firstWork)
  const secondWork = remainingWork.length > 0 ? pick(random, remainingWork) : firstWork
  const personalPlace = pick(random, PERSONAL_PLACES)
  const isWeekend = weekday(input.date) === 0 || weekday(input.date) === 6
  let workIndex = 0

  const rawBlocks: LifeScheduleBlock[] = template.blocks.map((block, index) => {
    let title = block.title
    let location: string | undefined

    if (block.kind === 'work') {
      const variant = workIndex === 0 ? firstWork : secondWork
      workIndex += 1
      title = variant.title
      location = variant.location
    }
    else if (block.kind === 'personal') {
      title = chance(random, 0.55) ? `在${personalPlace}` : block.title
      location = personalPlace
    }
    else if (block.kind === 'social') {
      location = chance(random, 0.5) ? '咖啡店' : '餐厅'
    }
    else if (block.kind === 'meal') {
      location = chance(random, 0.45) ? '家里' : '附近餐厅'
    }

    return {
      id: `block:${input.characterId}:${input.date}:${index}`,
      startAt: boundary(input.date, block.start[0], block.start[1]),
      endAt: boundary(input.date, block.end[0], block.end[1]),
      kind: block.kind,
      title,
      ...(location ? { location } : {}),
      status: 'planned',
    }
  })

  const blocks = normalizeBlocks(rawBlocks)
  const events: LifeEvent[] = []
  const workBlocks = blocks.filter(block => block.kind === 'work')
  const socialBlock = blocks.find(block => block.kind === 'social')
  const personalBlock = blocks.find(block => block.kind === 'personal')

  for (const [index, workBlock] of workBlocks.entries()) {
    const workVariant = WORK_VARIANTS.find(variant => variant.title === workBlock.title) ?? firstWork
    events.push({
      id: `event:${input.characterId}:${input.date}:work:${index}`,
      startAt: workBlock.startAt,
      endAt: workBlock.endAt,
      kind: 'work',
      title: `${workVariant.title}结束`,
      summary: `今天有一场${workVariant.title}。`,
      outcome: pick(random, WORK_OUTCOMES),
      importance: 0.65,
      status: 'scheduled',
      threadId: `thread:${input.characterId}:${weekStart(input.date)}:work`,
    })
  }

  if (socialBlock) {
    events.push({
      id: `event:${input.characterId}:${input.date}:social`,
      startAt: socialBlock.startAt,
      endAt: socialBlock.endAt,
      kind: 'social',
      title: '和朋友见面',
      summary: '今天和朋友约了见面。',
      outcome: pick(random, SOCIAL_OUTCOMES),
      importance: 0.45,
      status: 'scheduled',
    })
  }
  else if (personalBlock && chance(random, isWeekend ? 0.55 : 0.3)) {
    events.push({
      id: `event:${input.characterId}:${input.date}:personal`,
      startAt: personalBlock.startAt,
      endAt: personalBlock.endAt,
      kind: 'personal',
      title: `在${personalPlace}`,
      summary: '今天有一点自己的时间。',
      outcome: pick(random, PERSONAL_OUTCOMES),
      importance: 0.3,
      status: 'scheduled',
    })
  }

  // Ordinary days still leave small traces. One or two of these per day is
  // enough to keep the life slice from reading as work-only; they are capped
  // low so they never crowd out a real event in "最近".
  const everydayBlocks = blocks.filter(block => EVERYDAY_KINDS.has(block.kind))
  for (const block of everydayBlocks) {
    if (!chance(random, block.kind === 'routine' ? 0.5 : 0.35))
      continue
    events.push({
      id: `event:${input.characterId}:${input.date}:${block.kind}:${block.startAt}`,
      startAt: block.startAt,
      endAt: block.endAt,
      kind: block.kind,
      title: block.title,
      summary: '',
      outcome: pick(random, block.kind === 'meal'
        ? MEAL_OUTCOMES
        : block.kind === 'rest' ? REST_OUTCOMES : ROUTINE_OUTCOMES),
      importance: 0.3,
      status: 'scheduled',
    })
  }
  for (const block of blocks.filter(block => FREE_KINDS.has(block.kind))) {
    if (!chance(random, 0.4))
      continue
    events.push({
      id: `event:${input.characterId}:${input.date}:free:${block.startAt}`,
      startAt: block.startAt,
      endAt: block.endAt,
      kind: 'free',
      title: block.title,
      summary: '',
      outcome: pick(random, FREE_OUTCOMES),
      importance: 0.3,
      status: 'scheduled',
    })
  }

  const lastWorkBlock = workBlocks.at(-1)
  const notableWork = lastWorkBlock
    ? WORK_VARIANTS.find(variant => variant.title === lastWorkBlock.title) ?? firstWork
    : undefined
  const thread = lastWorkBlock && notableWork
    ? {
        id: `thread:${input.characterId}:${weekStart(input.date)}:work`,
        title: notableWork.thread,
        status: 'active' as const,
        importance: 0.7,
        summary: '',
        openedAt: startOfDay(dateKeyToTimestamp(input.date)),
        lastEventAt: lastWorkBlock.endAt,
      }
    : undefined

  return {
    templateId: template.id,
    seed,
    blocks,
    events,
    ...(thread ? { thread } : {}),
  }
}
