/** OS system proxy discovery (Windows registry, macOS scutil) with environment fallback. @module */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isValidObscuraProxyUrl } from './settings.ts'

const execFileAsync = promisify(execFile)
const PROBE_TIMEOUT_MS = 2_000

function normalizeHostPort(raw: string, defaultScheme: 'http' | 'socks5'): string | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  const candidate = trimmed.includes('://') ? trimmed : `${defaultScheme}://${trimmed}`
  return isValidObscuraProxyUrl(candidate) ? candidate : undefined
}

function formatHostPort(host: string, port: string | undefined, scheme: 'http' | 'socks5'): string | undefined {
  const cleanHost = host.trim()
  if (cleanHost.length === 0) return undefined
  const formattedHost = cleanHost.includes(':') && !cleanHost.startsWith('[') ? `[${cleanHost}]` : cleanHost
  const cleanPort = port?.trim()
  const authority = cleanPort !== undefined && /^\d+$/u.test(cleanPort) && Number(cleanPort) > 0
    ? `${formattedHost}:${cleanPort}`
    : formattedHost
  const url = `${scheme}://${authority}`
  return isValidObscuraProxyUrl(url) ? url : undefined
}

/**
 * Parse `reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"` stdout.
 * Supports both unified `host:port` and per-scheme `http=...;https=...;socks=...` values.
 * @param stdout - raw stdout from Windows `reg.exe`.
 * @returns resolved proxy URL when Windows system proxy is enabled and valid, otherwise undefined.
 */
export function parseWindowsRegProxy(stdout: string): string | undefined {
  let enabled = false
  let server: string | undefined
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const match = /^\s*(\S+)\s+REG_\S+\s+(.+?)\s*$/u.exec(rawLine)
    if (match === null) continue
    const [, key, value] = match
    if (key === undefined || value === undefined) continue
    if (key.toLowerCase() === 'proxyenable') {
      const numeric = Number.parseInt(value, value.toLowerCase().startsWith('0x') ? 16 : 10)
      enabled = Number.isFinite(numeric) && numeric !== 0
    } else if (key.toLowerCase() === 'proxyserver') {
      server = value.trim()
    }
  }
  if (!enabled || server === undefined || server.length === 0) return undefined
  if (!server.includes('=')) return normalizeHostPort(server, 'http')

  const byScheme = new Map<string, string>()
  for (const segment of server.split(';')) {
    const eq = segment.indexOf('=')
    if (eq <= 0) continue
    const scheme = segment.slice(0, eq).trim().toLowerCase()
    const target = segment.slice(eq + 1).trim()
    if (target.length > 0) byScheme.set(scheme, target)
  }
  for (const [scheme, defaultProto] of [
    ['https', 'http'],
    ['http', 'http'],
    ['socks', 'socks5'],
    ['socks5', 'socks5'],
  ] as const) {
    const target = byScheme.get(scheme)
    if (target === undefined) continue
    const normalized = normalizeHostPort(target, defaultProto)
    if (normalized !== undefined) return normalized
  }
  return undefined
}

/**
 * Parse `scutil --proxy` stdout on macOS.
 * Prefers HTTPS proxy, then HTTP proxy, then SOCKS proxy.
 * @param stdout - raw stdout from `scutil --proxy`.
 * @returns resolved proxy URL when a macOS system proxy is enabled and valid, otherwise undefined.
 */
export function parseMacOSScutilProxy(stdout: string): string | undefined {
  const values = new Map<string, string>()
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const match = /^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/u.exec(rawLine)
    if (match === null) continue
    const [, key, value] = match
    if (key !== undefined && value !== undefined) values.set(key, value)
  }
  if (values.get('HTTPSEnable') === '1') {
    const url = formatHostPort(values.get('HTTPSProxy') ?? '', values.get('HTTPSPort'), 'http')
    if (url !== undefined) return url
  }
  if (values.get('HTTPEnable') === '1') {
    const url = formatHostPort(values.get('HTTPProxy') ?? '', values.get('HTTPPort'), 'http')
    if (url !== undefined) return url
  }
  if (values.get('SOCKSEnable') === '1') {
    const url = formatHostPort(values.get('SOCKSProxy') ?? '', values.get('SOCKSPort'), 'socks5')
    if (url !== undefined) return url
  }
  return undefined
}

/**
 * Read the first valid proxy URL from standard proxy environment variables.
 * @param env - process environment snapshot.
 * @returns resolved proxy URL or undefined when no supported variable is set.
 */
export function resolveEnvProxy(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'] as const) {
    const raw = env[key]?.trim()
    if (raw === undefined || raw.length === 0) continue
    if (isValidObscuraProxyUrl(raw)) return raw
  }
  return undefined
}

/** Signature of the shell-free probe runner injected in tests. */
export type ProxyProbeRunner = (command: string, args: readonly string[]) => Promise<string>

async function defaultProbeRunner(command: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync(command, [...args], {
    encoding: 'utf8',
    timeout: PROBE_TIMEOUT_MS,
    windowsHide: true,
  })
  return stdout
}

/**
 * Discover the active proxy for `proxyMode: 'system'`.
 * Queries OS system proxy settings on Windows and macOS, falling back to environment proxy variables.
 * Never throws on probe failure so browser startup can still continue cleanly.
 * @param options - optional platform, env, and command runner overrides for deterministic testing.
 * @returns detected proxy URL or undefined for direct connection.
 */
export async function detectSystemProxy(options?: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  runProbe?: ProxyProbeRunner
}): Promise<string | undefined> {
  const platform = options?.platform ?? process.platform
  const env = options?.env ?? process.env
  const runProbe = options?.runProbe ?? defaultProbeRunner

  try {
    if (platform === 'win32') {
      const stdout = await runProbe('reg', [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
      ])
      const winProxy = parseWindowsRegProxy(stdout)
      if (winProxy !== undefined) return winProxy
    } else if (platform === 'darwin') {
      const stdout = await runProbe('scutil', ['--proxy'])
      const macProxy = parseMacOSScutilProxy(stdout)
      if (macProxy !== undefined) return macProxy
    }
  } catch (error) {
    // Missing OS proxy tools or timeouts fall back to environment variables rather than aborting browser launch.
    void error
  }
  return resolveEnvProxy(env)
}
