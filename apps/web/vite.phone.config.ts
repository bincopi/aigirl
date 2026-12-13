import { defineConfig } from 'vite'

import react from '@vitejs/plugin-react'

/**
 * The Android build's Vite config.
 *
 * Same app as `vite.config.ts`, with two additions the browser build does not
 * need: the phone's Web Worker runs the real Hono server, so the CSS/asset
 * pipeline has to resolve `@aigirl/server` and bundle `@sqlite.org/sqlite-wasm`
 * (860 KB of WebAssembly) rather than treating it as an external.
 *
 * Kept separate so `npm run build -w @aigirl/web` for a laptop is unchanged.
 */
export default defineConfig({
  plugins: [react()],
  /*
   * The phone entry, chosen by alias.
   *
   * `index.html` names `/src/main.tsx` in both builds; here that path is
   * `main.phone.tsx`, which starts the server Worker. Keeping the Worker import
   * inside a phone-only module is what keeps it out of the laptop bundle — see
   * `vite.config.ts`.
   */
  resolve: {
    alias: [
      { find: /^\/src\/main\.tsx$/, replacement: '/src/main.phone.tsx' },
    ],
  },
  /*
   * Relative asset URLs.
   *
   * Capacitor serves the bundle from `https://localhost/`, and everything Vite
   * emits next to `index.html` must be found from there. With the default
   * absolute base, `new URL('worker-*.js', import.meta.url)` inside the page
   * chunk resolves to `/assets/worker-*.js`, which happens to work today but
   * breaks the moment the webDir is nested (a server route prefix, a subfolder
   * on a static host). Relative keeps every chunk, the WASM binary, the OPFS
   * proxy worker and the server worker side by side.
   */
  base: './',
  // Still read by the UI (`lib/phone-build.ts`) to pick phone-only screens.
  define: {
    'import.meta.env.VITE_PHONE': JSON.stringify('1'),
  },
  build: {
    // Capacitor copies this directory into the APK (`capacitor.config.ts`).
    // Kept apart from `dist` so the desktop server's build is never overwritten
    // by a phone build.
    outDir: 'dist-phone',
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
  },
  // The Hono + SQLite worker uses top-level await, which an IIFE bundle cannot
  // hold; the probe hit this first.
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    // sqlite-wasm ships its own Emscripten glue; pre-bundling it breaks the
    // `import.meta.url` it uses to locate `sqlite3.wasm` next to the bundle.
    exclude: ['@sqlite.org/sqlite-wasm'],
  },
  assetsInclude: ['**/*.wasm'],
})
