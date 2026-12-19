import { useEffect, useState } from 'react'

import { readAccessToken } from './access-token'
import { fetchAttachmentBlob } from './api'
import { isPhoneBuild } from '../lib/phone-build'

import type { ChatAttachment } from '@aigirl/shared'

/**
 * Where an attachment is shown from.
 *
 * In a browser this is a URL of the server's own `/api/v1/attachments/...`
 * route, which an `<img>` or a download link can point at. In the phone build
 * there is no such route the page can address — the Worker answers fetches on
 * the main thread, but an `<img>` will not go through the patched `fetch` — so
 * the bytes are fetched into a blob URL instead.
 *
 * The same applies when an access passphrase is set: an <img> cannot send the
 * token header, so the bytes are fetched with it and shown from a blob URL.
 *
 * Returns undefined while fetching; callers render the chip without a preview
 * until it arrives.
 */
export function useAttachmentUrl(characterId: string, attachment: ChatAttachment): string | undefined {
  const [blobUrl, setBlobUrl] = useState<string>()
  const id = attachment.id

  useEffect(() => {
    if (!isPhoneBuild() && !readAccessToken())
      return
    let cancelled = false
    let created: string | undefined
    void fetchAttachmentBlob(characterId, attachment)
      .then((url) => {
        created = url
        if (cancelled) {
          URL.revokeObjectURL(url)
          return
        }
        setBlobUrl(url)
      })
      .catch(() => {
        // A missing file simply has no preview; the chip still shows the name.
      })
    return () => {
      cancelled = true
      if (created)
        URL.revokeObjectURL(created)
    }
    // `attachment` is re-created by each fetch of the transcript; the id is
    // what actually identifies the file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [characterId, id])

  return isPhoneBuild() || readAccessToken() ? blobUrl : undefined
}
