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
  setAutoSpeak: (value: boolean) => void
  setVoiceURI: (value: string) => void
  setRate: (value: number) => void
  setPitch: (value: number) => void
  setModelOverride: (value: string) => void
  setTemperature: (value: number) => void
  setUserName: (value: string) => void
  setAutoCompact: (value: boolean) => void
  setLive2dModel: (value: string) => void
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
      }),
    },
  ),
)
