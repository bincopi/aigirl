/**
 * Split a reply into speakable chunks.
 *
 * Shared by the browser voice and the server voice so both read the same text
 * with the same pauses. Markup and emoji are stripped first: they are display
 * decoration, and a synthesizer reading "star" aloud is worse than silence.
 *
 * Chunks stay short on purpose. The server voice starts playing the first one
 * while the rest are still being generated, so a long first chunk delays the
 * whole reply.
 */
const MAX_CHUNK_LENGTH = 180

/**
 * WeChat-style sticker labels such as `[裂开]`, `[旺柴]` or their fullwidth
 * forms `【裂开】`.
 *
 * They are text on purpose (that is how they appear in a chat export), but a
 * synthesizer would read the characters inside the brackets aloud, so they are
 * removed before the sentence split. Both bracket pairs are stripped: the card
 * prompt shows the fullwidth form while chat exports use the ASCII one, and a
 * reply may arrive in either.
 */
const STICKER_LABEL = /\[[^\]\n]{1,6}\]|【[^】\n]{1,6}】/gu

export function splitForSpeech(text: string): string[] {
  const cleaned = text
    .replace(STICKER_LABEL, '')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]/gu, '')
    .replace(/[*_`#>~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned)
    return []

  // A chunk made only of punctuation — a lone "……" is common in her replies —
  // synthesizes to zero bytes, and a zero-byte clip fails to load and play.
  // Only chunks that contain a letter or digit are worth requesting.
  const speakable = (part: string) => /[\p{L}\p{N}]/u.test(part)

  const sentences = cleaned
    .split(/(?<=[。！？!?…；;])\s*/u)
    .map(part => part.trim())
    .filter(part => part.length > 0 && speakable(part))

  const chunks: string[] = []
  for (const sentence of sentences) {
    if (sentence.length <= MAX_CHUNK_LENGTH) {
      chunks.push(sentence)
      continue
    }

    // A sentence longer than the limit is cut at the last natural pause before
    // it, not mid-clause; a hard cut at the limit is the fallback.
    let rest = sentence
    while (rest.length > MAX_CHUNK_LENGTH) {
      const cut = Math.max(
        rest.lastIndexOf('，', MAX_CHUNK_LENGTH),
        rest.lastIndexOf(',', MAX_CHUNK_LENGTH),
        rest.lastIndexOf('、', MAX_CHUNK_LENGTH),
        rest.lastIndexOf(' ', MAX_CHUNK_LENGTH),
      )
      const index = cut > 40 ? cut + 1 : MAX_CHUNK_LENGTH
      const head = rest.slice(0, index).trim()
      if (speakable(head))
        chunks.push(head)
      rest = rest.slice(index).trim()
    }
    if (rest && speakable(rest))
      chunks.push(rest)
  }

  return chunks
}
