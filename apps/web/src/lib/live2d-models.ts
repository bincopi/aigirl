/**
 * Live2D models shipped with the app.
 *
 * Each entry points at a Cubism 4 `.model3.json`. Adding a model is one line
 * here plus dropping its folder under `public/live2d/` — nothing else in the
 * renderer needs to change.
 */
export interface Live2DModelOption {
  id: string
  /** Shown in the picker. */
  label: string
  /** Public path to the .model3.json entry. */
  url: string
}

export const LIVE2D_MODELS: readonly Live2DModelOption[] = [
  { id: 'haru', label: 'Haru（示例）', url: '/live2d/haru/haru_greeter_t05.model3.json' },
  { id: 'sparkle', label: '花火', url: '/live2d/sparkle/Sparkle.model3.json' },
  { id: 'jingliu', label: '镜流', url: '/live2d/jingliu/镜流.model3.json' },
  { id: 'ruanmei', label: '阮梅', url: '/live2d/ruanmei/1208阮梅1-12.20 - 动画.model3.json' },
  { id: 'march7', label: '三月七', url: '/live2d/march7/march 7th.model3.json' },
]

export const DEFAULT_LIVE2D_MODEL = LIVE2D_MODELS[0] as Live2DModelOption

export function findLive2DModel(id: string | null | undefined): Live2DModelOption {
  return LIVE2D_MODELS.find(model => model.id === id) ?? DEFAULT_LIVE2D_MODEL
}

/**
 * Which models actually exist on disk right now.
 *
 * The extra models are git-ignored (they are tens of MB each and licensed
 * individually), so a fresh clone has only the bundled example. Probing once at
 * startup keeps the picker from listing entries that would 404.
 */
export async function detectAvailableModels(): Promise<Live2DModelOption[]> {
  const checks = await Promise.all(LIVE2D_MODELS.map(async (model) => {
    try {
      const response = await fetch(model.url, { method: 'HEAD' })
      return response.ok ? model : null
    }
    catch {
      return null
    }
  }))
  const available = checks.filter((model): model is Live2DModelOption => model !== null)
  return available.length > 0 ? available : [DEFAULT_LIVE2D_MODEL]
}
