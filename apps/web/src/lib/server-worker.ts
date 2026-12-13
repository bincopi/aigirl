/**
 * The server Worker, compiled by Vite.
 *
 * `?worker` makes Vite build `worker.ts` — and everything it imports: Hono,
 * the stores, sqlite-wasm — as a Web Worker bundle, and the default export is
 * the constructor that starts it. The plain `new Worker(new URL(…))` form only
 * becomes a worker when the URL is written inside that literal call; importing
 * the URL through a variable instead makes Vite copy the `.ts` file as a static
 * asset, and an uncompiled TypeScript file cannot run in a Worker.
 *
 * This module is only reachable from `main.tsx` behind
 * `import.meta.env.VITE_PHONE === '1'`, so the laptop build drops the whole
 * branch and never bundles the server.
 */
import ServerWorker from '../../../server/src/phone/worker.ts?worker'

export function createServerWorker(): Worker {
  // Vite already emits this worker as an ES module (`worker.format: 'es'` in
  // `vite.phone.config.ts`), so no options are needed — and its typings do not
  // accept `type` here.
  return new ServerWorker()
}
