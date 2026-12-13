/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Origin the Android shell talks to when the user has not saved one in
   * 设置 → 服务器地址. Empty in a browser build, where paths stay relative.
   */
  readonly VITE_API_BASE?: string
  /** `'1'` in the Android bundle, where the server runs inside the page. */
  readonly VITE_PHONE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/**
 * The phone build swaps `fetch` before the app's modules run, so every existing
 * `fetch(resolveUrl(...))` keeps working unchanged. See `lib/worker-fetch.ts`.
 */
interface Window {
  __AIGIRL_PHONE__?: boolean
}
