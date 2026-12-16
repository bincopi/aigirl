import { Hono } from 'hono'
import { z } from 'zod'

import type { AppEnv } from '../runtime'

export const MODEL_PROFILES = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'gemini', label: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: 'gemini-2.0-flash' },
  { id: 'qwen', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'ollama', label: '本地 Ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' },
  { id: 'lmstudio', label: '本地 LM Studio', baseUrl: 'http://localhost:1234/v1', model: 'local-model' },
] as const

export function modelCapabilities(model: string): {
  vision: boolean
  tools: boolean
  streaming: boolean
  contextTokens: number
} {
  const name = model.toLowerCase()
  const vision = /gpt-4o|gpt-4\.1|gpt-5|gemini|qwen.*vl|claude|llama.*vision|pixtral/.test(name)
  const tools = !/deepseek-reasoner|o1-mini/.test(name)
  const contextTokens = /gemini/.test(name)
    ? 1_000_000
    : /gpt-5|gpt-4\.1/.test(name)
      ? 400_000
      : /deepseek|qwen/.test(name)
        ? 128_000
        : /gpt-4o|claude/.test(name)
          ? 128_000
          : 32_000
  return { vision, tools, streaming: true, contextTokens }
}

const testSchema = z.object({
  baseUrl: z.string().trim().url().optional(),
  apiKey: z.string().trim().max(300).optional(),
  model: z.string().trim().min(1).max(120).optional(),
})

export function createModelRoute() {
  const route = new Hono<AppEnv>()

  route.get('/profiles', (c) => {
    const config = c.get('runtime').config
    return c.json({
      profiles: MODEL_PROFILES,
      current: {
        baseUrl: config.openaiBaseUrl,
        model: config.openaiModel,
        fallbackModel: config.fallbackModel ?? null,
        extractionModel: config.memoryExtractionModel ?? null,
        summaryModel: config.summaryModel ?? null,
        configured: Boolean(config.openaiApiKey),
        capabilities: modelCapabilities(config.openaiModel),
      },
    })
  })

  /** Probe an OpenAI-compatible endpoint without saving anything. */
  route.post('/test', async (c) => {
    const parsed = testSchema.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_MODEL_TEST', message: '参数不正确。' } }, 400)
    }
    const config = c.get('runtime').config
    const baseUrl = (parsed.data.baseUrl ?? config.openaiBaseUrl).replace(/\/$/, '')
    const apiKey = parsed.data.apiKey ?? config.openaiApiKey
    const model = parsed.data.model ?? config.openaiModel
    const started = Date.now()
    try {
      const response = await fetch(`${baseUrl}/models`, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: AbortSignal.timeout(10_000),
      })
      const body = await response.json().catch(() => null) as
        | { data?: Array<{ id?: string }> }
        | null
      const models = (body?.data ?? []).map(item => item.id).filter(Boolean) as string[]
      return c.json({
        ok: response.ok,
        status: response.status,
        latencyMs: Date.now() - started,
        model,
        modelListed: models.includes(model),
        models: models.slice(0, 50),
        capabilities: modelCapabilities(model),
        message: response.ok
          ? (models.includes(model) ? '连接正常，模型在列表里。' : '连接正常，但模型不在返回列表里（有些服务不列全）。')
          : `服务返回 ${response.status}，检查地址和 Key。`,
      })
    }
    catch (error) {
      return c.json({
        ok: false,
        latencyMs: Date.now() - started,
        model,
        capabilities: modelCapabilities(model),
        message: error instanceof Error ? `连不上：${error.message}` : '连不上这个地址。',
      })
    }
  })

  return route
}
