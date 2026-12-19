import { describe, expect, it } from 'vitest'

import { MAI_CHARACTER } from '@aigirl/shared'

import { buildSystemPrompt, formatGapToNext, formatTimeGap, formatTimeOfDay } from './prompt'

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
    expect(prompt).toContain('- m1 ')
    expect(prompt).not.toContain('mem-1')
    expect(prompt).toContain('m1 正文')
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

    expect(prompt).toContain('[event L1 @11/25 10:00]')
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

  it('bans explaining itself and closing on a declaration', () => {
    const prompt = buildSystemPrompt({ character: MAI_CHARACTER, memories: [] })

    expect(prompt).toContain('不要像在解释自己')
    expect(prompt).toContain('不要引用对方刚说的话')
    expect(prompt).toContain('格言式的宣言')
    expect(prompt).toContain('不用破折号')
  })

  it('keeps the internal check invisible', () => {
    const prompt = buildSystemPrompt({ character: MAI_CHARACTER, memories: [] })

    expect(prompt).toContain('不要写出来')
    expect(prompt).toContain('不是列清单')
  })

  it('caps the reply length and bans narrating or grading the question', () => {
    const prompt = buildSystemPrompt({ character: MAI_CHARACTER, memories: [] })

    expect(prompt).toContain('日常一轮只发一句')
    expect(prompt).toContain('多半是在讲道理')
    expect(prompt).toContain('不写动作旁白')
    expect(prompt).toContain('不评论他这句话本身')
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

describe('time and place grounding', () => {
  it('bans the phone-call frame and invented travel details', () => {
    const prompt = buildSystemPrompt({ character: MAI_CHARACTER, memories: [] })

    expect(prompt).toContain('打字')
    expect(prompt).toContain('不要说自己正在“挂电话”')
    // The travel ban has to name the details the model actually invented.
    expect(prompt).toContain('上高架')
    expect(prompt).toContain('不要报一个具体车程')
    // The weekday is already in the current-time line; guessing it is banned.
    expect(prompt).toContain('不要猜')
  })

  it('words the gap so a six-minute wait cannot become a car ride', () => {
    const now = new Date('2026-11-27T17:11:00+08:00')

    const far = formatGapToNext(now, new Date('2026-11-27T20:00:00+08:00').getTime())
    expect(far).toContain('169 分钟')
    expect(far).toContain('不用急着出门')

    const soon = formatGapToNext(now, new Date('2026-11-27T17:20:00+08:00').getTime())
    expect(soon).toContain('只剩 9 分钟')
    expect(soon).toContain('不要说自己正在赶路')

    const ready = formatGapToNext(now, new Date('2026-11-27T17:40:00+08:00').getTime())
    expect(ready).toContain('还没到真正在路上')

    const out = formatGapToNext(now, new Date('2026-11-27T18:20:00+08:00').getTime())
    // The gap hint must not invite "I'm on the way"; the prompt bans that
    // everywhere else and a hint would win.
    expect(out).toContain('早点出门')
    expect(out).not.toContain('在路上（')

    expect(formatGapToNext(now, undefined)).toContain('不需要出门')
  })

  it('injects the gap as a plain fact with no room for new events', () => {
    const prompt = buildSystemPrompt({
      character: MAI_CHARACTER,
      memories: [],
      gapContext: '离下一件事还有 169 分钟，这段时间空着，可以休息或做自己的事，不用急着出门。',
    })

    expect(prompt).toContain('这会儿的空档')
    expect(prompt).toContain('不要和上面的日程冲突')
  })
})

describe('relationship history in the prompt', () => {  it('renders recent shifts as atmosphere, not scores', () => {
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

describe('memory token budget', () => {
  it('caps index and injected bodies within budget', async () => {
    const { formatMemoryIndex } = await import('./prompt')
    const { estimateTokens } = await import('@aigirl/shared')
    const entries = Array.from({ length: 8 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      type: 'preference' as const,
      level: 2 as const,
      description: '很长的记忆描述'.repeat(20),
      body: '很长的记忆正文'.repeat(60),
      tags: [],
      status: 'active' as const,
      confidence: 0.9,
      importance: 0.7,
      stability: 180,
      sensitivity: 'normal' as const,
      needsConfirmation: false,
      sourceMessageIds: [],
      accessCount: 0,
      createdAt: 1,
      updatedAt: 1,
      version: 1,
    }))
    const text = formatMemoryIndex(entries, 400)
    expect(estimateTokens(text)).toBeLessThanOrEqual(400)
    expect(text).not.toContain('00000000-0000')
  })
})
