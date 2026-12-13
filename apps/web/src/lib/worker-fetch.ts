/**
 * Main-thread half of the phone transport.
 *
 * Every `/api/` request is answered by the Worker that runs the real Hono app.
 * The caller (`lib/api.ts` and friends) keeps using `fetch` and never learns
 * the difference: this module replaces `window.fetch`, forwards API paths,
 * streams the body back chunk by chunk, and forwards aborts.
 *
 * Verified on a phone by the probe; the three rules that came out of it are
 * encoded here and must not be "simplified":
 *
 * 1. A `Request` cannot be structured-cloned into a Worker, so it is taken
 *    apart and the body travels as a transferable `ArrayBuffer`.
 * 2. An abort has to reach both the request signal (the chat route polls it)
 *    and the response body (which is what fires Hono's `onAbort`).
 * 3. `fetch` must reject with an `AbortError` the UI can recognise, both before
 *    headers (reply never started) and after (reply was stopped mid-stream).
 */

interface Pending {
  resolve: (response: Response) => void
  reject: (error: Error) => void
  controller: ReadableStreamDefaultController<Uint8Array> | null
  /** True once a Response has been handed to the caller. */
  settled: boolean
  cleanup?: () => void
}

const NULL_BODY_STATUS = new Set([101, 204, 205, 304])

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError')
}

export interface PhoneTransportOptions {
  /**
   * Builds the Worker. Supplied by the caller (`main.tsx`) because the
   * constructor has to sit next to the `import.meta.url` expression for Vite
   * to compile the worker, and putting that expression in this module would
   * make the laptop build compile the server as well. See `server-worker.ts`.
   */
  createWorker: () => Worker
  /** Settings sent to the Worker before anything else; see `phone-settings.ts`. */
  settings: Record<string, string | undefined>
  /** Called with the Worker's boot line and any crash message. */
  onLog?: (message: string) => void
}

/**
 * Start the Worker and take over `fetch`.
 *
 * Returns a function that stops the Worker; the page keeps running without it
 * only until the next request, which is the honest behaviour for a shell whose
 * whole backend just died.
 */
export function startPhoneTransport(options: PhoneTransportOptions): () => void {
  const worker = options.createWorker()
  const pending = new Map<number, Pending>()
  let nextId = 1

  const log = options.onLog ?? (() => {})

  worker.onmessage = (event) => {
    const message = event.data
    if (message?.type === 'log') {
      log(message.message)
      return
    }

    const entry = pending.get(message.id)
    if (!entry)
      return

    if (message.type === 'response') {
      // The controller is attached synchronously, before any chunk task runs.
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          entry.controller = controller
        },
        cancel() {
          worker.postMessage({ type: 'abort', id: message.id })
        },
      })
      entry.settled = true
      entry.resolve(new Response(NULL_BODY_STATUS.has(message.status) ? null : stream, {
        status: message.status,
        statusText: message.statusText,
        headers: message.headers,
      }))
      return
    }

    if (message.type === 'chunk') {
      entry.controller?.enqueue(new Uint8Array(message.chunk))
      return
    }

    pending.delete(message.id)
    entry.cleanup?.()
    const error = message.type === 'end' ? null : new Error(String(message.message))
    if (!entry.settled) {
      if (error)
        entry.reject(error)
      else
        entry.resolve(new Response(null, { status: 200 }))
      return
    }
    if (error)
      entry.controller?.error(error)
    else
      entry.controller?.close()
  }

  worker.onerror = event => log(`worker crashed: ${event.message}`)

  // Boot before the first request: the settings are what the server needs to
  // know which model and character to run.
  worker.postMessage({
    type: 'init',
    settings: options.settings,
  })

  const nativeFetch = window.fetch.bind(window)

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL ? input.href : input.url
    const isApi = url.startsWith('/api/') || url.startsWith(`${location.origin}/api/`)
    if (!isApi)
      return nativeFetch(input, init)

    const id = nextId
    nextId += 1
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    if (signal?.aborted)
      return Promise.reject(abortError())

    const response = new Promise<Response>((resolve, reject) => {
      pending.set(id, { resolve, reject, controller: null, settled: false })
    })

    const abort = () => {
      worker.postMessage({ type: 'abort', id })
      const entry = pending.get(id)
      if (!entry)
        return
      pending.delete(id)
      entry.cleanup?.()
      if (!entry.settled)
        entry.reject(abortError())
      else
        entry.controller?.error(abortError())
    }
    if (signal) {
      const entry = pending.get(id)!
      entry.cleanup = () => signal.removeEventListener('abort', abort)
      signal.addEventListener('abort', abort, { once: true })
    }

    try {
      const request = new Request(new URL(url, location.origin), init)
      const body = request.body ? await request.arrayBuffer() : null
      if (!pending.has(id))
        return response
      worker.postMessage(
        {
          type: 'request',
          id,
          method: request.method,
          url: request.url,
          headers: [...request.headers],
          body,
        },
        body ? [body] : [],
      )
    }
    catch (error) {
      const entry = pending.get(id)
      if (entry) {
        pending.delete(id)
        entry.cleanup?.()
        entry.reject(error instanceof Error ? error : new Error(String(error)))
      }
    }
    return response
  }

  return () => {
    worker.terminate()
  }
}
