import { create } from 'zustand'

import type { CharacterAssetView, EmotionName } from '@aigirl/shared'

import { MAI_CHARACTER } from '@aigirl/shared'

import { localAssetStore } from '../lib/assets'

type AssetMap = Partial<Record<EmotionName, CharacterAssetView>>

interface AssetState {
  assets: AssetMap
  loading: boolean
  error: string | null
  load: () => Promise<void>
  upload: (emotion: EmotionName, file: File) => Promise<void>
  remove: (emotion: EmotionName) => Promise<void>
  clear: () => Promise<void>
}

function revokeAsset(asset: CharacterAssetView | undefined) {
  if (asset)
    URL.revokeObjectURL(asset.url)
}

function revokeAll(assets: AssetMap) {
  Object.values(assets).forEach(revokeAsset)
}

export function resolveAsset(assets: AssetMap, emotion: EmotionName): CharacterAssetView | undefined {
  return assets[emotion] ?? assets.neutral
}

export const useAssetStore = create<AssetState>((set, get) => ({
  assets: {},
  loading: false,
  error: null,
  async load() {
    set({ loading: true, error: null })
    try {
      const records = await localAssetStore.list(MAI_CHARACTER.id)
      const next: AssetMap = {}
      for (const record of records) {
        next[record.emotion] = {
          emotion: record.emotion,
          url: URL.createObjectURL(record.blob),
          fileName: record.fileName,
          updatedAt: record.updatedAt,
        }
      }
      revokeAll(get().assets)
      set({ assets: next, loading: false })
    }
    catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : '读取立绘失败。',
      })
    }
  },
  async upload(emotion, file) {
    set({ error: null })
    try {
      await localAssetStore.put({
        characterId: MAI_CHARACTER.id,
        emotion,
        blob: file,
        fileName: file.name,
        updatedAt: Date.now(),
      })
      await get().load()
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '保存立绘失败。'
      set({ error: message })
      throw error
    }
  },
  async remove(emotion) {
    set({ error: null })
    try {
      await localAssetStore.delete(MAI_CHARACTER.id, emotion)
      const current = get().assets[emotion]
      revokeAsset(current)
      set(state => {
        const next = { ...state.assets }
        delete next[emotion]
        return { assets: next }
      })
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '删除立绘失败。'
      set({ error: message })
      throw error
    }
  },
  async clear() {
    set({ error: null })
    try {
      await localAssetStore.clear(MAI_CHARACTER.id)
      revokeAll(get().assets)
      set({ assets: {} })
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '清空立绘失败。'
      set({ error: message })
      throw error
    }
  },
}))
