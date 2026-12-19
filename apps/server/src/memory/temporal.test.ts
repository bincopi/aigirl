import { describe, expect, it } from 'vitest'

import { parseChineseTemporal, zonedParts } from './temporal'

// Sunday 2026-12-13 21:54 in Asia/Shanghai.
const reference = Date.parse('2026-12-13T21:54:00+08:00')

function shanghai(timestamp: number | undefined) {
  expect(timestamp).toBeTypeOf('number')
  const parts = zonedParts(timestamp as number, 'Asia/Shanghai')
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${String(parts.minute).padStart(2, '0')}`
}

describe('parseChineseTemporal', () => {
  it('resolves 下周二面试 to next Tuesday at 09:00', () => {
    const parsed = parseChineseTemporal('我下周二面试', reference, { type: 'event' })
    expect(shanghai(parsed?.eventAt)).toBe('2026-12-15 9:00')
    expect(parsed).toMatchObject({
      temporalStatus: 'scheduled',
      temporalExpression: '下周二',
      temporalPrecision: 'day',
      timezone: 'Asia/Shanghai',
    })
  })

  it('keeps 去年搬家 in last year instead of message time', () => {
    const parsed = parseChineseTemporal('我去年搬家了', reference, { type: 'profile' })
    expect(shanghai(parsed?.validFrom)).toBe('2025-1-1 0:00')
    expect(parsed?.eventAt).toBeUndefined()
    expect(parsed).toMatchObject({
      temporalExpression: '去年',
      temporalPrecision: 'year',
    })
  })

  it('resolves 明天提醒我 to a due promise', () => {
    const parsed = parseChineseTemporal('明天提醒我交房租', reference, { type: 'promise' })
    expect(shanghai(parsed?.dueAt)).toBe('2026-12-14 9:00')
    expect(parsed).toMatchObject({
      temporalStatus: 'scheduled',
      temporalExpression: '明天',
      temporalPrecision: 'day',
    })
  })

  it('parses explicit evening times and weekly recurrence', () => {
    const parsed = parseChineseTemporal('每周五晚上八点提醒我复盘', reference, { type: 'promise' })
    expect(shanghai(parsed?.dueAt)).toBe('2026-12-18 20:00')
    expect(parsed?.recurrence).toEqual({ frequency: 'weekly', interval: 1 })
    expect(parsed?.temporalPrecision).toBe('exact')
  })

  it('parses monthly recurrence', () => {
    const parsed = parseChineseTemporal('每月1号提醒我交房租', reference, { type: 'promise' })
    expect(shanghai(parsed?.dueAt)).toBe('2027-1-1 9:00')
    expect(parsed?.recurrence).toEqual({ frequency: 'monthly', interval: 1 })
  })
})
