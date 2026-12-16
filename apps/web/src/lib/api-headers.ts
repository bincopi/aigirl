import { accessTokenHeaders } from './access-token'
import { characterHeaders } from './active-character'

/** Headers every API request carries: which character, plus the access passphrase if set. */
export function apiHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...extra,
    ...characterHeaders(),
    ...accessTokenHeaders(),
  }
}
