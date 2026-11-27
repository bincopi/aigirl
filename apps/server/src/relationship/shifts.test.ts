import { describe, expect, it } from 'vitest'

import { formatRelationshipShifts } from './shifts'

const now = new Date('2026-11-27T21:00:00+08:00').getTime()
const hour = 3_600_000
const day = 24 * hour

describe('formatRelationshipShifts', () => {
  it('returns an empty string when there is nothing to say', () => {
    expect(formatRelationshipShifts({ shifts: [], now })).toBe('')
  })

  it('words shifts as time and feeling, never as numbers', () => {
    const text = formatRelationshipShifts({
      shifts: [
        { id: 'a', delta: 2, reason: '用户分享了重要情绪', affinityAfter: 57, occurredAt: now - day },
        { id: 'b', delta: -1, reason: '语气有些敷衍', affinityAfter: 56, occurredAt: now - 3 * hour },
      ],
      now,
    })

    expect(text).toContain('昨天')
    expect(text).toContain('今天早些时候')
    expect(text).toContain('关系缓和了一点')
    expect(text).toContain('有一点小小的不愉快')
    // No score or delta ever appears.
    expect(text).not.toMatch(/\d+\/100/)
    expect(text).not.toMatch(/[+-]\d/)
  })

  it('keeps a recent breach alive instead of smoothing it over', () => {
    const text = formatRelationshipShifts({
      shifts: [
        { id: 'a', delta: -2, reason: '越过了边界', affinityAfter: 53, occurredAt: now - 2 * hour },
      ],
      now,
    })

    expect(text).toContain('还没完全过去')
    expect(text).toContain('别装作什么都没发生')
  })

  it('lets settled friction fade out of the note', () => {
    const text = formatRelationshipShifts({
      shifts: [
        { id: 'a', delta: -1, reason: '有点小摩擦', affinityAfter: 54, occurredAt: now - 5 * day },
      ],
      now,
    })

    expect(text).toContain('已经在日常里消化了')
  })

  it('treats stronger moments as closer, without grading them', () => {
    const text = formatRelationshipShifts({
      shifts: [
        { id: 'a', delta: 3, reason: '明确地信任了彼此', affinityAfter: 60, occurredAt: now - day },
      ],
      now,
    })
    expect(text).toContain('有一刻靠得更近')
  })

  it('reads oldest first and collapses the same moment said twice', () => {
    const text = formatRelationshipShifts({
      shifts: [
        { id: 'c', delta: 1, reason: '顺手关心了一句', affinityAfter: 58, occurredAt: now - hour },
        { id: 'b', delta: 1, reason: '顺手关心了一句', affinityAfter: 57, occurredAt: now - 6 * hour },
        { id: 'a', delta: 2, reason: '用户分享了重要情绪', affinityAfter: 57, occurredAt: now - 3 * day },
      ],
      now,
    })

    const lines = text.split('\n').filter(line => line.startsWith('- ') && line.includes('因为'))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('用户分享了重要情绪')
    expect(lines[1]).toContain('顺手关心了一句')
  })
})
