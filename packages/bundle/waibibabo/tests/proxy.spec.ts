/** Live process-wide HTTP proxy installation and volatile updates for WSS. */

import { Context } from '@deepseek-ai/cordis'
import { proxyRouteFor } from '@deepseek-ai/dsh-http-proxy'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { describe, expect, it } from 'vitest'
import * as Waibibabo from '../src/index.ts'
import {
  DEFAULT_CLIENT_PROXY_HOST,
  DEFAULT_CLIENT_PROXY_PORT,
  formatClientProxyUrl,
  isValidClientProxyHost,
  isValidClientProxyPort,
} from '../src/index.ts'

describe('WSS client proxy validation', () => {
  it('defaults to 127.0.0.1:7897 and formats valid hosts and ports', () => {
    expect(DEFAULT_CLIENT_PROXY_HOST).toBe('127.0.0.1')
    expect(DEFAULT_CLIENT_PROXY_PORT).toBe(7897)
    expect(formatClientProxyUrl(DEFAULT_CLIENT_PROXY_HOST, DEFAULT_CLIENT_PROXY_PORT)).toBe('http://127.0.0.1:7897')
    expect(formatClientProxyUrl('proxy.internal', 8080)).toBe('http://proxy.internal:8080')
    expect(formatClientProxyUrl('::1', 7897)).toBe('http://[::1]:7897')

    expect(isValidClientProxyHost('')).toBe(false)
    expect(isValidClientProxyHost('http://127.0.0.1')).toBe(false)
    expect(isValidClientProxyHost('127.0.0.1:7897')).toBe(false)
    expect(isValidClientProxyHost('127.0.0.1/path')).toBe(false)
    expect(isValidClientProxyPort(0)).toBe(false)
    expect(isValidClientProxyPort(65536)).toBe(false)
    expect(isValidClientProxyPort(7897.5)).toBe(false)
    expect(formatClientProxyUrl('http://bad', 7897)).toBeUndefined()
  })
})

describe('WSS client proxy runtime lifecycle', () => {
  it('installs the global HTTP proxy on startup when enabled, bypasses loopback, and restores on disposal', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SystemPrompt).await()
      const fiber = ctx.plugin(Waibibabo, { proxyEnabled: true })
      await fiber.await()

      expect(proxyRouteFor(new URL('https://www.waibibabo.com/api/v1/desktop'))).toMatchObject({
        proxied: true,
        proxy: 'http://127.0.0.1:7897',
      })
      expect(proxyRouteFor(new URL('http://127.0.0.1:3080/ui/'))).toEqual({ proxied: false })

      await fiber.dispose()
      expect(proxyRouteFor(new URL('https://www.waibibabo.com/api/v1/desktop'))).toEqual({ proxied: false })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('reconciles live proxy toggles and host/port changes on loader/volatile-update', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SystemPrompt).await()
      const fiber = ctx.plugin(Waibibabo, {})
      await fiber.await()
      const config = fiber.effectiveConfig as Waibibabo.PluginConfig
      expect(proxyRouteFor(new URL('https://www.waibibabo.com'))).toEqual({ proxied: false })

      const writeSymbol = Object.getOwnPropertySymbols(config.proxyEnabled)[0]!
      const write = <T>(field: object, value: T) => {
        (field as Record<symbol, (next: T) => void>)[writeSymbol]!(value)
      }

      write(config.proxyEnabled, true)
      write(config.proxyHost, '192.168.1.10')
      write(config.proxyPort, 7890)
      ctx.emit('loader/volatile-update', [['proxyEnabled'], ['proxyHost'], ['proxyPort']])
      await new Promise(resolve => setTimeout(resolve, 50))

      expect(proxyRouteFor(new URL('https://www.waibibabo.com'))).toMatchObject({
        proxied: true,
        proxy: 'http://192.168.1.10:7890',
      })

      write(config.proxyEnabled, false)
      ctx.emit('loader/volatile-update', [['proxyEnabled']])
      await new Promise(resolve => setTimeout(resolve, 50))

      expect(proxyRouteFor(new URL('https://www.waibibabo.com'))).toEqual({ proxied: false })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
