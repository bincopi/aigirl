import { describe, expect, it } from 'vitest'

import { assertAccessTokenForHost, parseAppConfig } from './config'

describe('access token configuration', () => {
  it('parses a configured token and rejects a short one', () => {
    expect(parseAppConfig({ ACCESS_TOKEN: 'correct horse' }).accessToken).toBe('correct horse')
    expect(parseAppConfig({}).accessToken).toBeUndefined()
    expect(() => parseAppConfig({ ACCESS_TOKEN: 'short' })).toThrow()
  })

  it('requires a token for non-loopback binds only', () => {
    expect(() => assertAccessTokenForHost('127.0.0.1', undefined)).not.toThrow()
    expect(() => assertAccessTokenForHost('localhost', undefined)).not.toThrow()
    expect(() => assertAccessTokenForHost('::1', undefined)).not.toThrow()
    expect(() => assertAccessTokenForHost('0.0.0.0', undefined)).toThrow(/ACCESS_TOKEN/)
    expect(() => assertAccessTokenForHost('0.0.0.0', 'correct horse')).not.toThrow()
  })
})
