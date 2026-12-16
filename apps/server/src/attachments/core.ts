import type { ChatAttachment, ChatAttachmentKind } from '@aigirl/shared'

import { relevantChunks } from './documents'

/**
 * Rules for what may be uploaded and how it is classified.
 *
 * Portable on purpose: both attachment stores (the desktop's `node:fs` one and
 * the phone's OPFS one) must agree on size limits, kinds and display names, and
 * importing either store would drag a runtime with it.
 */

/** Largest file the composer accepts; the browser checks this too. */
export const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024

/** How much of a text file is inlined into the model request. */
export const MAX_TEXT_CHARS = 6000

export const ATTACHMENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const CHARACTER_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

// Raster only. An SVG can carry script and would be a same-origin document when
// opened directly, so it is stored and offered as a download instead.
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])

const TEXT_TYPES = new Set([
  'application/json',
  'application/ld+json',
  'application/xml',
  'application/x-yaml',
  'application/yaml',
  'application/toml',
  'application/javascript',
  'application/typescript',
  'application/sql',
  'application/x-httpd-php',
])

const TEXT_EXTENSIONS = new Set([
  'txt', 'text', 'md', 'markdown', 'mdx', 'rst',
  'json', 'jsonl', 'ndjson', 'csv', 'tsv', 'log',
  'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env',
  'xml', 'html', 'htm', 'css', 'scss', 'sass', 'less',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'vue', 'svelte',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'php',
  'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'sh', 'bash', 'zsh', 'fish',
  'sql', 'graphql', 'gql', 'tex', 'diff', 'patch',
])

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** Strip paths and control characters; the name is only ever shown, never used as a path. */
export function displayName(name: string): string {
  const base = name.split(/[\\/]/).pop()?.trim() || '文件'
  return base.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 160) || '文件'
}

export function cleanMimeType(mimeType: string): string {
  const value = mimeType.trim().toLowerCase()
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(value) ? value : ''
}

export function classifyAttachment(name: string, mimeType: string): ChatAttachmentKind {
  const mime = cleanMimeType(mimeType)
  if (IMAGE_TYPES.has(mime))
    return 'image'
  const extension = extensionOf(name)
  if (IMAGE_EXTENSIONS.has(extension) && (!mime || mime === 'application/octet-stream'))
    return 'image'
  if (mime.startsWith('text/') || TEXT_TYPES.has(mime) || TEXT_EXTENSIONS.has(extension))
    return 'text'
  if (extension === 'pdf' || extension === 'docx'
    || mime === 'application/pdf'
    || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    return 'text'
  return 'file'
}

/** The metadata stored next to the bytes, built the same way by both stores. */
export function attachmentMeta(id: string, input: { name: string, mimeType: string, size: number }): ChatAttachment {
  const name = displayName(input.name)
  const mimeType = cleanMimeType(input.mimeType)
  return {
    id,
    kind: classifyAttachment(name, mimeType),
    name,
    mimeType: mimeType || 'application/octet-stream',
    size: input.size,
  }
}

/**
 * Text of a text-like attachment, capped for the request.
 *
 * Returns undefined for images and binaries: the caller then only tells the
 * model the name instead of pretending the content was read.
 */
export function loadTextFromBytes(
  attachment: ChatAttachment,
  bytes: Uint8Array,
  extracted?: string,
  query = '',
): string | undefined {
  if (attachment.kind !== 'text')
    return undefined
  const text = (extracted ?? new TextDecoder('utf-8').decode(bytes)).replaceAll('\u0000', '')
  if (text.length <= MAX_TEXT_CHARS)
    return text
  return relevantChunks(text, query, MAX_TEXT_CHARS)
}

/** Throws the store's own size errors; shared so both stores reject alike. */
export function assertAcceptableSize(size: number): void {
  if (size === 0)
    throw new Error('文件是空的。')
  if (size > MAX_ATTACHMENT_BYTES)
    throw new Error('文件太大了。')
}

export function assertCharacter(characterId: string): void {
  if (!CHARACTER_PATTERN.test(characterId))
    throw new Error('角色 id 不支持附件。')
}
