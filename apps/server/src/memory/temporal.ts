import type {
  MemoryRecurrence,
  MemoryTemporalPrecision,
  MemoryTemporalStatus,
  MemoryType,
} from '@aigirl/shared'

export const DEFAULT_MEMORY_TIMEZONE = 'Asia/Shanghai'

export interface ParsedTemporal {
  eventAt?: number | undefined
  dueAt?: number | undefined
  validFrom?: number | undefined
  validUntil?: number | undefined
  temporalStatus?: MemoryTemporalStatus | undefined
  temporalExpression: string
  temporalPrecision: MemoryTemporalPrecision
  timezone: string
  recurrence?: MemoryRecurrence | undefined
}

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  weekday: number
}

const WEEKDAYS: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
}

const CHINESE_NUMBERS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十一: 11,
  十二: 12,
  十三: 13,
  十四: 14,
  十五: 15,
  十六: 16,
  十七: 17,
  十八: 18,
  十九: 19,
  二十: 20,
  二十一: 21,
  二十二: 22,
  二十三: 23,
  二十四: 24,
  二十五: 25,
  二十六: 26,
  二十七: 27,
  二十八: 28,
  二十九: 29,
  三十: 30,
  三十一: 31,
}

export function isValidTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format()
    return true
  }
  catch {
    return false
  }
}

export function zonedParts(timestamp: number, timezone = DEFAULT_MEMORY_TIMEZONE): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(new Date(timestamp))
  const value = (type: string) => parts.find(part => part.type === type)?.value ?? ''
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(value('weekday'))
  return {
    year: Number(value('year')),
    month: Number(value('month')),
    day: Number(value('day')),
    hour: Number(value('hour')) % 24,
    minute: Number(value('minute')),
    second: Number(value('second')),
    weekday: weekday < 0 ? 0 : weekday,
  }
}

function timezoneOffset(timestamp: number, timezone: string): number {
  const parts = zonedParts(timestamp, timezone)
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  )
  return asUtc - Math.floor(timestamp / 1000) * 1000
}

/** Convert a wall-clock time in `timezone` to a Unix timestamp. */
export function zonedTimeToTimestamp(
  parts: Omit<ZonedParts, 'weekday'>,
  timezone = DEFAULT_MEMORY_TIMEZONE,
): number {
  const guess = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  )
  let timestamp = guess - timezoneOffset(guess, timezone)
  // A second pass settles DST boundaries where the first guess used the
  // offset from the other side of the transition.
  timestamp = guess - timezoneOffset(timestamp, timezone)
  return timestamp
}

function addCalendar(
  timestamp: number,
  timezone: string,
  delta: { days?: number, months?: number, years?: number },
): number {
  const parts = zonedParts(timestamp, timezone)
  const normalized = new Date(Date.UTC(
    parts.year + (delta.years ?? 0),
    parts.month - 1 + (delta.months ?? 0),
    parts.day + (delta.days ?? 0),
    parts.hour,
    parts.minute,
    parts.second,
  ))
  return zonedTimeToTimestamp({
    year: normalized.getUTCFullYear(),
    month: normalized.getUTCMonth() + 1,
    day: normalized.getUTCDate(),
    hour: normalized.getUTCHours(),
    minute: normalized.getUTCMinutes(),
    second: normalized.getUTCSeconds(),
  }, timezone)
}

export function addRecurrence(
  timestamp: number,
  recurrence: MemoryRecurrence,
  timezone = DEFAULT_MEMORY_TIMEZONE,
): number {
  const interval = Math.max(1, Math.min(365, Math.round(recurrence.interval || 1)))
  switch (recurrence.frequency) {
    case 'daily':
      return addCalendar(timestamp, timezone, { days: interval })
    case 'weekly':
      return addCalendar(timestamp, timezone, { days: interval * 7 })
    case 'monthly':
      return addCalendar(timestamp, timezone, { months: interval })
    case 'yearly':
      return addCalendar(timestamp, timezone, { years: interval })
  }
}

function startOfZonedDay(timestamp: number, timezone: string): number {
  const parts = zonedParts(timestamp, timezone)
  return zonedTimeToTimestamp({ ...parts, hour: 0, minute: 0, second: 0 }, timezone)
}

