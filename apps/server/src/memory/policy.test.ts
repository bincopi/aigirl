import { describe, expect, it } from 'vitest'

import { factSimilarity, isNearDuplicateFact, isSensitiveFact } from './policy'

describe('factSimilarity', () => {
  it('scores a rephrasing higher than an unrelated fact', () => {
    const rephrased = factSimilarity('用户今天下午去法院提交资料', '用户去法院提交资料')
    const unrelated = factSimilarity('用户今天下午去法院提交资料', '用户下周一有考试')
    expect(rephrased).toBeGreaterThan(unrelated)
    expect(rephrased).toBeGreaterThan(0.5)
  })

  it('treats identical text as a perfect match', () => {
    expect(factSimilarity('喜欢无糖乌龙茶', '喜欢无糖乌龙茶')).toBe(1)
  })
})

describe('isNearDuplicateFact', () => {
  it('catches a near-duplicate description', () => {
    expect(isNearDuplicateFact('用户去法院提交资料', ['用户今天下午去法院提交资料。'])).toBe(true)
  })

  it('does not merge unrelated facts', () => {
    expect(isNearDuplicateFact('喜欢无糖乌龙茶', ['下周一考试', '喜欢郁金香'])).toBe(false)
  })

  it('ignores empty candidates in the list', () => {
    expect(isNearDuplicateFact('下周一考试', ['', '  '])).toBe(false)
  })
})

describe('isSensitiveFact', () => {
  it('still filters hard secrets', () => {
    expect(isSensitiveFact('我的 API Key 是 abc')).toBe(true)
    expect(isSensitiveFact('今天天气不错')).toBe(false)
  })
})
