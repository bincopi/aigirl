import { accessTokenHeaders } from './access-token'
import { characterHeaders } from './active-character'

/** Headers every API request carries: which character, plus the access passphrase if set. */
export function apiHeaders(extra: Record<string, string> = {}): Record<string, string> {
  let sharedProfile = false
  try {
    const raw = localStorage.getItem('aigirl:settings')
    const parsed = raw ? JSON.parse(raw) as { state?: { sharedProfileEnabled?: boolean } } : null
    sharedProfile = parsed?.state?.sharedProfileEnabled === true
  }
  catch { /* default off */ }
  return {
    ...extra,
    ...characterHeaders(),
    ...accessTokenHeaders(),
    ...(sharedProfile ? { 'X-Shared-Profile': '1' } : {}),
  }
}
