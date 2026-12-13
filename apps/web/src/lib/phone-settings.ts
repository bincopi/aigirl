/**
 * Model settings, stored where the phone can read them back into the server.
 *
 * In the browser these live in `.env` on the desktop and the page never sees
 * them. In the phone build the server runs inside this same app, so the user
 * edits them here and they are handed to the Worker at boot.
 *
 * Deliberately a plain object, not a store: it is read once at startup and
 * written from the settings panel. Values use the `.env` names so the same
 * schema (`parseAppConfig`) validates both paths.
 */

const STORAGE_KEY = 'aigirl:phone-settings:v1'

export interface PhoneSettings {
  OPENAI_API_KEY: string
  OPENAI_BASE_URL: string
  OPENAI_MODEL: string
  CHARACTER_ID: string
  /** Optional third-party speech: OpenAI-compatible `/audio/speech`. */
  TTS_HTTP_URL: string
  TTS_HTTP_KEY: string
  TTS_HTTP_MODEL: string
  TTS_HTTP_VOICES: string
}

const DEFAULTS: PhoneSettings = {
  OPENAI_API_KEY: '',
  OPENAI_BASE_URL: 'https://api.openai.com/v1',
  OPENAI_MODEL: 'gpt-4o-mini',
  CHARACTER_ID: 'mai',
  TTS_HTTP_URL: '',
  TTS_HTTP_KEY: '',
  TTS_HTTP_MODEL: '',
  TTS_HTTP_VOICES: '',
}

export function readPhoneSettings(): PhoneSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw)
      return { ...DEFAULTS }
    const parsed = JSON.parse(raw) as Partial<PhoneSettings>
    return {
      OPENAI_API_KEY: typeof parsed.OPENAI_API_KEY === 'string' ? parsed.OPENAI_API_KEY : DEFAULTS.OPENAI_API_KEY,
      OPENAI_BASE_URL: typeof parsed.OPENAI_BASE_URL === 'string' && parsed.OPENAI_BASE_URL ? parsed.OPENAI_BASE_URL : DEFAULTS.OPENAI_BASE_URL,
      OPENAI_MODEL: typeof parsed.OPENAI_MODEL === 'string' && parsed.OPENAI_MODEL ? parsed.OPENAI_MODEL : DEFAULTS.OPENAI_MODEL,
      CHARACTER_ID: typeof parsed.CHARACTER_ID === 'string' && parsed.CHARACTER_ID ? parsed.CHARACTER_ID : DEFAULTS.CHARACTER_ID,
      TTS_HTTP_URL: typeof parsed.TTS_HTTP_URL === 'string' ? parsed.TTS_HTTP_URL : DEFAULTS.TTS_HTTP_URL,
      TTS_HTTP_KEY: typeof parsed.TTS_HTTP_KEY === 'string' ? parsed.TTS_HTTP_KEY : DEFAULTS.TTS_HTTP_KEY,
      TTS_HTTP_MODEL: typeof parsed.TTS_HTTP_MODEL === 'string' ? parsed.TTS_HTTP_MODEL : DEFAULTS.TTS_HTTP_MODEL,
      TTS_HTTP_VOICES: typeof parsed.TTS_HTTP_VOICES === 'string' ? parsed.TTS_HTTP_VOICES : DEFAULTS.TTS_HTTP_VOICES,
    }
  }
  catch {
    return { ...DEFAULTS }
  }
}

export function writePhoneSettings(settings: Partial<PhoneSettings>): PhoneSettings {
  const merged = { ...readPhoneSettings(), ...settings }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged))
  }
  catch {
    // Private mode: the values still apply for this load.
  }
  return merged
}

export function hasPhoneModel(settings: PhoneSettings): boolean {
  return settings.OPENAI_API_KEY.trim().length > 0
}
