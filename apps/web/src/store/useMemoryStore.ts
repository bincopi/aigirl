import { create } from 'zustand'

import type { MemoryEntry, MemoryInput, MemoryTemporalStatus } from '@aigirl/shared'

import {
  clearMemory,
  confirmMemory,
  correctMemory,
  createMemory,
  deleteMemory,
  fetchMemoryPage,
  rejectMemory,
  setMemoryTemporalStatus,
} from '../lib/api'

interface MemoryState {
  entries: MemoryEntry[]
  total: number
  query: string
  loading: boolean
  error: string | null
  load: (query?: string) => Promise<void>
  loadMore: () => Promise<void>
  create: (input: MemoryInput) => Promise<void>
  confirm: (id: string) => Promise<void>
  reject: (id: string) => Promise<void>
  confirmMany: (ids: string[]) => Promise<void>
  rejectMany: (ids: string[]) => Promise<void>
  correct: (id: string, input: {
    description: string
    body: string
    reason?: string
    type?: MemoryEntry['type']
    level?: number
  }) => Promise<void>
  remove: (id: string) => Promise<void>
  setTemporalStatus: (id: string, status: MemoryTemporalStatus) => Promise<void>
  clear: () => Promise<void>
}

export const useMemoryStore = create<MemoryState>((set, get) => ({
  entries: [],
  total: 0,
  query: '',
  loading: false,
  error: null,
  async load(query = '') {
    set({ loading: true, error: null, query })
    try {
      const page = await fetchMemoryPage({ limit: 200, offset: 0, query })
      set({ entries: page.entries, total: page.total, loading: false })
    }
    catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : '加载记忆失败。',
      })
    }
  },
  async loadMore() {
    const { entries, total, query, loading } = get()
    if (loading || entries.length >= total)
      return
    set({ loading: true, error: null })
    try {
      const page = await fetchMemoryPage({ limit: 200, offset: entries.length, query })
      const known = new Set(entries.map(entry => entry.id))
      set({
        entries: [...entries, ...page.entries.filter(entry => !known.has(entry.id))],
        total: page.total,
        loading: false,
      })
    }
    catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : '加载更多记忆失败。',
      })
    }
  },
  async create(input) {
    set({ error: null })
    try {
      const entry = await createMemory(input)
      set(state => ({
        entries: [...state.entries.filter(item => item.id !== entry.id), entry],
      }))
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '保存记忆失败。'
      set({ error: message })
      throw error
    }
  },
  async confirm(id) {
    set({ error: null })
    try {
      const entry = await confirmMemory(id)
      set(state => ({
        entries: state.entries.map(item => item.id === id ? entry : item),
      }))
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '确认记忆失败。'
      set({ error: message })
      throw error
    }
  },
  async reject(id) {
    set({ error: null })
    try {
      await rejectMemory(id)
      set(state => ({
        entries: state.entries.filter(entry => entry.id !== id),
      }))
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '拒绝记忆失败。'
      set({ error: message })
      throw error
    }
  },
  async confirmMany(ids) {
    set({ error: null })
    try {
      for (const id of ids) {
        const entry = await confirmMemory(id)
        set(state => ({
          entries: state.entries.map(item => item.id === id ? entry : item),
        }))
      }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '批量确认失败。'
      set({ error: message })
      throw error
    }
  },
  async rejectMany(ids) {
    set({ error: null })
    try {
      for (const id of ids) {
        await rejectMemory(id)
        set(state => ({
          entries: state.entries.filter(entry => entry.id !== id),
        }))
      }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '批量拒绝失败。'
      set({ error: message })
      throw error
    }
  },
  async correct(id, input) {
    set({ error: null })
    try {
      await correctMemory(id, input)
      await get().load(get().query)
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '纠正记忆失败。'
      set({ error: message })
      throw error
    }
  },
  async remove(id) {
    set({ error: null })
    try {
      await deleteMemory(id)
      set(state => ({
        entries: state.entries.filter(entry => entry.id !== id),
      }))
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '删除记忆失败。'
      set({ error: message })
      throw error
    }
  },
  async setTemporalStatus(id, status) {
    set({ error: null })
    try {
      const entry = await setMemoryTemporalStatus(id, status)
      set(state => ({
        entries: state.entries.map(item => item.id === id ? entry : item),
      }))
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '更新时间状态失败。'
      set({ error: message })
      throw error
    }
  },
  async clear() {
    set({ error: null })
    try {
      await clearMemory()
      set({ entries: [], total: 0 })
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '清空记忆失败。'
      set({ error: message })
      throw error
    }
  },
}))
