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
   * The user's chat background, as a data URL; empty means the built-in stage.
   * Downscaled before it gets here — see `lib/chat-background.ts`.
   */
  chatBackground: string
  /**
   * How strongly the background shows. The default keeps her readable against
   * it; 0 hides the image and leaves the built-in stage.
   */
  backgroundOpacity: number
  /**
   * Whether the Live2D figure is drawn over the stage. Off leaves the room,
   * the chat and the background alone — the way to actually see a picked photo
   * of a scene rather than a person standing in front of it.
   */
  showCharacter: boolean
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
  /** Send voice-input text immediately instead of leaving it editable. */
  voiceAutoSend: boolean
  proactiveEnabled: boolean
  proactiveDailyCap: number
  proactiveQuietStart: number
  proactiveQuietEnd: number
  proactiveTypes: { followup: boolean, life: boolean, date: boolean }
  live2dModels: Record<string, string>
  sharedProfileEnabled: boolean
  userTimezone: string
  onboardingDone: boolean
  setAutoSpeak: (value: boolean) => void
  setVoiceURI: (value: string) => void
  setRate: (value: number) => void
  setPitch: (value: number) => void
  setModelOverride: (value: string) => void
  setTemperature: (value: number) => void
  setUserName: (value: string) => void
  setAutoCompact: (value: boolean) => void
  setLive2dModel: (value: string) => void
  setChatBackground: (value: string) => void
  setBackgroundOpacity: (value: number) => void
  setShowCharacter: (value: boolean) => void
  setSpeechEngine: (value: 'server' | 'browser') => void
  setServerVoice: (characterId: string, value: string) => void
  setVoiceAutoSend: (value: boolean) => void
  setProactive: (patch: Partial<{
    proactiveEnabled: boolean
    proactiveDailyCap: number
    proactiveQuietStart: number
    proactiveQuietEnd: number
    proactiveTypes: { followup: boolean, life: boolean, date: boolean }
  }>) => void
  setLive2dModelFor: (characterId: string, value: string) => void
  setSharedProfileEnabled: (value: boolean) => void
  setUserTimezone: (value: string) => void
  setOnboardingDone: (value: boolean) => void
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
  chatBackground: '',
  backgroundOpacity: 0.55,
  showCharacter: true,
  speechEngine: 'server' as const,
  serverVoices: {},
  voiceAutoSend: false,
  proactiveEnabled: true,
  proactiveDailyCap: 2,
  proactiveQuietStart: 23,
  proactiveQuietEnd: 8,
  proactiveTypes: { followup: true, life: true, date: true },
  live2dModels: {},
  sharedProfileEnabled: false,
  userTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'Asia/Shanghai',
  onboardingDone: false,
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
      setChatBackground: value => set({ chatBackground: value }),
      setBackgroundOpacity: value => set({ backgroundOpacity: Math.min(1, Math.max(0, value)) }),
      setShowCharacter: value => set({ showCharacter: value }),
      setSpeechEngine: value => set({ speechEngine: value }),
      setServerVoice: (characterId, value) => set(state => ({
        serverVoices: value
          ? { ...state.serverVoices, [characterId]: value }
          : Object.fromEntries(Object.entries(state.serverVoices).filter(([id]) => id !== characterId)),
      })),
      setVoiceAutoSend: value => set({ voiceAutoSend: value }),
      setProactive: patch => set(patch),
      setLive2dModelFor: (characterId, value) => set(state => ({
        live2dModels: value
          ? { ...state.live2dModels, [characterId]: value }
          : Object.fromEntries(Object.entries(state.live2dModels).filter(([id]) => id !== characterId)),
      })),
      setSharedProfileEnabled: value => set({ sharedProfileEnabled: value }),
      setUserTimezone: value => set({ userTimezone: value }),
      setOnboardingDone: value => set({ onboardingDone: value }),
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
        chatBackground: state.chatBackground,
        backgroundOpacity: state.backgroundOpacity,
        showCharacter: state.showCharacter,
        speechEngine: state.speechEngine,
        serverVoices: state.serverVoices,
        voiceAutoSend: state.voiceAutoSend,
        proactiveEnabled: state.proactiveEnabled,
        proactiveDailyCap: state.proactiveDailyCap,
        proactiveQuietStart: state.proactiveQuietStart,
        proactiveQuietEnd: state.proactiveQuietEnd,
        proactiveTypes: state.proactiveTypes,
        live2dModels: state.live2dModels,
        sharedProfileEnabled: state.sharedProfileEnabled,
        userTimezone: state.userTimezone,
        onboardingDone: state.onboardingDone,
      }),
    },
  ),
)
