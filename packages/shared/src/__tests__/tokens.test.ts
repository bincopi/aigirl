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

describe('estimateRequestTokens', () => {
  it('counts system prompt, messages, timestamps and request overhead', async () => {
    const { estimateRequestTokens, estimateTokens, REQUEST_OVERHEAD_TOKENS } = await import('../tokens')
    const base = estimateRequestTokens({
      systemPrompt: '你是麻衣。',
      messages: [],
    })
    expect(base).toBe(estimateTokens('你是麻衣。') + REQUEST_OVERHEAD_TOKENS)

    const withMessages = estimateRequestTokens({
      systemPrompt: '你是麻衣。',
      messages: [
        { content: '在吗' },
        { content: '嗯', createdAt: 1 },
      ],
    })
    expect(withMessages).toBeGreaterThan(base)
  })
})
