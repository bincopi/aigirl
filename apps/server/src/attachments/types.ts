import type { ChatAttachment } from '@aigirl/shared'

export interface SavedAttachment {
  attachment: ChatAttachment
  bytes: Uint8Array
}

/**
 * What the routes need from an attachment store.
 *
 * Split from the Node implementation (`store.ts`) so the hub, the chat route
 * and the phone's Worker entry can depend on the shape without importing
 * `node:fs`. The phone supplies an OPFS-backed implementation; the desktop
 * supplies the filesystem one. Both use the same rules from `core.ts`.
 */
export interface AttachmentStoreLike {
  save(characterId: string, input: {
    name: string
    mimeType: string
    bytes: Uint8Array
  }): Promise<ChatAttachment>
  load(characterId: string, id: string): Promise<SavedAttachment | undefined>
  /** Text of a text-like attachment, capped; undefined for images and binaries. */
  loadText(characterId: string, attachment: ChatAttachment, query?: string): Promise<string | undefined>
  /** Remove the bytes and metadata for one attachment. Missing files are already deleted. */
  delete(characterId: string, id: string): Promise<void>
  /** Restore an attachment with its original id (backup import). */
  restore(characterId: string, attachment: ChatAttachment, bytes: Uint8Array): Promise<void>
}
