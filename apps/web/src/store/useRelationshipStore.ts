import { create } from 'zustand'

import type { RelationshipSnapshot } from '@aigirl/shared'

import { fetchRelationship } from '../lib/api'

interface RelationshipState {
  snapshot: RelationshipSnapshot | null
  loading: boolean
  error: string | null
  load: () => Promise<void>
}

export const useRelationshipStore = create<RelationshipState>((set) => ({
  snapshot: null,
  loading: false,
  error: null,
  async load() {
    set({ loading: true, error: null })
    try {
      set({ snapshot: await fetchRelationship(), loading: false })
    }
    catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : '加载关系状态失败。',
      })
    }
  },
}))
