import { useEffect, useState } from 'react'

import { getSpeechVoices, isSpeechSupported } from './tts'

export function useVoices() {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])

  useEffect(() => {
    const sync = () => setVoices(getSpeechVoices())
    sync()

    if (!isSpeechSupported())
      return

    window.speechSynthesis.addEventListener('voiceschanged', sync)
    return () => window.speechSynthesis.removeEventListener('voiceschanged', sync)
  }, [])

  return voices
}
