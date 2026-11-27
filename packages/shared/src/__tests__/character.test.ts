import { describe, expect, it } from 'vitest'

import { MAI_CHARACTER, greetingForHour } from '../character'

describe('greetingForHour', () => {
  it('returns a daytime line instead of the late-night default', () => {
    const noon = new Date('2026-11-27T12:00:00+08:00')
    const line = greetingForHour(MAI_CHARACTER, noon)
    expect(line).not.toBe(MAI_CHARACTER.greeting)
    expect(line).toContain('中午')
  })

  it('falls back to the card greeting at night', () => {
    const night = new Date('2026-11-27T01:00:00+08:00')
    expect(greetingForHour(MAI_CHARACTER, night)).toBe(MAI_CHARACTER.greeting)
  })
})

describe('character card', () => {
  it('does not hardcode a relationship stage that contradicts the store', () => {
    expect(MAI_CHARACTER.systemPrompt).not.toContain('已经是恋人')
    expect(MAI_CHARACTER.systemPrompt).toContain('以对话中给出的关系状态为准')
  })
})
