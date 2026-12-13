import { describe, expect, it } from 'vitest'

import { joinServerBase, normalizeServerBase } from '../server-base'

describe('normalizeServerBase', () => {
  it('accepts an origin and drops a bare trailing slash', () => {
    expect(normalizeServerBase('http://192.168.1.10:8787')).toBe('http://192.168.1.10:8787')
    expect(normalizeServerBase('  http://192.168.1.10:8787/  ')).toBe('http://192.168.1.10:8787')
    expect(normalizeServerBase('https://chat.example.com')).toBe('https://chat.example.com')
  })

  it('treats an empty value as "no base"', () => {
    expect(normalizeServerBase('')).toBe('')
    expect(normalizeServerBase('   ')).toBe('')
    expect(normalizeServerBase(null)).toBe('')
    expect(normalizeServerBase(undefined)).toBe('')
  })

  it('rejects anything that is not just an origin', () => {
    // A path would produce a doubled slash and silently hit another route.
    expect(normalizeServerBase('http://192.168.1.10:8787/api')).toBeNull()
    expect(normalizeServerBase('http://192.168.1.10:8787/evil/')).toBeNull()
    expect(normalizeServerBase('http://192.168.1.10:8787/?x=1')).toBeNull()
    expect(normalizeServerBase('http://192.168.1.10:8787/#a')).toBeNull()
    // Credentials would end up in every request URL.
    expect(normalizeServerBase('http://user:pass@192.168.1.10:8787')).toBeNull()
    // Not a URL at all.
    expect(normalizeServerBase('192.168.1.10:8787')).toBeNull()
    expect(normalizeServerBase('localhost')).toBeNull()
  })

  it('rejects schemes that must never reach fetch', () => {
    expect(normalizeServerBase('javascript:alert(1)')).toBeNull()
    expect(normalizeServerBase('file:///etc/passwd')).toBeNull()
    expect(normalizeServerBase('data:text/html,<script>')).toBeNull()
    expect(normalizeServerBase('ftp://192.168.1.10')).toBeNull()
  })
})

describe('joinServerBase', () => {
  it('leaves the path alone when there is no base', () => {
    expect(joinServerBase('', '/api/v1/chat')).toBe('/api/v1/chat')
  })

  it('prefixes an origin exactly once', () => {
    expect(joinServerBase('http://192.168.1.10:8787', '/api/v1/chat'))
      .toBe('http://192.168.1.10:8787/api/v1/chat')
    expect(joinServerBase('http://192.168.1.10:8787', 'api/v1/chat'))
      .toBe('http://192.168.1.10:8787/api/v1/chat')
  })
})