function atTime(timestamp: number, timezone: string, hour: number, minute = 0): number {
  const parts = zonedParts(timestamp, timezone)
  return zonedTimeToTimestamp({ ...parts, hour, minute, second: 0 }, timezone)
}

function parseNumber(value: string): number | undefined {
  if (/^\d+$/.test(value))
    return Number(value)
  return CHINESE_NUMBERS[value]
}

interface TimeOfDay {
  hour: number
  minute: number
  expression: string
}

function parseTimeOfDay(text: string): TimeOfDay | undefined {
  const match = text.match(
    /(凌晨|早上|上午|中午|下午|傍晚|晚上|夜里)?\s*(\d{1,2}|[零一二两三四五六七八九十]{1,3})\s*(?:点|时)\s*(半|(\d{1,2}|[零一二两三四五六七八九十]{1,3})\s*分?)?/,
  )
  if (!match)
    return undefined
  const period = match[1] ?? ''
  let hour = parseNumber(match[2] as string)
  if (hour === undefined || hour > 24)
    return undefined
  let minute = 0
  if (match[3] === '半')
    minute = 30
  else if (match[4])
    minute = parseNumber(match[4]) ?? 0
  if (minute > 59)
    return undefined
  if ((period === '下午' || period === '傍晚' || period === '晚上' || period === '夜里') && hour < 12)
    hour += 12
  if (period === '中午' && hour < 11)
    hour += 12
  if (period === '凌晨' && hour === 12)
    hour = 0
  if (hour === 24)
    hour = 0
  return { hour, minute, expression: match[0].trim() }
}

function parseRecurrence(text: string): { recurrence: MemoryRecurrence, expression: string } | undefined {
  const match = text.match(/每\s*(\d+|[一二两三四五六七八九十]+)?\s*(天|日|周|星期|月|年)/)
  if (!match)
    return undefined
  const interval = match[1] ? parseNumber(match[1]) ?? 1 : 1
  const unit = match[2] as string
  const frequency = unit === '天' || unit === '日'
    ? 'daily'
    : unit === '周' || unit === '星期'
      ? 'weekly'
      : unit === '月'
        ? 'monthly'
        : 'yearly'
  return {
    recurrence: { frequency, interval: Math.max(1, interval) },
    expression: match[0].trim(),
  }
}

function finishParsed(input: {
  timestamp: number
  expression: string
  precision: MemoryTemporalPrecision
  reference: number
  timezone: string
  type?: MemoryType | undefined
  text: string
  timeOfDay?: TimeOfDay | undefined
  recurrence?: MemoryRecurrence | undefined
}): ParsedTemporal {
  const { timestamp, expression, precision, reference, timezone, type, text } = input
  const isReminder = type === 'promise' || /提醒|别忘|记得.*(?:叫|告诉)|约定|答应|承诺/.test(text)
  const isEvent = type === 'event' || (!isReminder && timestamp !== reference)
  const result: ParsedTemporal = {
    temporalExpression: expression,
    temporalPrecision: precision,
    timezone,
    ...(input.recurrence ? { recurrence: input.recurrence } : {}),
  }

  if (isReminder) {
    result.dueAt = timestamp
    result.validFrom = reference
    result.temporalStatus = 'scheduled'
    return result
  }

  if (isEvent || type === 'state') {
    result.eventAt = timestamp
    result.validFrom = timestamp
    result.temporalStatus = timestamp > reference ? 'scheduled' : 'done'
    if (precision === 'day' && timestamp > reference) {
      result.validUntil = addCalendar(startOfZonedDay(timestamp, timezone), timezone, { days: 1 })
    }
    if (type === 'state' && timestamp <= reference) {
      // A current state that began in the past is not a completed event.
      result.temporalStatus = 'scheduled'
      delete result.eventAt
    }
    return result
  }

  result.validFrom = timestamp
  return result
}

/**
 * Deterministic Chinese relative-time parser for the expressions people
 * actually use in chat. The extractor model may supply richer dates, but this
 * parser is authoritative for explicit relative wording in the evidence:
 * “下周二” must not drift because a model guessed the wrong weekday.
 */
