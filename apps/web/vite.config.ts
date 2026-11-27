import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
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
