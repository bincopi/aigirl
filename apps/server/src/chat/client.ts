import OpenAI from 'openai'

export interface OpenAICompatibleClientOptions {
  apiKey?: string | undefined
  baseURL: string
  /**
   * Replaces the global `fetch`. The desktop entry uses this for an HTTP proxy;
   * the phone leaves it unset. Kept out of this module so nothing here needs
   * `undici`, which does not exist in a Web Worker.
   */
  fetchImpl?: typeof fetch | undefined
}

export function createOpenAICompatibleClient(input: OpenAICompatibleClientOptions): OpenAI | undefined {
  if (!input.apiKey)
    return undefined

  return new OpenAI({
    apiKey: input.apiKey,
    baseURL: input.baseURL,
    ...(input.fetchImpl ? { fetch: input.fetchImpl } : {}),
  })
}
