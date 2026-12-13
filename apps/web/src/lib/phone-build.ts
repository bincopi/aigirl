/**
 * Whether the page runs inside the Android shell that carries its own server.
 *
 * A build-time flag, not a runtime guess: the phone bundle and the laptop
 * bundle are different artifacts, and the phone one must start the Worker
 * before any request goes out. `VITE_PHONE` is set by the phone Vite config.
 */
export function isPhoneBuild(): boolean {
  return import.meta.env.VITE_PHONE === '1'
}
