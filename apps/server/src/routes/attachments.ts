import { Hono } from 'hono'

import { MAX_ATTACHMENT_BYTES } from '../attachments/core'

import type { AppEnv } from '../runtime'

/**
 * Types a browser would execute or render as a document under our origin.
 *
 * An uploaded SVG or HTML file opened directly would otherwise run script with
 * the app's cookies and same-origin API access. Those are served as opaque
 * downloads instead, whatever type the upload claimed.
 */
const ACTIVE_TYPES = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'text/xml',
  'application/xml',
  'application/javascript',
  'application/x-javascript',
  'text/javascript',
])

/** A view typed for `BodyInit`, which rejects an `ArrayBufferLike`-backed one. */
function asBodyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

/**
 * Upload and serve message attachments.
 *
 * One file per request keeps the multipart handling simple and lets the
 * composer report per-file failures. Bytes are served back from the same origin
 * so an `<img src>` works in the web build and on a phone without CORS.
 *
 * The store lives on the per-request runtime, so tests point it at a temp
 * directory and files land under the resolved character's own folder.
 */
export function createAttachmentRoute() {
  const route = new Hono<AppEnv>()

  route.post('/', async (c) => {
    const runtime = c.get('runtime')

    let form: FormData
    try {
      form = await c.req.formData()
    }
    catch {
      return c.json({
        error: { code: 'INVALID_UPLOAD', message: '上传格式不正确。' },
      }, 400)
    }

    const file = form.get('file')
    if (!(file instanceof File)) {
      return c.json({
        error: { code: 'MISSING_FILE', message: '没有收到文件。' },
      }, 400)
    }
    if (file.size === 0) {
      return c.json({
        error: { code: 'EMPTY_FILE', message: '文件是空的。' },
      }, 400)
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      return c.json({
        error: {
          code: 'FILE_TOO_LARGE',
          message: `单个文件不能超过 ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB。`,
        },
      }, 413)
    }

    try {
      const attachment = await runtime.attachmentStore.save(runtime.character.id, {
        name: file.name,
        mimeType: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
      })
      return c.json({ attachment })
    }
    catch (error) {
      return c.json({
        error: {
          code: 'UPLOAD_FAILED',
          message: error instanceof Error ? error.message : '保存附件失败。',
        },
      }, 400)
    }
  })

  route.get('/:characterId/:id', async (c) => {
    const loaded = await c.get('runtime').attachmentStore.load(
      c.req.param('characterId'),
      c.req.param('id'),
    )
    if (!loaded) {
      return c.json({
        error: { code: 'ATTACHMENT_NOT_FOUND', message: '附件不存在。' },
      }, 404)
    }

    const active = ACTIVE_TYPES.has(loaded.attachment.mimeType.toLowerCase())
    c.header('Content-Type', active ? 'application/octet-stream' : loaded.attachment.mimeType)
    c.header('Content-Length', String(loaded.bytes.length))
    // A stored attachment never changes under its id.
    c.header('Cache-Control', 'private, max-age=31536000, immutable')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header(
      'Content-Disposition',
      `${active ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(loaded.attachment.name)}`,
    )
    // A `Uint8Array` body works in both entries; `Buffer` is Node-only and is
    // the one thing that would keep this route out of a Web Worker. The copy
    // gives `BodyInit` a plain `ArrayBuffer`-backed view instead of the wider
    // `ArrayBufferLike` the store's type carries.
    return c.body(asBodyBytes(loaded.bytes))
  })

  return route
}
