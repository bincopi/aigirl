import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { isChatAttachment } from '@aigirl/shared'

import {
  assertAcceptableSize,
  assertCharacter,
  attachmentMeta,
  ATTACHMENT_ID_PATTERN,
  CHARACTER_PATTERN,
  loadTextFromBytes,
} from './core'

import type { ChatAttachment } from '@aigirl/shared'

import { extractDocumentText } from './documents'
import type { AttachmentStoreLike, SavedAttachment } from './types'

export function defaultAttachmentsDir(): string {
  return fileURLToPath(new URL('../../../../data/attachments', import.meta.url))
}

/**
 * Attachment bytes on disk, one directory per character.
 *
 * Kept out of filesystem paths other than the configured root, and out of
 * SQLite on purpose: photos and logs can be megabytes, while the message table
 * stores only the small metadata needed to render the bubble and rebuild the
 * conversation after local storage is cleared.
 *
 * The rules (what is an image, the size limit, the display name) live in
 * `core.ts` so the phone's OPFS store applies exactly the same ones.
 */
export class AttachmentStore implements AttachmentStoreLike {
  constructor(private readonly root: string) {}

  async save(characterId: string, input: {
    name: string
    mimeType: string
    bytes: Uint8Array
  }): Promise<ChatAttachment> {
    assertCharacter(characterId)
    assertAcceptableSize(input.bytes.length)

    const id = randomUUID()
    const attachment = attachmentMeta(id, { name: input.name, mimeType: input.mimeType, size: input.bytes.length })

    const directory = join(this.root, characterId)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, id), input.bytes)
    await writeFile(join(directory, `${id}.json`), JSON.stringify(attachment), 'utf8')
    return attachment
  }

  async load(characterId: string, id: string): Promise<SavedAttachment | undefined> {
    if (!isSafeRef(characterId, id))
      return undefined

    const directory = join(this.root, characterId)
    try {
      const metadata = JSON.parse(await readFile(join(directory, `${id}.json`), 'utf8')) as unknown
      if (!isChatAttachment(metadata) || metadata.id !== id)
        return undefined
      const bytes = await readFile(join(directory, id))
      return { attachment: metadata, bytes }
    }
    catch {
      return undefined
    }
  }

  async delete(characterId: string, id: string): Promise<void> {
    if (!isSafeRef(characterId, id))
      return
    const directory = join(this.root, characterId)
    await Promise.all([
      rm(join(directory, id), { force: true }),
      rm(join(directory, `${id}.json`), { force: true }),
    ])
  }

  async restore(characterId: string, attachment: ChatAttachment, bytes: Uint8Array): Promise<void> {
    if (!isSafeRef(characterId, attachment.id))
      throw new Error('附件 id 不合法。')
    assertAcceptableSize(bytes.length)
    const directory = join(this.root, characterId)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, attachment.id), bytes)
    await writeFile(join(directory, `${attachment.id}.json`), JSON.stringify(attachment), 'utf8')
  }

  async loadText(characterId: string, attachment: ChatAttachment, query = ''): Promise<string | undefined> {
    if (attachment.kind !== 'text')
      return undefined
    const loaded = await this.load(characterId, attachment.id)
    if (!loaded)
      return undefined
    const extracted = await extractDocumentText(
      loaded.attachment.name,
      loaded.attachment.mimeType,
      loaded.bytes,
    )
    return loadTextFromBytes(loaded.attachment, loaded.bytes, extracted, query)
  }
}

/** Both ids come from the client and are used to build a path, so validate. */
function isSafeRef(characterId: string, id: string): boolean {
  return CHARACTER_PATTERN.test(characterId) && ATTACHMENT_ID_PATTERN.test(id)
}
