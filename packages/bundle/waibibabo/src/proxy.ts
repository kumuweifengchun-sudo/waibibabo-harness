/** Browser-safe WSS client proxy configuration defaults and validation. @module */

/** Cordis Loader entry id and settings namespace for the WSS client proxy settings. */
export const WAIBIBABO_SETTINGS_NAMESPACE = 'waibibabo-brand'

/** Default proxy host when the user turns on the WSS client proxy. */
export const DEFAULT_CLIENT_PROXY_HOST = '127.0.0.1'

/** Default proxy port when the user turns on the WSS client proxy. */
export const DEFAULT_CLIENT_PROXY_PORT = 7897

/** Live-editable client proxy settings persisted in the profile patch. */
export interface ClientProxySettings {
  /** Whether outbound WSS platform and model requests route through the configured HTTP proxy. */
  proxyEnabled: boolean
  /** Proxy IP address or hostname; defaults to `127.0.0.1`. */
  proxyHost: string
  /** Proxy TCP port (1–65535); defaults to `7897`. */
  proxyPort: number
}

/**
 * Validate a proxy host or IP literal (IPv4, hostname, or IPv6 without scheme or path).
 * @param raw - host string entered by the user or read from configuration.
 * @returns true when the host is nonempty and forms a valid HTTP URL authority with a port.
 */
export function isValidClientProxyHost(raw: string): boolean {
  const host = raw.trim()
  if (host.length === 0 || /\s/u.test(host) || /[/?#@\\]/u.test(host)) return false
  // Reject scheme-prefixed values or bare host:port; IPv6 addresses contain at least two colons.
  const colons = host.split(':').length - 1
  if (colons === 1) return false
  const authority = colons >= 2 && !host.startsWith('[') ? `[${host}]` : host
  try {
    const parsed = new URL(`http://${authority}:${String(DEFAULT_CLIENT_PROXY_PORT)}`)
    return parsed.hostname.length > 0 && parsed.pathname === '/'
  } catch (error) {
    // Malformed host or IPv6 literals fail URL parsing without throwing.
    void error
    return false
  }
}

/**
 * Validate a proxy TCP port number.
 * @param value - parsed port number.
 * @returns true when value is an integer between 1 and 65535 inclusive.
 */
export function isValidClientProxyPort(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= 65535
}

/**
 * Build the normalized `http://<host>:<port>` proxy URL when proxy settings are valid.
 * @param host - proxy IP or hostname.
 * @param port - proxy TCP port.
 * @returns normalized HTTP proxy URL, or undefined when host or port is invalid.
 */
export function formatClientProxyUrl(host: string, port: number): string | undefined {
  if (!isValidClientProxyHost(host) || !isValidClientProxyPort(port)) return undefined
  const trimmed = host.trim()
  const authority = trimmed.includes(':') && !trimmed.startsWith('[') ? `[${trimmed}]` : trimmed
  return `http://${authority}:${String(port)}`
}
