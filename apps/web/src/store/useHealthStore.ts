import { create } from 'zustand'

import type { HealthResponse } from '@aigirl/shared'

import { fetchHealth } from '../lib/api'

interface HealthState {
  health: HealthResponse | null
  loading: boolean
  error: string | null
  load: () => Promise<void>
}

export const useHealthStore = create<HealthState>((set) => ({
  health: null,
  loading: false,
  error: null,
  async load() {
    set({ loading: true, error: null })
    try {
      set({ health: await fetchHealth(), loading: false })
    }
    catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : '无法连接服务端。',
      })
    }
  },
}))