export function parseChineseTemporal(
  text: string,
  reference: number,
  options: { type?: MemoryType | undefined, timezone?: string | undefined } = {},
): ParsedTemporal | undefined {
  const timezone = options.timezone && isValidTimezone(options.timezone)
    ? options.timezone
    : DEFAULT_MEMORY_TIMEZONE
  const type = options.type
  const timeOfDay = parseTimeOfDay(text)
  const recurrenceInfo = parseRecurrence(text)
  const recurrence = recurrenceInfo?.recurrence
  const defaultHour = type === 'promise' || /提醒/.test(text) ? 9 : 9
  const applyTime = (timestamp: number) => timeOfDay
    ? atTime(timestamp, timezone, timeOfDay.hour, timeOfDay.minute)
    : atTime(timestamp, timezone, defaultHour, 0)
  const withTimeExpression = (expression: string) => (
    timeOfDay && !expression.includes(timeOfDay.expression)
      ? `${expression}${timeOfDay.expression}`
      : expression
  )

  let match: RegExpMatchArray | null

  // Absolute date: 2026年12月20日 / 2026-12-20
  match = text.match(/(\d{4})\s*(?:年|-|\/)\s*(\d{1,2})\s*(?:月|-|\/)\s*(\d{1,2})\s*(?:日|号)?/)
  if (match) {
    const base = zonedTimeToTimestamp({
      year: Number(match[1]),
      month: Number(match[2]),
      day: Number(match[3]),
      hour: 0,
      minute: 0,
      second: 0,
    }, timezone)
    return finishParsed({
      timestamp: applyTime(base),
      expression: withTimeExpression(match[0].trim()),
      precision: timeOfDay ? 'exact' : 'day',
      reference,
      timezone,
      type,
      text,
      timeOfDay,
      recurrence,
    })
  }

  // Month/day without a year: choose the next occurrence for future-facing
  // types, otherwise the most recent occurrence.
  match = text.match(/(?:今年|明年|去年|每年)?\s*(\d{1,2}|[一二三四五六七八九十]{1,3})\s*月\s*(\d{1,2}|[一二三四五六七八九十]{1,3})\s*(?:日|号)/)
  if (match) {
    const month = parseNumber(match[1] as string)
    const day = parseNumber(match[2] as string)
    if (month && day && month <= 12 && day <= 31) {
      const ref = zonedParts(reference, timezone)
      let year = ref.year
      if (match[0].includes('明年'))
        year += 1
      if (match[0].includes('去年'))
        year -= 1
      let base = zonedTimeToTimestamp(
        { year, month, day, hour: 0, minute: 0, second: 0 },
        timezone,
      )
      if (!/今年|明年|去年/.test(match[0])) {
        const futureFacing = type === 'event' || type === 'promise' || /提醒|要|将|打算|计划/.test(text)
        if (futureFacing && applyTime(base) < reference)
          base = addCalendar(base, timezone, { years: 1 })
        if (!futureFacing && applyTime(base) > reference)
          base = addCalendar(base, timezone, { years: -1 })
      }
      return finishParsed({
        timestamp: applyTime(base),
        expression: withTimeExpression(match[0].trim()),
        precision: timeOfDay ? 'exact' : 'day',
        reference,
        timezone,
        type,
        text,
        timeOfDay,
        recurrence: match[0].includes('每年')
          ? recurrence ?? { frequency: 'yearly', interval: 1 }
          : recurrence,
      })
    }
  }

  // Recurring weekday: 每周五晚上八点提醒我.
  match = text.match(/每\s*(?:周|星期)\s*([一二三四五六日天])/)
  if (match) {
    const targetWeekday = WEEKDAYS[match[1] as string] as number
    const ref = zonedParts(reference, timezone)
    let delta = (targetWeekday - ref.weekday + 7) % 7
    let base = addCalendar(startOfZonedDay(reference, timezone), timezone, { days: delta })
    if (applyTime(base) <= reference) {
      delta += 7
      base = addCalendar(base, timezone, { days: 7 })
    }
    return finishParsed({
      timestamp: applyTime(base),
      expression: withTimeExpression(match[0].trim()),
      precision: timeOfDay ? 'exact' : 'day',
      reference,
      timezone,
      type: type ?? 'promise',
      text,
      timeOfDay,
      recurrence: recurrence ?? { frequency: 'weekly', interval: 1 },
    })
  }

  // Recurring month day: 每月1号交房租.
  match = text.match(/每\s*月\s*(\d{1,2}|[一二三四五六七八九十]{1,3})\s*(?:日|号)/)
  if (match) {
    const day = parseNumber(match[1] as string)
    if (day && day <= 31) {
      const ref = zonedParts(reference, timezone)
      let base = zonedTimeToTimestamp(
        { year: ref.year, month: ref.month, day, hour: 0, minute: 0, second: 0 },
        timezone,
      )
      if (applyTime(base) <= reference)
        base = addCalendar(base, timezone, { months: 1 })
      return finishParsed({
        timestamp: applyTime(base),
        expression: withTimeExpression(match[0].trim()),
        precision: timeOfDay ? 'exact' : 'day',
        reference,
        timezone,
        type: type ?? 'promise',
        text,
        timeOfDay,
        recurrence: recurrence ?? { frequency: 'monthly', interval: 1 },
      })
    }
  }

  // Weekday expressions. Chinese weeks start on Monday for “下周二”.
  match = text.match(/(下下周|下周|下星期|本周|这周|本星期|这星期|上周|上星期)\s*([一二三四五六日天])/)
  if (match) {
    const targetWeekday = WEEKDAYS[match[2] as string] as number
    const ref = zonedParts(reference, timezone)
    const mondayOffset = (ref.weekday + 6) % 7
    const thisMonday = addCalendar(startOfZonedDay(reference, timezone), timezone, { days: -mondayOffset })
    const weekDelta = match[1]?.startsWith('下下')
      ? 14
      : match[1]?.startsWith('下')
        ? 7
        : match[1]?.startsWith('上')
          ? -7
          : 0
    const dayOffset = (targetWeekday + 6) % 7
    const base = addCalendar(thisMonday, timezone, { days: weekDelta + dayOffset })
    return finishParsed({
      timestamp: applyTime(base),
      expression: withTimeExpression(match[0].trim()),
      precision: timeOfDay ? 'exact' : 'day',
      reference,
      timezone,
      type,
      text,
      timeOfDay,
      recurrence,
    })
  }

  // Relative days.
  match = text.match(/(大后天|后天|明天|今天|今晚|昨晚|昨天|前天)/)
  if (match) {
    const delta = match[1] === '大后天'
      ? 3
      : match[1] === '后天'
        ? 2
        : match[1] === '明天'
          ? 1
          : match[1] === '昨天' || match[1] === '昨晚'
            ? -1
            : match[1] === '前天'
              ? -2
              : 0
    const base = addCalendar(startOfZonedDay(reference, timezone), timezone, { days: delta })
    const timestamp = match[1] === '今晚' && !timeOfDay
      ? atTime(base, timezone, 20, 0)
      : match[1] === '昨晚' && !timeOfDay
        ? atTime(base, timezone, 20, 0)
        : applyTime(base)
    return finishParsed({
      timestamp,
      expression: withTimeExpression(match[0].trim()),
      precision: timeOfDay || match[1]?.includes('晚') ? 'exact' : 'day',
      reference,
      timezone,
      type,
      text,
      timeOfDay,
      recurrence,
    })
  }

  // N days/weeks/months later or earlier.
  match = text.match(/(\d+|[一二两三四五六七八九十]+)\s*(天|周|星期|个月|月|年)\s*(后|以后|前|以前)/)
  if (match) {
    const amount = parseNumber(match[1] as string)
    if (amount !== undefined) {
      const sign = match[3] === '后' || match[3] === '以后' ? 1 : -1
      const unit = match[2] as string
      const base = unit === '天'
        ? addCalendar(startOfZonedDay(reference, timezone), timezone, { days: amount * sign })
        : unit === '周' || unit === '星期'
          ? addCalendar(startOfZonedDay(reference, timezone), timezone, { days: amount * 7 * sign })
          : unit === '年'
            ? addCalendar(startOfZonedDay(reference, timezone), timezone, { years: amount * sign })
            : addCalendar(startOfZonedDay(reference, timezone), timezone, { months: amount * sign })
      return finishParsed({
        timestamp: applyTime(base),
        expression: withTimeExpression(match[0].trim()),
        precision: timeOfDay ? 'exact' : 'day',
        reference,
        timezone,
        type,
        text,
        timeOfDay,
        recurrence,
      })
    }
  }

  // Month-level expressions.
  match = text.match(/(下下个月|下个月|这个月|本月|上个月)/)
  if (match) {
    const delta = match[1] === '下下个月' ? 2 : match[1] === '下个月' ? 1 : match[1] === '上个月' ? -1 : 0
    const ref = zonedParts(reference, timezone)
    const base = zonedTimeToTimestamp(
      { year: ref.year, month: ref.month, day: 1, hour: 0, minute: 0, second: 0 },
      timezone,
    )
    const shifted = addCalendar(base, timezone, { months: delta })
    return finishParsed({
      timestamp: applyTime(shifted),
      expression: match[0].trim(),
      precision: 'month',
      reference,
      timezone,
      type,
      text,
      timeOfDay,
      recurrence,
    })
  }

  // Year-level expressions: “去年搬家” began sometime last year. Precision
  // records that Jan 1 is an anchor, not a claim about the exact day.
  match = text.match(/(前年|去年|今年|明年)/)
  if (match) {
    const delta = match[1] === '前年' ? -2 : match[1] === '去年' ? -1 : match[1] === '明年' ? 1 : 0
    const ref = zonedParts(reference, timezone)
    const base = zonedTimeToTimestamp(
      { year: ref.year + delta, month: 1, day: 1, hour: 0, minute: 0, second: 0 },
      timezone,
    )
    const parsed = finishParsed({
      timestamp: base,
      expression: match[0].trim(),
      precision: 'year',
      reference,
      timezone,
      type,
      text,
      recurrence,
    })
    if (delta < 0 && type !== 'event') {
      delete parsed.eventAt
      parsed.validFrom = base
      delete parsed.temporalStatus
    }
    return parsed
  }

  // A bare time today/tomorrow: “晚上八点提醒我” after 20:00 means tomorrow
  // for a reminder, but a past-tense event stays today.
  if (timeOfDay) {
    let timestamp = atTime(reference, timezone, timeOfDay.hour, timeOfDay.minute)
    const futureFacing = type === 'promise' || /提醒|要|将|打算|计划/.test(text)
    if (futureFacing && timestamp <= reference)
      timestamp = addCalendar(timestamp, timezone, { days: 1 })
    return finishParsed({
      timestamp,
      expression: timeOfDay.expression,
      precision: 'exact',
      reference,
      timezone,
      type,
      text,
      timeOfDay,
      recurrence,
    })
  }

  if (recurrenceInfo) {
    const timestamp = applyTime(startOfZonedDay(reference, timezone))
    return finishParsed({
      timestamp: timestamp > reference ? timestamp : addRecurrence(timestamp, recurrenceInfo.recurrence, timezone),
      expression: recurrenceInfo.expression,
      precision: 'day',
      reference,
      timezone,
      type: type ?? 'promise',
      text,
      recurrence,
    })
  }

  return undefined
}

