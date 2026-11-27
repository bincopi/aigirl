import { describe, expect, it } from 'vitest'

import type { ConversationContext } from '../types'

import { MAX_COVERED_MESSAGE_IDS, pruneContext, pruneCoveredMessageIds } from '../context'

function context(coveredMessageIds: string[]): ConversationContext {
  return {
    summary: '较早的对话已经整理。',
    coveredMessageIds,
    version: 3,
    estimatedTokens: 100,
    updatedAt: 1,
  }
}

describe('pruneCoveredMessageIds', () => {
  it('keeps only ids present in the current message window', () => {
    const messages = [
      { id: 'm3', role: 'user' as const, content: 'c' },
      { id: 'm4', role: 'assistant' as const, content: 'd' },
    ]
    expect(pruneCoveredMessageIds(['m1', 'm2', 'm3'], messages)).toEqual(['m3'])
  })

  it('deduplicates and preserves order', () => {
    const messages = [
      { id: 'm1', role: 'user' as const, content: 'a' },
      { id: 'm2', role: 'assistant' as const, content: 'b' },
    ]
    expect(pruneCoveredMessageIds(['m2', 'm1', 'm2'], messages)).toEqual(['m2', 'm1'])
  })

  it('falls back to positional keys when a message has no id', () => {
    const messages = [{ role: 'user' as const, content: 'a', createdAt: 5 }]
    expect(pruneCoveredMessageIds(['0:user:5'], messages)).toEqual(['0:user:5'])
  })

  it('caps the result so an oversized legacy list is bounded', () => {
    const messages = Array.from({ length: MAX_COVERED_MESSAGE_IDS + 50 }, (_, index) => ({
      id: `m${index}`,
      role: 'user' as const,
      content: 'x',
    }))
    const ids = messages.map(message => message.id)
    const pruned = pruneCoveredMessageIds(ids, messages)
    expect(pruned).toHaveLength(MAX_COVERED_MESSAGE_IDS)
    expect(pruned.at(-1)).toBe(`m${MAX_COVERED_MESSAGE_IDS + 49}`)
  })
})

describe('pruneContext', () => {
  it('returns the same object when nothing needs pruning', () => {
    const messages = [{ id: 'm1', role: 'user' as const, content: 'a' }]
    const original = context(['m1'])
    expect(pruneContext(original, messages)).toBe(original)
  })

  it('returns a new context when covered ids shrink', () => {
    const messages = [{ id: 'm1', role: 'user' as const, content: 'a' }]
    const original = context(['m1', 'm2'])
    const pruned = pruneContext(original, messages)
    expect(pruned).not.toBe(original)
    expect(pruned?.coveredMessageIds).toEqual(['m1'])
    expect(pruned?.summary).toBe(original.summary)
  })

  it('passes through a missing context as undefined', () => {
    expect(pruneContext(null, [])).toBeUndefined()
    expect(pruneContext(undefined, [])).toBeUndefined()
  })
})
