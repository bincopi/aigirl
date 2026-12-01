import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

interface SettingsState {
  autoSpeak: boolean
  voiceURI: string
  rate: number
  pitch: number
  modelOverride: string
  temperature: number
  userName: string
  autoCompact: boolean
  live2dModel: string
  /**
   * Where the voice comes from.
   *
   * `server` gives a consistent voice on every device and is the default once
   * the server advertises it; `browser` keeps the old OS voice as an explicit
   * choice and as the automatic fallback when the server cannot synthesize.
   */
  speechEngine: 'server' | 'browser'
  /**
   * Server voice per character id; a missing entry means "the server's default
   * voice for this character".
   */
  serverVoices: Record<string, string>
  setAutoSpeak: (value: boolean) => void
  setVoiceURI: (value: string) => void
  setRate: (value: number) => void
  setPitch: (value: number) => void
  setModelOverride: (value: string) => void
  setTemperature: (value: number) => void
  setUserName: (value: string) => void
  setAutoCompact: (value: boolean) => void
  setLive2dModel: (value: string) => void
  setSpeechEngine: (value: 'server' | 'browser') => void
  setServerVoice: (characterId: string, value: string) => void
  reset: () => void
}

const defaults = {
  autoSpeak: true,
  voiceURI: '',
  rate: 1,
  pitch: 1,
  modelOverride: '',
  temperature: 0.85,
  userName: '',
  autoCompact: true,
  live2dModel: 'haru',
  speechEngine: 'server' as const,
  serverVoices: {},
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    set => ({
      ...defaults,
      setAutoSpeak: value => set({ autoSpeak: value }),
      setVoiceURI: value => set({ voiceURI: value }),
      setRate: value => set({ rate: value }),
      setPitch: value => set({ pitch: value }),
      setModelOverride: value => set({ modelOverride: value }),
      setTemperature: value => set({ temperature: value }),
      setUserName: value => set({ userName: value }),
      setAutoCompact: value => set({ autoCompact: value }),
      setLive2dModel: value => set({ live2dModel: value }),
      setSpeechEngine: value => set({ speechEngine: value }),
      setServerVoice: (characterId, value) => set(state => ({
        serverVoices: value
          ? { ...state.serverVoices, [characterId]: value }
          : Object.fromEntries(Object.entries(state.serverVoices).filter(([id]) => id !== characterId)),
      })),
      reset: () => set(defaults),
    }),
    {
      name: 'aigirl:settings',
      storage: createJSONStorage(() => localStorage),
      partialize: state => ({
        autoSpeak: state.autoSpeak,
        voiceURI: state.voiceURI,
        rate: state.rate,
        pitch: state.pitch,
        modelOverride: state.modelOverride,
        temperature: state.temperature,
        userName: state.userName,
        autoCompact: state.autoCompact,
        live2dModel: state.live2dModel,
        speechEngine: state.speechEngine,
        serverVoices: state.serverVoices,
      }),
    },
  ),
)
