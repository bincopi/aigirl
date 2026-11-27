import Dexie, { type Table } from 'dexie'

import type { AssetStore, CharacterAsset, EmotionName } from '@aigirl/shared'

interface StoredCharacterAsset {
  id: string
  characterId: string
  emotion: EmotionName
  blob: Blob
  fileName: string
  updatedAt: number
}

class AigirlDatabase extends Dexie {
  assets!: Table<StoredCharacterAsset, string>

  constructor() {
    super('aigirl')
    this.version(1).stores({
      assets: 'id, characterId, emotion',
    })
  }
}

const database = new AigirlDatabase()

export const localAssetStore: AssetStore = {
  async list(characterId) {
    const assets = await database.assets.where('characterId').equals(characterId).toArray()
    return assets.map(asset => ({
      characterId: asset.characterId,
      emotion: asset.emotion,
      blob: asset.blob,
      fileName: asset.fileName,
      updatedAt: asset.updatedAt,
    } satisfies CharacterAsset))
  },

  async put(asset) {
    await database.assets.put({
      id: `${asset.characterId}:${asset.emotion}`,
      characterId: asset.characterId,
      emotion: asset.emotion,
      blob: asset.blob,
      fileName: asset.fileName,
      updatedAt: asset.updatedAt,
    })
  },

  async delete(characterId, emotion) {
    await database.assets.delete(`${characterId}:${emotion}`)
  },

  async clear(characterId) {
    await database.assets.where('characterId').equals(characterId).delete()
  },
}
