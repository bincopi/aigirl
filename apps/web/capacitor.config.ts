import type { CapacitorConfig } from '@capacitor/cli'

/**
 * The Android shell.
 *
 * `webDir` points at the phone build, which is produced by
 * `vite build --config vite.phone.config.ts`. Capacitor copies its contents
 * into the APK; the page is served from `https://localhost`, which is also the
 * origin the model endpoint sees, so the API has to allow it.
 *
 * `androidScheme: 'https'` is what makes that origin `https://localhost` rather
 * than `http://localhost`; the model providers that matter allow the former.
 */
const config: CapacitorConfig = {
  appId: 'local.aigirl.app',
  appName: 'Aigirl',
  webDir: 'dist-phone',
  server: {
    androidScheme: 'https',
  },
  android: {
    // The bundle is large (Live2D models); packaging them uncompressed makes
    // startup faster and is what a self-use APK wants.
    allowMixedContent: false,
  },
}

export default config
