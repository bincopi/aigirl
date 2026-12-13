/**
 * `fetch` for the Worker's model calls.
 *
 * The OpenAI SDK stamps every request with `x-stainless-*` headers (runtime,
 * arch, retry count, timeout, …). On a laptop they are harmless — Node has no
 * CORS — but inside the app the provider is a cross-origin request from
 * `https://localhost`, so the browser sends a preflight listing every
 * non-simple header. No provider's CORS allow-list mentions `x-stainless-*`,
 * the preflight fails, and the SDK reports it as "Connection error". The same
 * request with only `Authorization` and `Content-Type` succeeds, which is why
 * the settings page's 测试连接 button worked while the chat did not.
 *
 * Removing the telemetry headers keeps every part of the protocol the SDK
 * actually depends on and makes real providers reachable from the phone.
 */
export function providerFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!init?.headers)
    return fetch(input, init)

  const headers = new Headers(init.headers)
  for (const name of [...headers.keys()]) {
    if (name.toLowerCase().startsWith('x-stainless-'))
      headers.delete(name)
  }
  return fetch(input, { ...init, headers })
}
