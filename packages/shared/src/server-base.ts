/**
 * Validation for a user-supplied server origin.
 *
 * The Android shell has to be told where the server is, and that value is
 * typed by hand on a phone. It is used as the prefix of every request URL, so
 * the rules are deliberately strict: an origin and nothing else.
 *
 * Kept here, free of `localStorage` and `import.meta.env`, so it can be tested
 * on its own.
 */

/**
 * Reduce a value to an origin, or report that it cannot be used.
 *
 * Returns `''` for an empty input (meaning "no base, use relative paths"),
 * the normalized `scheme://host[:port]` for a valid origin, and `null` for
 * anything that is not an origin.
 *
 * Rejected rather than cleaned up: a value with a path would otherwise turn
 * into `https://example.com/evil//api/v1/chat`, credentials would leak into
 * every request, and a `javascript:` URL would be handed straight to `fetch`.
 */
export function normalizeServerBase(raw: string | null | undefined): string | null {
  const value = raw?.trim()
  if (!value)
    return ''

  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    return null
  // A path, query, fragment or credentials mean this is not an origin.
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash || url.username || url.password)
    return null

  return url.origin
}

/**
 * Join a base origin and a same-origin path.
 *
 * An empty base returns the path unchanged, which is what a browser wants.
 */
export function joinServerBase(base: string, path: string): string {
  if (!base)
    return path
  return base + (path.startsWith('/') ? path : `/${path}`)
}
