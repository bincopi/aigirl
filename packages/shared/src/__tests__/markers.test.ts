import { describe, expect, it } from 'vitest'

import { MarkerStreamParser } from '../markers'

function collect(chunks: string[]) {
  const parser = new MarkerStreamParser()
  const events = chunks.flatMap(chunk => parser.push(chunk))
  return [...events, ...parser.flush()]
}

describe('MarkerStreamParser', () => {
  it('emits text and emotion events separately', () => {
    expect(collect(['<|ACT {"emotion":"happy"}|>今天心情不错。'])).toEqual([
      { type: 'emotion', emotion: 'happy', intensity: 1 },
      { type: 'text', text: '今天心情不错。' },
    ])
  })

  it('handles a marker split across chunks', () => {
    expect(collect(['你来了。<|AC', 'T {"emotion":{"name":"curious","intensity":0.6}}|>', '想说什么？'])).toEqual([
      { type: 'text', text: '你来了。' },
      { type: 'emotion', emotion: 'curious', intensity: 0.6 },
      { type: 'text', text: '想说什么？' },
    ])
  })

  it('drops an incomplete marker instead of leaking it', () => {
    expect(collect(['你好<|ACT {"emotion":"happy"'])).toEqual([
      { type: 'text', text: '你好' },
    ])
  })

  it('drops unknown markers', () => {
    expect(collect(['<|STICKER abc|>在吗？'])).toEqual([
      { type: 'text', text: '在吗？' },
    ])
  })

  it('supports delay markers', () => {
    expect(collect(['<|DELAY 1.5|>嗯。'])).toEqual([
      { type: 'delay', seconds: 1.5 },
      { type: 'text', text: '嗯。' },
    ])
  })
})
