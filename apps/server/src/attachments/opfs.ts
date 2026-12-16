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

/**
 * Attachment bytes in the origin-private file system, for the phone.
 *
 * Same layout as the desktop store — one directory per character, `<id>` for
 * the bytes and `<id>.json` for the metadata — so a database copied between
 * the two keeps working and the routes never learn the difference.
 *
 * OPFS has no `mkdir` and no random access: creating a file in a subdirectory
 * creates the directory, and a `FileSystemWritableFileStream` replaces the
 * whole file. That is enough here, because attachments are written once.
 */
export class OpfsAttachmentStore implements AttachmentStoreLike {
  /** Resolved once; every operation needs the storage root. */
  private root: Promise<FileSystemDirectoryHandle> | null = null

  private getRoot(): Promise<FileSystemDirectoryHandle> {
    this.root ??= navigator.storage.getDirectory()
    return this.root
  }

  private async characterDir(characterId: string, create: boolean): Promise<FileSystemDirectoryHandle> {
    assertCharacter(characterId)
    return (await this.getRoot()).getDirectoryHandle(characterId, { create })
  }

  async save(characterId: string, input: {
    name: string
    mimeType: string
    bytes: Uint8Array
  }): Promise<ChatAttachment> {
    assertAcceptableSize(input.bytes.length)
    const directory = await this.characterDir(characterId, true)

    // `crypto.randomUUID` exists in both the browser and Node 24.
    const id = globalThis.crypto.randomUUID()
    const attachment = attachmentMeta(id, { name: input.name, mimeType: input.mimeType, size: input.bytes.length })

    await writeFile(await directory.getFileHandle(id, { create: true }), copyBytes(input.bytes))
    await writeFile(
      await directory.getFileHandle(`${id}.json`, { create: true }),
      new TextEncoder().encode(JSON.stringify(attachment)),
    )
    return attachment
  }

  async load(characterId: string, id: string): Promise<SavedAttachment | undefined> {
    if (!CHARACTER_PATTERN.test(characterId) || !ATTACHMENT_ID_PATTERN.test(id))
      return undefined

    try {
      const directory = await this.characterDir(characterId, false)
      const metadata = JSON.parse(new TextDecoder().decode(await readFile(await directory.getFileHandle(`${id}.json`)))) as unknown
      if (!isChatAttachment(metadata) || metadata.id !== id)
        return undefined
      const bytes = await readFile(await directory.getFileHandle(id))
      return { attachment: metadata, bytes }
    }
    catch {
      // A missing file or directory is a normal miss; so is corrupt metadata.
      return undefined
    }
  }

  async delete(characterId: string, id: string): Promise<void> {
    if (!CHARACTER_PATTERN.test(characterId) || !ATTACHMENT_ID_PATTERN.test(id))
      return
    try {
      const directory = await this.characterDir(characterId, false)
      await Promise.allSettled([
        directory.removeEntry(id),
        directory.removeEntry(`${id}.json`),
      ])
    }
    catch {
      // No character directory means there is nothing left to delete.
    }
  }

  async restore(characterId: string, attachment: ChatAttachment, bytes: Uint8Array): Promise<void> {
    if (!CHARACTER_PATTERN.test(characterId) || !ATTACHMENT_ID_PATTERN.test(attachment.id))
      throw new Error('附件 id 不合法。')
    assertAcceptableSize(bytes.length)
    const directory = await this.characterDir(characterId, true)
    await writeFile(await directory.getFileHandle(attachment.id, { create: true }), copyBytes(bytes))
    await writeFile(
      await directory.getFileHandle(`${attachment.id}.json`, { create: true }),
      new TextEncoder().encode(JSON.stringify(attachment)),
    )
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

/**
 * Writes one file.
 *
 * A copy is made first: the streams API only accepts a view whose buffer is a
 * plain `ArrayBuffer`, and the bytes arriving from the request can be a
 * `Uint8Array<ArrayBufferLike>`.
 */
async function writeFile(handle: FileSystemFileHandle, bytes: Uint8Array): Promise<void> {
  const writable = await handle.createWritable()
  try {
    await writable.write(copyBytes(bytes))
  }
  finally {
    await writable.close()
  }
}

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

async function readFile(handle: FileSystemFileHandle): Promise<Uint8Array> {
  return new Uint8Array(await (await handle.getFile()).arrayBuffer())
}
