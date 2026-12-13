/**
 * Whether the page is running inside the Android shell rather than a browser.
 *
 * Only the shell needs the 服务器地址 field: in a browser the page and the API
 * already share one origin. Capacitor injects `window.Capacitor` into the
 * WebView before the app's own scripts run, so its `isNativePlatform()` is the
 * direct answer; the origin check is a fallback for a shell that did not
 * inject the bridge.
 *
 * Deliberately a global check and not an import from `@capacitor/core`: the
 * browser build then carries no bridge code at all.
 */
export function isNativeShell(): boolean {
  if (typeof window === 'undefined')
    return false

  const bridge = (window as Window & {
    Capacitor?: { isNativePlatform?: () => boolean }
  }).Capacitor
  if (typeof bridge?.isNativePlatform === 'function')
    return bridge.isNativePlatform()

  // The Android WebView serves the bundled app from https://localhost.
  return window.location.protocol === 'https:' && window.location.hostname === 'localhost'
}
