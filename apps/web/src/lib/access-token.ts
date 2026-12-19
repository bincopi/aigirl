/**
 * Passphrase for a desktop server exposed beyond loopback.
 *
 * It is sent as a header on API requests, never in a URL. The browser/App
 * stores it locally; the phone's in-app Worker does not need one.
 */
const STORAGE_KEY = 'aigirl:access-token:v1'
export const ACCESS_TOKEN_HEADER = 'X-Aigirl-Access-Token'

export function readAccessToken(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? ''
  }
  catch {
    return ''
  }
}

export function writeAccessToken(token: string): void {
  try {
    const trimmed = token.trim()
    if (trimmed)
      localStorage.setItem(STORAGE_KEY, trimmed)
    else
      localStorage.removeItem(STORAGE_KEY)
  }
  catch {
    // Private mode: requests in this page load will simply stay unauthenticated.
  }
}

export function accessTokenHeaders(): Record<string, string> {
  const token = readAccessToken()
  return token ? { [ACCESS_TOKEN_HEADER]: token } : {}
}
