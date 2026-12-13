import { fetch as undiciFetch, ProxyAgent } from 'undici'

import type { OpenAICompatibleClientOptions } from './client'

/**
 * A fetch that routes through an HTTP proxy, for the desktop entry only.
 *
 * Lives in its own module so the browser build can leave `undici` out of the
 * import graph entirely: `chat/client.ts` accepts a `fetchImpl` and this file
 * is the one that supplies it. On a phone there is no proxy and no undici.
 */
export function createProxyFetch(proxyUrl: string): NonNullable<OpenAICompatibleClientOptions['fetchImpl']> {
  const dispatcher = new ProxyAgent(proxyUrl)
  return ((url: RequestInfo | URL, init?: RequestInit) => undiciFetch(
    url as string,
    { ...init, dispatcher } as Parameters<typeof undiciFetch>[1],
  )) as unknown as typeof fetch
}
