/**
 * "Is this API key and address actually usable?" — asked from the settings
 * form, before the user commits to a chat that would fail silently.
 *
 * The probe deliberately does what the app does: a plain `fetch` from the page
 * (not through the Worker) to the same `chat/completions` endpoint the chat
 * route calls, with the same headers. Anything a real message would trip over —
 * a wrong base path, a key the provider rejects, an origin the provider does
 * not allow — fails here too, in one sentence, while the form is still open.
 *
 * It runs against the values currently in the form, not the saved ones, so a
 * corrected address can be tested before pressing 保存.
 */

export interface ModelProbeInput {
  apiKey: string
  baseUrl: string
  model: string
}

export interface ModelProbeResult {
  ok: boolean
  /** Short line for the banner. */
  message: string
  /** HTTP status when the request reached the server. */
  status?: number
  /** How long the round trip took, for the "太慢" case. */
  elapsedMs?: number
}

const TIMEOUT_MS = 20_000

function joinPath(baseUrl: string, path: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '')}${path}`
}

/** Why a 404 on chat/completions almost always means "wrong base address". */
function addressHint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (trimmed.endsWith('/v1') || trimmed.endsWith('/openai'))
    return ''
  return '（404 通常表示接口地址不对：多数服务需要以 /v1 结尾，例如 https://api.deepseek.com/v1）'
}

export async function probeModel(input: ModelProbeInput): Promise<ModelProbeResult> {
  const apiKey = input.apiKey.trim()
  const baseUrl = input.baseUrl.trim()
  const model = input.model.trim()

  if (!apiKey)
    return { ok: false, message: '还没有填写 API Key。' }
  if (!baseUrl)
    return { ok: false, message: '还没有填写接口地址。' }
  if (!model)
    return { ok: false, message: '还没有填写模型名称。' }

  let url: string
  try {
    url = joinPath(baseUrl, '/chat/completions')
    const parsed = new URL(url)
    if (!/^https?:$/.test(parsed.protocol))
      return { ok: false, message: '接口地址必须是以 http:// 或 https:// 开头的网址。' }
  }
  catch {
    return { ok: false, message: '接口地址不是一个有效的网址。' }
  }

  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        // A single token: the cheapest request a provider will accept, and it
        // still exercises auth, model routing and streaming-less responses.
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
      }),
      signal: controller.signal,
    })
    const elapsedMs = Date.now() - started

    if (response.ok) {
      // Drain the body so the connection is released even though it is ignored.
      await response.text().catch(() => '')
      return { ok: true, status: response.status, elapsedMs, message: `连接正常，用时 ${(elapsedMs / 1000).toFixed(1)} 秒。` }
    }

    const detail = await response.text().catch(() => '')
    const excerpt = detail.replace(/\s+/g, ' ').slice(0, 160)
    if (response.status === 401 || response.status === 403)
      return { ok: false, status: response.status, elapsedMs, message: 'API Key 被拒绝了，请检查 Key 是否正确、是否还有余额。' }
    if (response.status === 404)
      return { ok: false, status: response.status, elapsedMs, message: `接口返回 404，没有这个地址或模型名称${addressHint(baseUrl)}。` }
    if (response.status === 429)
      return { ok: false, status: response.status, elapsedMs, message: '接口返回 429，请求太频繁或额度用完了，稍后再试。' }
    return {
      ok: false,
      status: response.status,
      elapsedMs,
      message: `接口返回 ${response.status}${excerpt ? `：${excerpt}` : '。'}`,
    }
  }
  catch (error) {
    const elapsedMs = Date.now() - started
    if (error instanceof DOMException && error.name === 'AbortError')
      return { ok: false, elapsedMs, message: `等了 ${TIMEOUT_MS / 1000} 秒没有响应，可能是网络不通或接口太慢。` }
    // A cross-origin failure is a TypeError with no detail; the origin is the
    // usual culprit because the app's page origin is https://localhost.
    return {
      ok: false,
      elapsedMs,
      message: '连不上接口。常见原因：手机网络不通；接口不允许来自 https://localhost 的请求；地址里的协议或端口写错。',
    }
  }
  finally {
    clearTimeout(timer)
  }
}
