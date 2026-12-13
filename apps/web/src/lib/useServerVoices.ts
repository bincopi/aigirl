import { useEffect, useState } from 'react'

import { fetchTtsVoices } from './speech-api'

import type { SpeechProviderId, SpeechVoice } from '@aigirl/shared'

export interface ServerVoiceState {
  voices: SpeechVoice[]
  defaultVoice: string | null
  /** Open string: a phone build may add a provider the client does not know. */
  provider: SpeechProviderId | null
  loading: boolean
  /**
   * Set when the server has no speech configured (or cannot be reached). The
   * callers use it to explain the fallback rather than showing an empty list.
   */
  unavailableReason: string | null
}

/**
 * Fetch the server's voice list once per page load.
 *
 * The list is what the *server* can actually synthesize, which is not the same
 * as what the browser offers: Edge carries only a handful of Chinese voices,
 * Azure carries dozens. Showing the server list when it exists keeps the
 * settings honest about what will be heard.
 */
export function useServerVoices(enabled: boolean): ServerVoiceState {
  const [state, setState] = useState<ServerVoiceState>({
    voices: [],
    defaultVoice: null,
    provider: null,
    loading: enabled,
    unavailableReason: null,
  })

  useEffect(() => {
    if (!enabled)
      return
    let cancelled = false
    const controller = new AbortController()

    void fetchTtsVoices(controller.signal)
      .then((response) => {
        if (cancelled)
          return
        setState({
          voices: response.voices,
          defaultVoice: response.defaultVoice,
          provider: response.activeProvider,
          loading: false,
          unavailableReason: null,
        })
      })
      .catch((error: unknown) => {
        if (cancelled)
          return
        setState(prev => ({
          ...prev,
          loading: false,
          unavailableReason: error instanceof Error ? error.message : '服务端语音不可用。',
        }))
      })

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [enabled])

  return state
}
