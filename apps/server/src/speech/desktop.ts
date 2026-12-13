import { AzureSpeechSynthesizer } from './azure'
import { EdgeSpeechSynthesizer } from './edge'

import type { AppConfig } from '../config'
import type { SpeechSynthesizer } from './types'

/**
 * Server-side speech for the desktop, in preference order.
 *
 * Separate from `runtime.ts` on purpose: `edge.ts` imports Node streams and a
 * WebSocket client, so the phone's Worker entry must be able to build a hub
 * without this module ever entering its import graph.
 *
 * Azure is always created. Without credentials it reports itself unavailable
 * and `auto` then lands on Edge, which needs no account.
 */
export function desktopSpeechProviders(config: Pick<AppConfig, 'azureSpeechKey' | 'azureSpeechRegion'>): readonly SpeechSynthesizer[] {
  return [
    new AzureSpeechSynthesizer({
      key: config.azureSpeechKey,
      region: config.azureSpeechRegion,
    }),
    new EdgeSpeechSynthesizer(),
  ]
}
