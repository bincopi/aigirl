import { apiHeaders } from './api-headers'
import { resolveUrl } from './server-base'

/**
 * Browser-local data that travels inside the backup envelope: UI settings and
 * per-character rolling summaries. Server tables and attachment bytes are
 * added by the export route; this module merges the local half in on export
 * and applies it back on import, so a device switch restores the whole app.
 */

export interface ClientBackupData {
  settings?: Record<string, unknown> | undefined
  contexts?: Record<string, unknown> | undefined
}

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) as unknown : undefined
  }
  catch {
    return undefined
  }
}

export function collectClientBackupData(): ClientBackupData {
  const settings = readJson('aigirl:settings')
  const contexts: Record<string, unknown> = {}
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (!key)
      continue
    if (key === 'aigirl:conversation-meta:v1' || /^aigirl:[^:]+:conversation-meta:v1$/.test(key)) {
      const value = readJson(key)
      if (value !== undefined)
        contexts[key] = value
    }
  }
  return {
    ...(settings && typeof settings === 'object'
      ? { settings: settings as Record<string, unknown> }
      : {}),
    ...(Object.keys(contexts).length ? { contexts } : {}),
  }
}

export function applyClientBackupData(data: ClientBackupData | null | undefined): void {
  if (!data)
    return
  if (data.settings && typeof data.settings === 'object')
    localStorage.setItem('aigirl:settings', JSON.stringify(data.settings))
  if (data.contexts && typeof data.contexts === 'object') {
    for (const [key, value] of Object.entries(data.contexts)) {
      if (key === 'aigirl:conversation-meta:v1' || /^aigirl:[^:]+:conversation-meta:v1$/.test(key))
        localStorage.setItem(key, JSON.stringify(value))
    }
  }
}

/** Download a full backup: server envelope plus local settings/summaries. */
export async function downloadFullBackup(): Promise<void> {
  const response = await fetch(resolveUrl('/api/v1/backup/export'), { headers: apiHeaders() })
  if (!response.ok)
    throw new Error(`导出失败（${response.status}）`)
  const envelope = await response.json() as Record<string, unknown>
  envelope.clientData = collectClientBackupData()
  const blob = new Blob([JSON.stringify(envelope)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `aigirl-backup-${new Date().toISOString().slice(0, 10)}.json`
  link.click()
  URL.revokeObjectURL(url)
}

/** Ask the server to snapshot current data before a destructive clear. */
export async function snapshotBeforeClear(): Promise<void> {
  await fetch(resolveUrl('/api/v1/backup/snapshot'), {
    method: 'POST',
    headers: apiHeaders(),
  }).catch(() => undefined)
}
