import { describe, expect, it } from 'vitest'

import { estimateMessageTokens, estimateMessagesTokens, estimateTokens } from '../tokens'

describe('estimateTokens', () => {
  it('counts Chinese characters near one token each', () => {
    expect(estimateTokens('今天有点累。')).toBeGreaterThanOrEqual(6)
    expect(estimateTokens('今天有点累。')).toBeLessThanOrEqual(10)
  })

  it('counts English text more densely', () => {
    expect(estimateTokens('hello world')).toBeGreaterThan(0)
    expect(estimateTokens('hello world')).toBeLessThanOrEqual(8)
  })

  it('adds message overhead', () => {
    expect(estimateMessageTokens({ content: '你好' })).toBeGreaterThanOrEqual(6)
    expect(estimateMessagesTokens([{ content: '你好' }, { content: 'hello' }])).toBeGreaterThan(8)
  })
})
