import { describe, expect, it } from 'vitest'

import { EdgeSpeechSynthesizer, SpeechInputError } from './edge'
import { SpeechService } from './service'

describe('edge speech', () => {
  const synthesizer = new EdgeSpeechSynthesizer()

  it('rejects a voice the Edge channel does not carry', async () => {
    // 晓颜 exists in Azure but not on the Edge read-aloud endpoint; the request
    // has to fail fast instead of returning a truncated stream.
    await expect(synthesizer.synthesize({ text: '你好', voice: 'zh-CN-XiaoyanNeural' }))
      .rejects.toThrow(SpeechInputError)
    await expect(synthesizer.synthesize({ text: '你好', voice: 'zh-CN-XiaoyanNeural' }))
      .rejects.toThrow(/没有「zh-CN-XiaoyanNeural」这个音色/)
  })

  it('rejects empty and oversized text before opening a socket', async () => {
    await expect(synthesizer.synthesize({ text: '   ' })).rejects.toThrow(/是空的/)
    await expect(synthesizer.synthesize({ text: '啊'.repeat(2001) })).rejects.toThrow(/最多朗读/)
  })

  it('lists only voices it can actually synthesize', async () => {
    const voices = await synthesizer.voices()
    const ids = voices.map(voice => voice.id)
    expect(ids).toContain('zh-CN-XiaoxiaoNeural')
    expect(ids).not.toContain('zh-CN-XiaoyanNeural')
    expect(voices.every(voice => voice.provider === 'edge')).toBe(true)
  })
})

describe('speech service provider selection', () => {
  it('uses Edge when Azure is not configured', () => {
    const service = new SpeechService({
      provider: 'auto',
      defaultVoice: 'zh-CN-XiaoxiaoNeural',
      azureKey: undefined,
      azureRegion: undefined,
    })
    expect(service.active.id).toBe('edge')
    expect(service.serverTts).toBe(true)
  })

  it('prefers Azure once a key and region are present', () => {
    const service = new SpeechService({
      provider: 'auto',
      defaultVoice: 'zh-CN-XiaoyanNeural',
      azureKey: 'test-key',
      azureRegion: 'eastasia',
    })
    expect(service.active.id).toBe('azure')
    expect(service.defaultVoice).toBe('zh-CN-XiaoyanNeural')
  })

  it('can be pinned to Edge even when Azure is configured', () => {
    const service = new SpeechService({
      provider: 'edge',
      defaultVoice: 'zh-CN-XiaoxiaoNeural',
      azureKey: 'test-key',
      azureRegion: 'eastasia',
    })
    expect(service.active.id).toBe('edge')
  })
})

describe('voice catalogue for the picker', () => {
  it('lists each voice id once when Azure and Edge overlap', async () => {
    const service = new SpeechService({
      provider: 'auto',
      defaultVoice: 'zh-CN-XiaoxiaoNeural',
      azureKey: 'test-key',
      azureRegion: 'eastasia',
    })
    // Turn Azure's list into a stub with one id shared with Edge.
    const shared = { id: 'zh-CN-XiaoxiaoNeural', label: 'X', locale: 'zh-CN', gender: 'female' as const, styles: [], provider: 'azure' as const }
    ;(service as unknown as { azure: { voices: () => Promise<unknown[]> } }).azure.voices = async () => [shared]

    const voices = await service.voices()
    expect(voices.filter(voice => voice.id === 'zh-CN-XiaoxiaoNeural')).toHaveLength(1)
    expect(voices[0]?.provider).toBe('azure')
  })
})
