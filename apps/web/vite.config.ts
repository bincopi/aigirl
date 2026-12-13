import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  /*
   * The laptop build does not carry the server Worker.
   *
   * `index.html` names `/src/main.tsx` for both builds. The phone config
   * points that path at `main.phone.tsx`, which starts the server Worker; this
   * config needs no alias because `main.tsx` already is the laptop entry — but
   * the split exists so that no laptop chunk ever imports the Worker. Rollup
   * bundles every chunk reachable from the entry, so a runtime
   * `if (phoneBuild)` would not stop it from following the import, and the
   * browser bundle would try to compile the Hono server's `node:sqlite`.
   */
  server: {
    port: 5173,
    // Reachable from a phone on the same network while developing. The tunnel
    // setup in docs/mobile.md uses `--host`, and Vite blocks unknown Host
    // headers by default (DNS-rebinding guard), which would make the tunnel
    // answer 403.
    host: true,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        // Pixi is only needed once the Live2D stage mounts and is already
        // loaded dynamically. Keeping it in its own chunk stops it from
        // inflating the initial bundle (previously ~900 kB in one file).
        manualChunks(id) {
          if (id.includes('node_modules/pixi.js') || id.includes('node_modules/@pixi/'))
            return 'pixi'
          if (id.includes('node_modules/pixi-live2d-display'))
            return 'live2d-display'
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler'))
            return 'react'
          return undefined
        },
      },
    },
    chunkSizeWarningLimit: 600,
  },
})
