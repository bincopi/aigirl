/**
 * Portable byte helpers.
 *
 * The server used Node's `Buffer` in three places. `Buffer` does not exist in
 * a Web Worker, and pulling `node:buffer` into the worker bundle would defeat
 * the point of the port, so the two operations the app actually needs live
 * here: base64 and UTF-8 text.
 */

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/**
 * Base64 of a byte array.
 *
 * `btoa(String.fromCharCode(...bytes))` overflows the call stack on large
 * files (a 12 MB attachment is over 12 million arguments), so this walks the
 * bytes in chunks. Works in a Worker where `btoa` exists; falls back to a
 * manual encoder if it does not.
 */
export function toBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    const chunks: string[] = []
    const CHUNK = 0x8000
    for (let offset = 0; offset < bytes.length; offset += CHUNK)
      chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + CHUNK)))
    return btoa(chunks.join(''))
  }

  let output = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!
    const second = bytes[index + 1]
    const third = bytes[index + 2]
    const triplet = (first << 16) | ((second ?? 0) << 8) | (third ?? 0)
    output += BASE64_ALPHABET[(triplet >> 18) & 63]
    output += BASE64_ALPHABET[(triplet >> 12) & 63]
    output += second === undefined ? '=' : BASE64_ALPHABET[(triplet >> 6) & 63]
    output += third === undefined ? '=' : BASE64_ALPHABET[triplet & 63]
  }
  return output
}

/** UTF-8 decoding without `Buffer`, with NULs removed as the text reader needs. */
export function toText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes).replaceAll('\u0000', '')
}

/** Base64 decoding without Buffer, for backup attachment restore. */
export function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1)
    bytes[index] = binary.charCodeAt(index)
  return bytes
}
