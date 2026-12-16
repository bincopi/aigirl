import { create } from 'zustand'

import type { MemoryEntry, MemoryInput, MemoryTemporalStatus } from '@aigirl/shared'

import {
  clearMemory,
  confirmMemory,
  correctMemory,
  createMemory,
  deleteMemory,
  fetchMemory,
  rejectMemory,
  setMemoryTemporalStatus,
} from '../lib/api'

interface MemoryState {
  entries: MemoryEntry[]
  loading: boolean
  error: string | null
  load: () => Promise<void>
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

export const useMemoryStore = create<MemoryState>((set) => ({
  entries: [],
  loading: false,
  error: null,
  async load() {
    set({ loading: true, error: null })
    try {
      set({ entries: await fetchMemory(), loading: false })
    }
    catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : '加载记忆失败。',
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
      set({ entries: await fetchMemory() })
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
      set({ entries: [] })
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '清空记忆失败。'
      set({ error: message })
      throw error
    }
  },
}))
