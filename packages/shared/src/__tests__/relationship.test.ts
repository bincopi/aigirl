import { describe, expect, it } from 'vitest'

import { relationshipStageForAffinity, relationshipStageLabel } from '../relationship'
import { normalizeAssistantText, normalizeChatText, stripChatTimePrefixes } from '../text'

describe('relationship stages', () => {
  it('maps affinity to stages', () => {
    expect(relationshipStageForAffinity(10)).toBe('distant')
    expect(relationshipStageForAffinity(35)).toBe('familiar')
    expect(relationshipStageForAffinity(55)).toBe('close')
    expect(relationshipStageForAffinity(70)).toBe('lover')
    expect(relationshipStageForAffinity(90)).toBe('devoted')
    expect(relationshipStageLabel('close')).toBe('亲近')
  })
})

describe('normalizeChatText', () => {
  it('removes blank lines and trims edges', () => {
    expect(normalizeChatText('\n今天有点累。\n\n那就早点睡。\n')).toBe('今天有点累。\n那就早点睡。')
  })

  it('keeps a single line break', () => {
    expect(normalizeChatText('第一句。\n第二句。')).toBe('第一句。\n第二句。')
  })
})

describe('chat time prefixes', () => {
  it('removes repeated timestamps at the start of a reply', () => {
    expect(stripChatTimePrefixes(
      '[11/26周四10:02] [11/26周四10:02] [11/26周四10:02]难得你这么听话。',
    )).toBe('难得你这么听话。')
  })

  it('removes timestamps at the start of later lines too', () => {
    expect(normalizeAssistantText(
      '[11/26周四10:02]第一句。\n[11/26周四10:03]第二句。',
    )).toBe('第一句。\n第二句。')
  })
})
