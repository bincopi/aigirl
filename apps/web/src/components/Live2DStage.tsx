import { useEffect, useRef } from 'react'

import type { EmotionName } from '@aigirl/shared'
import type { Live2DModel as Live2DModelType } from 'pixi-live2d-display/cubism4'
import type { Application } from 'pixi.js'

let live2DModulePromise: Promise<typeof import('pixi-live2d-display/cubism4')> | null = null
function loadLive2DModule() {
  live2DModulePromise ??= import('pixi-live2d-display/cubism4')
  return live2DModulePromise
}

type PixiModule = typeof import('pixi.js')

// Pixi is ~500 kB. Loading it through a dynamic import keeps it out of the
// initial bundle and out of the entry's modulepreload list, so the chat panel
// is interactive before the renderer arrives.
let pixiModulePromise: Promise<PixiModule> | null = null

function loadPixiModule() {
  pixiModulePromise ??= import('pixi.js')
  return pixiModulePromise
}

interface Live2DStageProps {
  /** Public path to the `.model3.json` entry; changing it reloads the model. */
  modelUrl: string
  /** How this particular model is framed on the phone screen. */
  framing: { zoom: number, offsetY: number }
  emotion: EmotionName
  speaking: boolean
  onReady?: () => void
  onError?: () => void
}

interface CubismCoreModel {
  getParameterIndex: (id: string) => number
  addParameterValueById: (id: string, value: number, weight?: number) => void
}

const EMOTION_PARAMETERS: Record<EmotionName, Record<string, number>> = {
  neutral: {},
  happy: {
    ParamEyeLOpen: -0.6,
    ParamEyeROpen: -0.6,
    ParamTere: 0.4,
    ParamAngleZ: -3,
  },
  sad: {
    ParamEyeLOpen: -0.25,
    ParamEyeROpen: -0.25,
    ParamMouthForm: -1.4,
    ParamAngleY: -5,
  },
  angry: {
    ParamEyeLOpen: -0.45,
    ParamEyeROpen: -0.45,
    ParamMouthForm: -1.4,
    ParamAngleZ: 4,
  },
  think: {
    ParamEyeLOpen: -0.15,
    ParamEyeROpen: -0.15,
    ParamEyeBallX: 0.6,
    ParamAngleZ: -7,
    ParamMouthForm: -1,
  },
  surprised: {
    ParamEyeLOpen: 0.6,
    ParamEyeROpen: 0.6,
    ParamMouthOpenY: 0.3,
    ParamMouthForm: -0.6,
    ParamAngleY: 4,
  },
  awkward: {
    ParamTere: 0.9,
    ParamEyeLOpen: -0.45,
    ParamEyeROpen: -0.45,
    ParamEyeBallX: -0.5,
    ParamAngleZ: -5,
    ParamMouthForm: -0.3,
  },
  question: {
    ParamEyeLOpen: -0.1,
    ParamEyeROpen: -0.1,
    ParamEyeBallX: 0.35,
    ParamAngleZ: 4,
    ParamMouthForm: -0.2,
  },
  curious: {
    ParamEyeLOpen: -0.15,
    ParamEyeROpen: -0.15,
    ParamEyeBallX: -0.35,
    ParamAngleZ: 5,
    ParamTere: 0.15,
    ParamMouthForm: -0.1,
  },
}

const EMOTION_PARAMETER_IDS = Array.from(
  new Set(Object.values(EMOTION_PARAMETERS).flatMap(parameters => Object.keys(parameters))),
)