export function formatTemporalForPrompt(
  entry: {
    type: MemoryType
    eventAt?: number | undefined
    dueAt?: number | undefined
    validFrom?: number | undefined
    validUntil?: number | undefined
    temporalStatus?: MemoryTemporalStatus | undefined
    temporalExpression?: string | undefined
    recurrence?: MemoryRecurrence | undefined
    timezone?: string | undefined
  },
  now = Date.now(),
): string {
  const timezone = entry.timezone && isValidTimezone(entry.timezone)
    ? entry.timezone
    : DEFAULT_MEMORY_TIMEZONE
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: timezone,
  })
  const parts: string[] = []
  if (entry.eventAt)
    parts.push(`事件@${formatter.format(new Date(entry.eventAt))}`)
  if (entry.dueAt) {
    const overdue = entry.temporalStatus === 'scheduled' && entry.dueAt < now
    parts.push(`${overdue ? '已逾期' : '到期'}@${formatter.format(new Date(entry.dueAt))}`)
  }
  if (!entry.eventAt && !entry.dueAt && entry.validFrom
    && (entry.type === 'event' || entry.type === 'state' || entry.type === 'promise')) {
    parts.push(`@${formatter.format(new Date(entry.validFrom))}`)
  }
  if (entry.temporalStatus && entry.temporalStatus !== 'scheduled')
    parts.push(entry.temporalStatus)
  if (entry.recurrence) {
    const unit = { daily: '天', weekly: '周', monthly: '月', yearly: '年' }[entry.recurrence.frequency]
    parts.push(entry.recurrence.interval > 1 ? `每${entry.recurrence.interval}${unit}` : `每${unit}`)
  }
  return parts.length ? ` ${parts.join(' ')}` : ''
}
