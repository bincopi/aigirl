import { describe, expect, it } from 'vitest'

import {
  assessMemoryWrite,
  createMemorySuppression,
  factSimilarity,
  isNearDuplicateFact,
  isSensitiveFact,
  matchesMemorySuppression,
  sha256Hex,
} from './policy'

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


describe('hard-sensitive detection', () => {
  it('catches unlabeled credentials and identifiers', () => {
    expect(isSensitiveFact('sk-1234567890abcdefghij')).toBe(true)
    expect(isSensitiveFact('13800138000')).toBe(true)
    expect(isSensitiveFact('110101199001011234')).toBe(true)
    expect(isSensitiveFact('上海市浦东新区世纪大道100号')).toBe(true)
    expect(isSensitiveFact('住在上海，喜欢乌龙茶')).toBe(false)
  })

  it('does not let automated paths save hard-sensitive facts', () => {
    const assessment = assessMemoryWrite({
      description: '联系方式',
      body: '13800138000',
      type: 'profile',
      confidence: 0.99,
      needsConfirmation: false,
      requestedStatus: 'active',
      source: 'tool',
    })
    expect(assessment.blocked).toBe(true)
  })

  it('keeps manual hard-sensitive entries as candidates', () => {
    const assessment = assessMemoryWrite({
      description: '联系方式',
      body: '13800138000',
      type: 'profile',
      confidence: 0.99,
      requestedStatus: 'active',
      source: 'manual',
    })
    expect(assessment).toMatchObject({ blocked: false, status: 'candidate', sensitivity: 'sensitive' })
  })

  it('does not trust a tool reporting that confirmation is unnecessary', () => {
    const assessment = assessMemoryWrite({
      description: '用户是建筑工程师',
      body: '用户说自己是建筑工程师。',
      type: 'identity',
      confidence: 0.99,
      needsConfirmation: false,
      requestedStatus: 'active',
      source: 'tool',
    })
    expect(assessment.status).toBe('candidate')
  })
})

describe('memory suppression fingerprints', () => {
  it('hashes with SHA-256 and matches rephrasings without plaintext', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    const suppression = createMemorySuppression('用户去法院提交资料', '用户今天去法院提交资料。')
    expect(JSON.stringify(suppression)).not.toContain('法院')
    expect(matchesMemorySuppression('用户去法院提交资料', '用户去法院提交资料。', [suppression])).toBe(true)
    expect(matchesMemorySuppression('喜欢乌龙茶', '用户喜欢无糖乌龙茶。', [suppression])).toBe(false)
  })
})
