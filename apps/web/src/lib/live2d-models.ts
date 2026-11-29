/**
 * Live2D models shipped with the app.
 *
 * Each entry points at a Cubism 4 `.model3.json`. Adding a model is one line
 * here plus dropping its folder under `public/live2d/` — nothing else in the
 * renderer needs to change.
 *
 * How a model is framed on the phone screen.
 *
 * `height` is how tall her drawn figure should be, as a fraction of screen
 * height; `feet` is where the bottom of that figure lands, also as a fraction
 * of screen height. Measured against the *drawn* subject rather than the canvas,
 * so models with large transparent margins still end up at the same visual
 * size. Height (not width) is the shared dimension: a bust and a full-body
 * sheet both fill the same vertical band, and the wider one simply runs off the
 * sides.
 *
 * `zoom` is an optional extra multiplier for models whose drawn subject includes
 * a lot of scene — 阮梅 is framed by rocks and branches, so matching her *box*
 * height to the screen would shrink the person herself.
 */
export interface Live2DFraming {
  height: number
  feet: number
  zoom?: number
  /** Extra horizontal nudge, as a fraction of screen width. */
  offsetX?: number
}

export interface Live2DModelOption {
  id: string
  /** Shown in the picker. */
  label: string
  /** Public path to the .model3.json entry. */
  url: string
  framing: Live2DFraming
}

export const LIVE2D_MODELS: readonly Live2DModelOption[] = [
  {
    id: 'haru',
    label: 'Haru（示例）',
    url: '/live2d/haru/haru_greeter_t05.model3.json',
    framing: { height: 0.84, feet: 1.08 },
  },
  {
    id: 'sparkle',
    label: '花火',
    url: '/live2d/sparkle/Sparkle.model3.json',
    framing: { height: 0.84, feet: 1.08 },
  },
  {
    id: 'jingliu',
    label: '镜流',
    url: '/live2d/jingliu/镜流.model3.json',
    framing: { height: 0.84, feet: 1.08 },
  },
  {
    id: 'ruanmei',
    label: '阮梅',
    url: '/live2d/ruanmei/1208阮梅1-12.20 - 动画.model3.json',
    // Framed inside a rock-and-branch scene, so matching the drawn box to the
    // screen height leaves her small. Zoomed in so the artwork reads up close,
    // nudged right so her full body — including the leg on the left — clears
    // the frame instead of being cropped at the knee.
    framing: { height: 0.84, feet: 0.98, zoom: 1.3, offsetX: 0.14 },
  },
  {
    id: 'march7',
    label: '三月七',
    url: '/live2d/march7/march 7th.model3.json',
    // Taller canvas than the others; her eyes land just under the chips.
    framing: { height: 0.84, feet: 1.08 },
  },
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
