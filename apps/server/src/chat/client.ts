import OpenAI from 'openai'
import { fetch as undiciFetch, ProxyAgent } from 'undici'

export function createOpenAICompatibleClient(input: {
  apiKey?: string | undefined
  baseURL: string
  proxyUrl?: string | undefined
}): OpenAI | undefined {
  if (!input.apiKey)
    return undefined

  const proxyUrl = input.proxyUrl?.trim()
  if (proxyUrl) {
    const dispatcher = new ProxyAgent(proxyUrl)
    return new OpenAI({
      apiKey: input.apiKey,
      baseURL: input.baseURL,
      fetch: ((url: RequestInfo | URL, init?: RequestInit) => undiciFetch(
        url as string,
        { ...init, dispatcher } as Parameters<typeof undiciFetch>[1],
      )) as unknown as typeof fetch,
    })
  }

  return new OpenAI({
    apiKey: input.apiKey,
    baseURL: input.baseURL,
  })
}