export function Live2DStage({
  modelUrl,
  framing,
  emotion,
  speaking,
  onReady,
  onError,
}: Live2DStageProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const emotionRef = useRef(emotion)
  const speakingRef = useRef(speaking)
  const onReadyRef = useRef(onReady)
  const onErrorRef = useRef(onError)

  useEffect(() => {
    emotionRef.current = emotion
  }, [emotion])

  useEffect(() => {
    speakingRef.current = speaking
  }, [speaking])

  useEffect(() => {
    onReadyRef.current = onReady
    onErrorRef.current = onError
  }, [onError, onReady])

  useEffect(() => {
    const container = containerRef.current
    if (!container)
      return

    let cancelled = false
    let model: Live2DModelType | null = null
    let app: Application | null = null
    let observer: ResizeObserver | null = null
    let beforeModelUpdate: (() => void) | null = null

    const start = async () => {
      const runtime = window as Window & { Live2DCubismCore?: unknown }
      if (!runtime.Live2DCubismCore) {
        console.error('[live2d] Cubism Core is not available')
        onErrorRef.current?.()
        return
      }

      let live2d: typeof import('pixi-live2d-display/cubism4')
      let pixi: PixiModule
      try {
        [live2d, pixi] = await Promise.all([loadLive2DModule(), loadPixiModule()])
      }
      catch (error) {
        console.error('[live2d] failed to initialize the Cubism runtime', error)
        onErrorRef.current?.()
        return
      }

      if (cancelled)
        return

      live2d.Live2DModel.registerTicker(pixi.Ticker)

      let application: import('pixi.js').Application
      try {
        application = new pixi.Application({
          backgroundAlpha: 0,
          antialias: true,
          autoDensity: true,
          resolution: Math.min(2, window.devicePixelRatio || 1),
          width: Math.max(1, container.clientWidth),
          height: Math.max(1, container.clientHeight),
        })
      }
      catch (error) {
        console.error('[live2d] failed to create the WebGL renderer', error)
        onErrorRef.current?.()
        return
      }
      app = application

      const view = application.view as HTMLCanvasElement
      view.style.display = 'block'
      view.style.width = '100%'
      view.style.height = '100%'
      container.appendChild(view)

      let loaded: Live2DModelType
      try {
        loaded = await live2d.Live2DModel.from(modelUrl, {
          autoInteract: false,
          autoUpdate: true,
        })
      }
      catch (error) {
        console.error('[live2d] failed to load model', error)
        onErrorRef.current?.()
        return
      }

      if (cancelled) {
        loaded.destroy({ texture: true, baseTexture: true })
        return
      }

      model = loaded
      model.anchor.set(0.5, 1)

      const core = model.internalModel.coreModel as unknown as CubismCoreModel
      const availableParameters = new Set<string>()

      for (const id of [...EMOTION_PARAMETER_IDS, 'ParamMouthOpenY']) {
        try {
          if (core.getParameterIndex(id) >= 0)
            availableParameters.add(id)
        }
        catch {
          // Parameter lookup varies between Cubism runtimes; skip unknown ids.
        }
      }

      const emotionValues = new Map<string, number>()
      let mouth = 0
      let mouthPhase = 0
      let lastFrame = performance.now()

      const layout = () => {
        if (!model || !app)
          return

        const width = Math.max(1, container.clientWidth)
        const height = Math.max(1, container.clientHeight)
        app.renderer.resize(width, height)

        const modelWidth = model.internalModel.width || model.width || 1
        /*
         * The canvas spans the whole phone screen, but only a band of it is
         * actually free: her name and mood sit at the top, the conversation at
         * the bottom. Canvas proportions differ enormously between models — the
         * Haru example is a tight bust (2400×4500) while 阮梅 is a full-body
         * sheet with a wide transparent margin (6944×7016) — so each model
         * carries its own framing instead of pretending one formula suits all.
         */
        const scale = (width * framing.zoom) / modelWidth
        model.scale.set(scale)
        model.position.set(width * 0.5, height * framing.offsetY)
      }

      beforeModelUpdate = () => {
        const now = performance.now()
        const delta = Math.min(64, Math.max(0, now - lastFrame))
        lastFrame = now

        const target = EMOTION_PARAMETERS[emotionRef.current]
        const emotionEase = 1 - Math.exp(-delta / 120)

        for (const id of EMOTION_PARAMETER_IDS) {
          const current = emotionValues.get(id) ?? 0
          const goal = target[id] ?? 0
          const next = current + (goal - current) * emotionEase
          emotionValues.set(id, next)

          if (availableParameters.has(id) && Math.abs(next) > 0.002)
            core.addParameterValueById(id, next)
        }

        if (speakingRef.current) {
          mouthPhase += delta
          const wave = Math.sin(mouthPhase / 70) * 0.5 + Math.sin(mouthPhase / 37) * 0.24
          const goal = 0.12 + Math.max(0, wave) * 0.45
          mouth += (goal - mouth) * (1 - Math.exp(-delta / 45))
        }
        else {
          mouth += (0 - mouth) * (1 - Math.exp(-delta / 70))
        }

        if (availableParameters.has('ParamMouthOpenY') && mouth > 0.004)
          core.addParameterValueById('ParamMouthOpenY', mouth)
      }

      model.internalModel.on('beforeModelUpdate', beforeModelUpdate)
      application.stage.addChild(model)

      layout()
      observer = new ResizeObserver(layout)
      observer.observe(container)
      onReadyRef.current?.()

      void model.motion('', 0).catch((error) => {
        console.warn('[live2d] idle motion unavailable', error)
      })
    }

    void start()

    return () => {
      cancelled = true
      observer?.disconnect()
      observer = null

      if (model && beforeModelUpdate)
        model.internalModel.off('beforeModelUpdate', beforeModelUpdate)

      beforeModelUpdate = null
      model = null

      if (app) {
        app.destroy(true, { children: true, texture: true, baseTexture: true })
        app = null
      }
    }
  }, [framing, modelUrl])

  return <div className="live2d-stage" ref={containerRef} aria-hidden="true" />
}
