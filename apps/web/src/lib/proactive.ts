import { apiHeaders } from './api-headers'
import { resolveUrl } from './server-base'
import { useSettingsStore } from '../store/useSettingsStore'

export interface ProactiveItem {
  id: string
  kind: 'followup' | 'life' | 'date'
  text: string
  at: number
}

const SEEN_KEY = 'aigirl:proactive-seen:v1'

function loadSeen(): Record<string, number> {
  try {
    const raw = localStorage.getItem(SEEN_KEY)
    return raw ? JSON.parse(raw) as Record<string, number> : {}
  }
  catch {
    return {}
  }
}

function inQuietHours(hour: number, start: number, end: number): boolean {
  if (start === end)
    return false
  return start < end
    ? hour >= start && hour < end
    : hour >= start || hour < end
}

/**
 * Fetch proactive candidates and apply the user's rules: enabled switch,
 * type switches, quiet hours, daily cap, and never showing the same item
 * twice. Returns at most one item to surface now.
 */
export async function checkProactive(): Promise<ProactiveItem | null> {
  const settings = useSettingsStore.getState()
  if (!settings.proactiveEnabled)
    return null
  const now = new Date()
  if (inQuietHours(now.getHours(), settings.proactiveQuietStart, settings.proactiveQuietEnd))
    return null

  let items: ProactiveItem[]
  try {
    const response = await fetch(resolveUrl('/api/v1/proactive'), { headers: apiHeaders() })
    if (!response.ok)
      return null
    items = (await response.json() as { items: ProactiveItem[] }).items
  }
  catch {
    return null
  }

  const seen = loadSeen()
  const todayKey = now.toISOString().slice(0, 10)
  const shownToday = Object.values(seen)
    .filter(at => new Date(at).toISOString().slice(0, 10) === todayKey).length
  if (shownToday >= settings.proactiveDailyCap)
    return null

  const next = items.find(item =>
    settings.proactiveTypes[item.kind] && !(item.id in seen))
  if (!next)
    return null

  seen[next.id] = Date.now()
  // Keep the seen map bounded.
  const entries = Object.entries(seen).slice(-200)
  localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(entries)))

  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    try {
      new Notification('她有话想跟你说', { body: next.text })
    }
    catch { /* banner still shows in-app */ }
  }
  return next
}
