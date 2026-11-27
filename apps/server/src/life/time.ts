const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

export const LIFE_TIMEZONE = 'Asia/Shanghai'

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function startOfDay(timestamp: number): number {
  return Math.floor((timestamp + SHANGHAI_OFFSET_MS) / DAY_MS) * DAY_MS - SHANGHAI_OFFSET_MS
}

export function endOfDay(timestamp: number): number {
  return startOfDay(timestamp) + DAY_MS
}

export function dateKey(timestamp: number): string {
  return new Date(timestamp + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10)
}

export function dateKeyToTimestamp(date: string): number {
  return Date.parse(`${date}T00:00:00+08:00`)
}

export function addDays(date: string, days: number): string {
  return dateKey(dateKeyToTimestamp(date) + days * DAY_MS)
}

export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

export function atTime(date: string, hour: number, minute = 0): number {
  return Date.parse(`${date}T${pad(hour)}:${pad(minute)}:00+08:00`)
}

export function formatClock(timestamp: number): string {
  return new Date(timestamp + SHANGHAI_OFFSET_MS).toISOString().slice(11, 16)
}

export function formatDateTime(timestamp: number): string {
  return new Date(timestamp + SHANGHAI_OFFSET_MS).toISOString().slice(5, 16).replace('T', ' ')
}

/** How a person would refer to a past date: 昨天 / 前天 / 3 天前 / 11/24. */
export function relativeDayLabel(date: string, today: string): string {
  const diff = Math.round((dateKeyToTimestamp(today) - dateKeyToTimestamp(date)) / DAY_MS)
  if (diff <= 0)
    return '今天'
  if (diff === 1)
    return '昨天'
  if (diff === 2)
    return '前天'
  if (diff <= 7)
    return `${diff} 天前`
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
}

export function weekStart(date: string): string {
  const day = weekday(date)
  const offset = day === 0 ? -6 : 1 - day
  return addDays(date, offset)
}
