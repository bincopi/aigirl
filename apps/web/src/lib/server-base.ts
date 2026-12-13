/**
 * Where the API lives.
 *
 * In a browser the page and the API share one origin, so every path is
 * relative and this module adds nothing. The Android build is different: the
 * page is served from inside the APK (`https://localhost`) while the server is
 * somewhere on the network, so a relative `/api/v1/chat` would ask the WebView
 * for a file it does not have.
 *
 * The base is therefore configurable, in this order:
 *
 * 1. what the user typed into 设置 → 服务器地址 (persisted in localStorage);
 * 2. `VITE_API_BASE` baked in at build time, for a build that is meant for one
 *    known server;
 * 3. empty, i.e. today's relative-path behaviour.
 *
 * The user setting wins over the build-time one so a single APK can be pointed
 * at a new laptop without being rebuilt.
 *
 * Only the origin is read here; the value is never used to decide what a
 * request may do, and it is never sent anywhere as a credential.
 *
 * The validation itself lives in `@aigirl/shared` so it can be tested without a
 * browser. Live2D assets deliberately do *not* go through this: they are
 * bundled into the APK and resolve locally, so the stage works offline.
 */

import { joinServerBase, normalizeServerBase } from '@aigirl/shared'

const STORAGE_KEY = 'aigirl:server-base:v1'

function readStored(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? ''
  }
  catch {
    // Private mode / blocked storage: fall back to the build-time value.
    return ''
  }
}

function readBuildTime(): string {
  const raw = import.meta.env.VITE_API_BASE
  return typeof raw === 'string' ? raw : ''
}

let currentBase = normalizeServerBase(readStored()) || normalizeServerBase(readBuildTime()) || ''

/** Origin every request is sent to, without a trailing slash. Empty = relative. */
export function apiBase(): string {
  return currentBase
}

/** What is stored for the user-set base, before validation (for the input). */
export function storedServerBase(): string {
  return readStored()
}

/**
 * Point the app at a server. Returns the value that was actually adopted, so
 * the settings field can show what is in effect.
 *
 * An empty string clears the setting and falls back to the build-time base.
 */
export function setServerBase(raw: string): string {
  const value = raw.trim()
  if (!value) {
    try {
      localStorage.removeItem(STORAGE_KEY)
    }
    catch {
      // Nothing to clear; the in-memory base still changes below.
    }
    currentBase = normalizeServerBase(readBuildTime()) || ''
    return currentBase
  }

  const sanitized = normalizeServerBase(value)
  if (!sanitized)
    return currentBase

  try {
    localStorage.setItem(STORAGE_KEY, sanitized)
  }
  catch {
    // The page still works for this load, it just will not remember.
  }
  currentBase = sanitized
  return currentBase
}

/**
 * A same-origin path turned into an absolute URL when a base is configured.
 *
 * `resolveUrl('/api/v1/chat')` is `/api/v1/chat` in a browser and
 * `http://192.168.1.10:8787/api/v1/chat` inside the APK.
 */
export function resolveUrl(path: string): string {
  return joinServerBase(currentBase, path)
}
