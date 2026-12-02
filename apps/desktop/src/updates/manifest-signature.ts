/** Ed25519 manifest signature verification and safe redirect checks for platform desktop updates. */
import { createPublicKey, verify, type KeyObject } from 'node:crypto'

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const MANIFEST_FILENAMES = new Set([
  'latest.yml',
  'stable.yml',
  'nightly.yml',
  'latest-mac.yml',
  'stable-mac.yml',
  'nightly-mac.yml',
])

/**
 * Parse a base64 raw 32-byte Ed25519 public key, SPKI DER base64, or PEM public key.
 * @param encoded - Configured public key string.
 * @returns Verified Ed25519 KeyObject.
 */
export function parseEd25519PublicKey(encoded: string): KeyObject {
  const trimmed = encoded.trim()
  if (trimmed === '') throw new Error('desktop update: Ed25519 public key is empty')
  if (trimmed.includes('-----BEGIN PUBLIC KEY-----')) {
    const key = createPublicKey({ key: trimmed, format: 'pem' })
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('desktop update: expected an Ed25519 public key')
    return key
  }
  const raw = Buffer.from(trimmed.replace(/\s+/g, ''), 'base64')
  const der = raw.length === 32
    ? Buffer.concat([ED25519_SPKI_PREFIX, raw])
    : raw.length === 44 && raw.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)
      ? raw
      : undefined
  if (der === undefined) {
    throw new Error(`desktop update: unexpected Ed25519 public key length ${String(raw.length)}`)
  }
  return createPublicKey({ key: der, format: 'der', type: 'spki' })
}

/**
 * Verify a base64 Ed25519 signature over the exact UTF-8 manifest bytes.
 * @param publicKeyEncoded - Configured Ed25519 public key.
 * @param manifest - Exact manifest string or bytes received from the update server.
 * @param signatureBase64 - Base64-encoded 64-byte Ed25519 signature.
 */
export function verifyEd25519ManifestSignature(
  publicKeyEncoded: string,
  manifest: string | Buffer,
  signatureBase64: string | undefined,
): void {
  const sigText = signatureBase64?.trim() ?? ''
  if (sigText === '') throw new Error('desktop update: missing Ed25519 manifest signature header')
  const signature = Buffer.from(sigText, 'base64')
  if (signature.length !== 64) {
    throw new Error(`desktop update: invalid Ed25519 signature length ${String(signature.length)}`)
  }
  const key = parseEd25519PublicKey(publicKeyEncoded)
  const payload = typeof manifest === 'string' ? Buffer.from(manifest, 'utf8') : manifest
  if (!verify(null, payload, key, signature)) {
    throw new Error('desktop update: Ed25519 manifest signature verification failed')
  }
}

/**
 * Determine whether a request path targets an electron-updater YAML feed manifest.
 * @param rawPath - URL pathname or path+query string.
 * @returns True when the basename is one of the updater YAML manifests.
 */
export function isDesktopFeedManifestPath(rawPath: string | null | undefined): boolean {
  if (typeof rawPath !== 'string' || rawPath.length === 0) return false
  const pathname = rawPath.split('?')[0] ?? ''
  const segment = pathname.slice(pathname.lastIndexOf('/') + 1).toLowerCase()
  return MANIFEST_FILENAMES.has(segment)
}

/**
 * Validate that an update redirect destination uses HTTPS (or loopback HTTP in development).
 * @param redirectUrl - Candidate Location header URL.
 * @param allowLoopbackHttp - Whether numeric loopback HTTP is permitted for local testing.
 * @returns Parsed URL when safe.
 */
export function validateDesktopUpdateRedirectUrl(redirectUrl: string, allowLoopbackHttp = false): URL {
  const parsed = new URL(redirectUrl)
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('desktop update: redirect URL cannot contain credentials')
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  if (parsed.protocol === 'https:' || (allowLoopbackHttp && loopback && parsed.protocol === 'http:')) {
    return parsed
  }
  throw new Error(`desktop update: refused insecure redirect protocol ${parsed.protocol}`)
}
