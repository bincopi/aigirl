/**
 * Client-side capability probes.
 *
 * These cannot be reported by the server: whether Live2D runs depends on the
 * browser's WebGL support and whether the Cubism core script loaded, not on
 * anything the API knows. The settings UI uses this so it shows "可用" when the
 * stage is actually rendering instead of a hardcoded server flag.
 */
export function detectWebgl(): boolean {
  if (typeof document === 'undefined')
    return false
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    return Boolean(gl)
  }
  catch {
    return false
  }
}

export function hasCubismCore(): boolean {
  return typeof window !== 'undefined'
    && Boolean((window as Window & { Live2DCubismCore?: unknown }).Live2DCubismCore)
}
