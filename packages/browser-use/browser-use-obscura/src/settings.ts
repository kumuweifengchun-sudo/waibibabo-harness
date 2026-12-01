/** Browser-safe settings contract and validation shared by Host and Client. @module */

/** Cordis Loader entry id and settings namespace for the Obscura browser provider. */
export const OBSCURA_SETTINGS_NAMESPACE = 'browser-use-obscura'

/** Bundle package name used as the `plugins.bundle.config` slot key. */
export const OBSCURA_BUNDLE_PACKAGE = '@deepseek-ai/dsh-browser-use-obscura'

/** Proxy routing modes exposed to users on the AI browser plugin page. */
export const OBSCURA_PROXY_MODES = ['system', 'direct', 'custom'] as const

/** One proxy routing mode from {@link OBSCURA_PROXY_MODES}. */
export type ObscuraProxyMode = typeof OBSCURA_PROXY_MODES[number]

/** Live-editable settings persisted in the profile patch and read on each new Session. */
export interface ObscuraLiveSettings {
  /** How outbound browser requests choose a proxy: OS/env auto-detection, direct, or custom URL. */
  proxyMode: ObscuraProxyMode
  /** Explicit HTTP(S) or SOCKS proxy URL used when `proxyMode` is `'custom'`. */
  proxy: string
  /** Permit navigating to loopback and private-network targets (`--allow-private-network`). */
  allowPrivateNetwork: boolean
  /** Enable anti-detection fingerprints and tracker blocking (`--stealth`). */
  stealth: boolean
}

const SUPPORTED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:', 'socks4:', 'socks4a:'])

/**
 * Type guard for {@link ObscuraProxyMode}.
 * @param value - untrusted value read from settings or UI draft.
 * @returns whether value is one of `'system' | 'direct' | 'custom'`.
 */
export function isObscuraProxyMode(value: unknown): value is ObscuraProxyMode {
  return typeof value === 'string' && (OBSCURA_PROXY_MODES as readonly string[]).includes(value)
}

/**
 * Validate an explicit proxy URL accepted by Obscura's `--proxy` flag.
 * @param raw - user-supplied or system-detected proxy string.
 * @returns true when the string is a whitespace-free HTTP(S) or SOCKS URL with a host.
 */
export function isValidObscuraProxyUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || /\s/u.test(trimmed)) return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (error) {
    // Malformed URL strings fail validation without throwing.
    void error
    return false
  }
  return SUPPORTED_PROXY_PROTOCOLS.has(parsed.protocol) && parsed.hostname.length > 0
}
