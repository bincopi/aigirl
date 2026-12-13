import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import './styles.css'

/*
 * The laptop entry.
 *
 * The phone build replaces this file with `main.phone.tsx` through a Vite
 * alias; that entry also starts the server Worker. Keeping the Worker import
 * out of this file is not cosmetic: Rollup bundles every chunk it can reach,
 * and the Worker pulls in the Hono server with `node:sqlite` and `node:fs`,
 * which cannot be compiled into a browser bundle. A runtime `if (phone)` does
 * not stop Rollup from following the import — only not having the import does.
 * This was the CI failure that came with the Android port.
 */

const root = document.getElementById('root')
if (!root)
  throw new Error('Missing #root element')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
