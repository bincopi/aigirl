/**
 * The chat background the user picked, kept in localStorage.
 *
 * A CSS `background-image` cannot point at a `File`, and the app has no server
 * route for user artwork (and on the phone no page-addressable route at all),
 * so the picked image is stored as a data URL. It travels with the same
 * localStorage as the rest of the settings, which means it survives reopening
 * the app and works identically on the laptop and in the APK.
 *
 * Size is the whole reason this file exists. A phone screenshot is 2–6 MB and
 * base64 grows it by a third; Safari/WebKit-style quotas and some Android
 * WebView configurations refuse that, and a `QuotaExceededError` thrown from
 * inside zustand's persist middleware would leave settings half-written. The
 * image is therefore downscaled to the stage's own resolution before it is
 * stored — the stage is never wider than a phone's 1080 px, so the extra
 * pixels cost bytes and buy nothing.
 */

/** Longest edge kept after downscaling. Two phone widths, so 2x screens stay sharp. */
const MAX_EDGE = 1440
/** Rejected before decoding: a 20 MB photo is a mistake, not a background. */
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024
/** Target output size. Well under any localStorage quota together with the rest. */
const QUALITY = 0.82

export class BackgroundImageError extends Error {}

/**
 * Read a picked file into a data URL that is safe to persist.
 *
 * Throws `BackgroundImageError` with a message meant for the UI, which is why
 * the failure modes are spelled out here rather than surfacing as a generic
 * "could not read file".
 */
export async function toStoredBackground(file: File): Promise<string> {
  if (!file.type.startsWith('image/'))
    throw new BackgroundImageError('这不是图片文件。')
  if (file.size > MAX_SOURCE_BYTES)
    throw new BackgroundImageError('图片太大了，请换一张 20 MB 以内的。')

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  }
  catch {
    // HEIC on a browser without the codec, a truncated download, …
    throw new BackgroundImageError('这张图片没法解码，换一张 JPG 或 PNG 试试。')
  }

  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context)
      throw new BackgroundImageError('这个浏览器没法处理图片。')
    context.drawImage(bitmap, 0, 0, width, height)

    // JPEG keeps photos small; it drops transparency, but a chat background is
    // an opaque layer anyway — the stage's glow draws on top of it, not through.
    const dataUrl = canvas.toDataURL('image/jpeg', QUALITY)
    if (dataUrl === 'data:,')
      throw new BackgroundImageError('这张图片没法转换成背景，换一张试试。')
    return dataUrl
  }
  finally {
    bitmap.close()
  }
}
