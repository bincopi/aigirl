import { describe, expect, it } from 'vitest'

import { MAI_CHARACTER } from '@aigirl/shared'

import { buildSystemPrompt, formatTimeGap, formatTimeOfDay } from './prompt'

describe('buildSystemPrompt', () => {
  it('adds time, user name, and memory index', () => {
    const prompt = buildSystemPrompt({
      character: MAI_CHARACTER,
      memories: [{
        id: 'mem-1',
        type: 'preference',
        level: 2,
        description: '对方喜欢喝无糖乌龙茶',
        body: '对方说便利店的无糖乌龙茶最顺口。',
        tags: [],
        status: 'active',
        confidence: 0.9,
        importance: 0.7,
        stability: 180,
        sensitivity: 'normal',
        needsConfirmation: false,
        sourceMessageIds: [],
        accessCount: 0,
        createdAt: 1,
        updatedAt: 1,
        version: 1,
      }],
      userName: '阿朝',
      now: new Date('2026-11-24T20:30:00+08:00'),
    })

    expect(prompt).toContain('阿朝')
    expect(prompt).toContain('mem-1')
    expect(prompt).toContain('无糖乌龙茶')
    expect(prompt).toContain('2026')
  })

  it('describes the elapsed gap and future-event rule', () => {
    const now = new Date('2026-11-25T15:30:00+08:00')
    const lastInteraction = new Date('2026-11-24T10:00:00+08:00').getTime()
    const prompt = buildSystemPrompt({
      character: MAI_CHARACTER,
      memories: [],
      now,
      lastInteractionAt: lastInteraction,
      elapsedMs: now.getTime() - lastInteraction,
    })

    expect(prompt).toContain('下午')
    expect(prompt).toContain('上次聊天')
    expect(prompt).toContain('约 1 天 5 小时')
    expect(prompt).toContain('只有当前时间已经晚于')
    expect(prompt).toContain('每条历史消息开头的 [时间]')
  })

  it('formats day parts and human-readable gaps', () => {
    expect(formatTimeOfDay(new Date('2026-11-25T03:00:00+08:00'))).toBe('深夜')
    expect(formatTimeOfDay(new Date('2026-11-25T10:00:00+08:00'))).toBe('上午')
    expect(formatTimeOfDay(new Date('2026-11-25T15:00:00+08:00'))).toBe('下午')
    expect(formatTimeGap(2 * 60 * 60 * 1000)).toBe('约 2 小时')
    expect(formatTimeGap(25 * 60 * 60 * 1000)).toBe('约 1 天 1 小时')
  })

  it('shows the source date for time-sensitive memories', () => {
    const prompt = buildSystemPrompt({
      character: MAI_CHARACTER,
      memories: [{
        id: 'event-1',
        type: 'event',
        level: 1,
        description: '下午三点去面试',
        body: '用户说今天下午三点要去面试。',
        tags: [],
        status: 'active',
        confidence: 0.9,
        importance: 0.7,
        stability: 30,
        sensitivity: 'normal',
        needsConfirmation: false,
        sourceMessageIds: [],
        accessCount: 0,
        createdAt: 1,
        updatedAt: 1,
        validFrom: new Date('2026-11-25T10:00:00+08:00').getTime(),
        version: 1,
      }],
    })

    expect(prompt).toContain('[event L1 @11/25]')
  })

  it('injects relationship tone without exposing the system', () => {
    const prompt = buildSystemPrompt({
      character: MAI_CHARACTER,
      memories: [],
      relationship: {
        affinity: 70,
        stage: 'lover',
        stageLabel: '恋人',
        lastDelta: 1,
        lastReason: '自然关心',
        updatedAt: 1,
      },
    })

    expect(prompt).toContain('当前程度：恋人')
    expect(prompt).toContain('偶尔撒娇')
    expect(prompt).toContain('不要在回复里主动报任何数字')
    // The numeric score must never reach the model as a number to recite.
    expect(prompt).not.toContain('70/100')
  })

  it('prioritizes emotional attunement before advice', () => {
    const prompt = buildSystemPrompt({
      character: MAI_CHARACTER,
      memories: [],
      relationship: {
        affinity: 70,
        stage: 'lover',
        stageLabel: '恋人',
        lastDelta: 1,
        lastReason: '自然关心',
        updatedAt: 1,
      },
    })

    expect(prompt).toContain('先接住感受')
    expect(prompt).toContain('不要用生活指导代替安慰')
    expect(prompt).toContain('没接住')
    expect(prompt).toContain('可以主动说想他')
  })

  it('grounds past facts before asking a question', () => {
    const prompt = buildSystemPrompt({
      character: MAI_CHARACTER,
      memories: [],
    })

    expect(prompt).toContain('已经有答案就用陈述句')
    expect(prompt).toContain('一个人回到屋里')
    expect(prompt).toContain('是我问多余了')
  })

  it('keeps the character in-world and bans assistant closings', () => {
    const prompt = buildSystemPrompt({
      character: MAI_CHARACTER,
      memories: [],
    })

    expect(prompt).toContain('有事再叫我')
    expect(prompt).toContain('不要主动打破角色')
    expect(prompt).toContain('生活化告别')
  })

  it('injects the life slice with grounding rules', () => {
    const prompt = buildSystemPrompt({
      character: MAI_CHARACTER,
      memories: [],
      lifeContext: '当前生活（背景，不要逐条播报）：\n- 现在 14:12，正在新剧拍摄。',
    })

    expect(prompt).toContain('生活状态规则')
    expect(prompt).toContain('不要提前说还没发生的事')
    expect(prompt).toContain('正在新剧拍摄')
  })

  it('adds shareable events as an optional background, not a to-do list', () => {
    const prompt = buildSystemPrompt({
      character: MAI_CHARACTER,
      memories: [],
      lifeContext: '当前生活（背景，不要逐条播报）：\n- 现在 14:12，正在新剧拍摄。',
      shareContext: [
        '这些是你自己这几天的经历（背景，不要一次全说完）：',
        '- 昨天剧本围读，现场气氛不错，收工后还多聊了几句。',
        '- 最多挑一件和当前话题自然相关的说，也可以完全不说；不要按顺序播报，不要为了用上它们而硬转话题。',
      ].join('\n'),
    })

    expect(prompt).toContain('这些是你自己这几天的经历')
    expect(prompt).toContain('昨天剧本围读')
    expect(prompt).toContain('也可以完全不说')
    // It must not read like an instruction to report back.
    expect(prompt).not.toContain('主动告诉用户')
  })
})

describe('relationship history in the prompt', () => {
  it('renders recent shifts as atmosphere, not scores', () => {
    const now = new Date('2026-11-27T21:00:00+08:00').getTime()
    const prompt = buildSystemPrompt({
      character: MAI_CHARACTER,
      memories: [],
      relationship: {
        affinity: 57,
        stage: 'close',
        stageLabel: '亲近',
        lastDelta: 2,
        lastReason: '用户分享了重要情绪',
        updatedAt: now,
      },
      relationshipHistory: [
        '最近你们之间的变化（只是氛围，不要复述，也不要提分数）：',
        '- 昨天，因为用户分享了重要情绪，关系缓和了一点。',
        '- 这些已经在日常里消化了，不要主动提起，只在自然的时候让语气承接。',
      ].join('\n'),
      now: new Date(now),
    })

    expect(prompt).toContain('最近你们之间的变化')
    expect(prompt).toContain('因为用户分享了重要情绪')
    // No raw numbers anywhere in the relationship block.
    expect(prompt).not.toContain('57/100')
  })
})
