import { describe, expect, it } from 'vitest'

import { CHARACTERS, MAI_CHARACTER, findCharacter, greetingForHour } from '../character'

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

describe('character registry', () => {
  it('finds a card by id and falls back to the default one', () => {
    expect(findCharacter('mai').name).toBe('樱岛麻衣')
    expect(findCharacter('nobody').id).toBe(MAI_CHARACTER.id)
    expect(findCharacter(undefined).id).toBe(MAI_CHARACTER.id)
  })

  it('ships only the built-in card in a public checkout', () => {
    // Local cards are appended by the server, not by this list; a published
    // checkout has no way to know about them.
    expect(CHARACTERS.map(character => character.id)).toEqual(['mai'])
  })
})
