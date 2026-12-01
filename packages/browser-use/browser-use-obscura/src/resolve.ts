/** Explicit Obscura executable resolution and CLI argument construction. @module */

import { statSync } from 'node:fs'
import { join } from 'node:path'
import { ObscuraBrowserError } from './error.ts'
import type { ObscuraLiveSettings, ObscuraProxyMode } from './settings.ts'

/** Runtime options controlling how each Session spawns `obscura mcp`. */
export interface ObscuraRuntimeConfig extends ObscuraLiveSettings {
  /** Optional explicit path to `obscura` / `obscura.exe`; overrides bundled runtime and PATH lookup. */
  executablePath?: string
  /** Optional custom User-Agent string (`--user-agent`). */
  userAgent?: string
  /** Optional font directories loaded before screenshot or PDF rendering (`--font-dir`). */
  fontDirs?: string[]
  /** Optional per-tool-call timeout override in milliseconds. */
  toolCallTimeoutMs?: number
}

const DIRECT_PROXY_ENV_CLEAR = {
  HTTP_PROXY: '',
  HTTPS_PROXY: '',
  ALL_PROXY: '',
  http_proxy: '',
  https_proxy: '',
  all_proxy: '',
  OBSCURA_PROXY: '',
} as const

function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch (error) {
    // Missing or unreadable candidate paths are skipped during executable probing.
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES') return false
    throw error
  }
}

function executableFilename(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'obscura.exe' : 'obscura'
}

/**
 * Resolve the Obscura binary in deterministic priority order:
 * 1. `config.executablePath`
 * 2. `env.DSH_OBSCURA_EXECUTABLE`
 * 3. Bundled primary runtime (`<DSH_PRIMARY_RUNTIME>/dependencies/obscura/obscura[.exe]`)
 * 4. System `PATH`
 * @param config - validated plugin configuration.
 * @param env - process environment snapshot.
 * @param platform - target Node.js platform.
 * @returns absolute path to an existing Obscura executable file.
 * @throws {ObscuraBrowserError} `OBSCURA_EXECUTABLE_NOT_FOUND` when no executable can be resolved.
 */
export function resolveObscuraExecutable(
  config: Pick<ObscuraRuntimeConfig, 'executablePath'>,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const explicit = config.executablePath?.trim()
  if (explicit !== undefined && explicit.length > 0) {
    if (isRegularFile(explicit)) return explicit
    throw new ObscuraBrowserError(
      `obscura: configured executablePath does not point to a file: ${explicit}`,
      'OBSCURA_EXECUTABLE_NOT_FOUND',
    )
  }

  const envOverride = env.DSH_OBSCURA_EXECUTABLE?.trim()
  if (envOverride !== undefined && envOverride.length > 0) {
    if (isRegularFile(envOverride)) return envOverride
    throw new ObscuraBrowserError(
      `obscura: DSH_OBSCURA_EXECUTABLE does not point to a file: ${envOverride}`,
      'OBSCURA_EXECUTABLE_NOT_FOUND',
    )
  }

  const binary = executableFilename(platform)
  const primaryRuntime = env.DSH_PRIMARY_RUNTIME?.trim()
  if (primaryRuntime !== undefined && primaryRuntime.length > 0) {
    const bundled = join(primaryRuntime, 'dependencies', 'obscura', binary)
    if (isRegularFile(bundled)) return bundled
  }

  const rawPath = env.PATH ?? env.Path ?? ''
  const delimiter = platform === 'win32' ? ';' : ':'
  for (const entry of rawPath.split(delimiter)) {
    const dir = entry.trim().replace(/^"|"$/gu, '')
    if (dir.length === 0) continue
    const candidate = join(dir, binary)
    if (isRegularFile(candidate)) return candidate
  }

  throw new ObscuraBrowserError(
    `obscura: ${binary} was not found in the bundled WSS runtime or PATH. Configure executablePath, set DSH_OBSCURA_EXECUTABLE, or install ${binary} on PATH.`,
    'OBSCURA_EXECUTABLE_NOT_FOUND',
  )
}

/**
 * Resolve the effective proxy URL for one Session given its proxy mode, custom URL, and detected system proxy.
 * @param config - live proxy mode and custom proxy URL.
 * @param detectedSystemProxy - proxy returned by OS/env discovery when `proxyMode === 'system'`.
 * @returns proxy URL to pass via `--proxy`, or undefined for direct connection.
 */
export function selectEffectiveProxy(
  config: Pick<ObscuraRuntimeConfig, 'proxyMode' | 'proxy'>,
  detectedSystemProxy?: string,
): string | undefined {
  if (config.proxyMode === 'direct') return undefined
  if (config.proxyMode === 'custom') {
    const trimmed = config.proxy.trim()
    return trimmed.length > 0 ? trimmed : undefined
  }
  const detected = detectedSystemProxy?.trim()
  return detected !== undefined && detected.length > 0 ? detected : undefined
}

/**
 * Build the `obscura mcp` command-line arguments from validated plugin settings.
 * @param config - resolved runtime configuration for the Session.
 * @param detectedSystemProxy - optional OS/env proxy resolved for `proxyMode === 'system'`.
 * @returns shell-free argument vector passed directly to `spawn`.
 */
export function buildObscuraArgs(config: ObscuraRuntimeConfig, detectedSystemProxy?: string): string[] {
  const args = ['mcp']
  if (config.allowPrivateNetwork) args.push('--allow-private-network')
  if (config.stealth) args.push('--stealth')
  const effectiveProxy = selectEffectiveProxy(config, detectedSystemProxy)
  if (effectiveProxy !== undefined) args.push('--proxy', effectiveProxy)
  if (config.userAgent !== undefined) args.push('--user-agent', config.userAgent)
  if (config.fontDirs !== undefined) {
    for (const dir of config.fontDirs) args.push('--font-dir', dir)
  }
  return args
}

/**
 * Build child-process environment overrides so host SSRF and ambient proxy variables cannot bypass plugin config.
 * @param config - live SSRF and proxy mode flags.
 * @returns environment overrides merged onto the scrubbed MCP child environment.
 */
export function buildObscuraEnv(
  config: Pick<ObscuraRuntimeConfig, 'allowPrivateNetwork'> & { proxyMode?: ObscuraProxyMode },
): Record<string, string> {
  return {
    ...(config.allowPrivateNetwork ? {} : { OBSCURA_ALLOW_PRIVATE_NETWORK: '' }),
    ...(config.proxyMode === 'direct' ? DIRECT_PROXY_ENV_CLEAR : {}),
  }
}
