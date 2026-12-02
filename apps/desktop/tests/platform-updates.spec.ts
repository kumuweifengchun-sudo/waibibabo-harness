import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isDesktopFeedManifestPath,
  parseEd25519PublicKey,
  validateDesktopUpdateRedirectUrl,
  verifyEd25519ManifestSignature,
} from '../src/updates/manifest-signature.ts'
import { MacOSUnsignedPlatformUpdater } from '../src/updates/macos-unsigned-updater.ts'

vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '0.1.3', getPath: () => tmpdir() } }))
vi.mock('electron-updater', () => ({
  default: {
    autoUpdater: Object.assign(new EventEmitter(), { checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn() }),
    CancellationToken: class {
      onCancel(_fn: () => void) {}
      cancel() {}
    },
  },
}))

const { DesktopUpdateCoordinator } = await import('../src/update-coordinator.ts')

const tempDirs: string[] = []
afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function generateTestKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const spki = Buffer.from(publicKey.export({ type: 'spki', format: 'der' }))
  return {
    privateKey,
    rawBase64: spki.subarray(-32).toString('base64'),
    spkiBase64: spki.toString('base64'),
    pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }
}

describe('platform desktop update security & flows', () => {
  it('verifies Ed25519 manifest signatures across raw, SPKI, and PEM public keys', () => {
    const keys = generateTestKeypair()
    const manifest = 'version: 0.1.4\npath: waibibabo-0.1.4.exe\nsha512: abc==\n'
    const sig = sign(null, Buffer.from(manifest, 'utf8'), keys.privateKey).toString('base64')

    for (const encoded of [keys.rawBase64, keys.spkiBase64, keys.pem]) {
      expect(parseEd25519PublicKey(encoded).asymmetricKeyType).toBe('ed25519')
      expect(() => verifyEd25519ManifestSignature(encoded, manifest, sig)).not.toThrow()
    }
    expect(() => verifyEd25519ManifestSignature(keys.rawBase64, `${manifest}tampered`, sig)).toThrow(/verification failed/u)
    expect(() => verifyEd25519ManifestSignature(keys.rawBase64, manifest, '')).toThrow(/missing/u)
    expect(isDesktopFeedManifestPath('/api/v1/desktop/updates/stable/win-x64/stable.yml?noCache=1')).toBe(true)
    expect(isDesktopFeedManifestPath('/api/v1/desktop/updates/stable/win-x64/installer.exe')).toBe(false)
  })

  it('enforces HTTPS redirect URLs and rejects embedded credentials', () => {
    expect(validateDesktopUpdateRedirectUrl('https://r2.cloudflarestorage.com/bucket/app.exe').hostname).toBe('r2.cloudflarestorage.com')
    expect(() => validateDesktopUpdateRedirectUrl('http://evil.example/app.exe')).toThrow(/insecure redirect/u)
    expect(() => validateDesktopUpdateRedirectUrl('https://user:pass@r2.example.com/app.exe')).toThrow(/credentials/u)
    expect(validateDesktopUpdateRedirectUrl('http://127.0.0.1:8080/file.exe', true).port).toBe('8080')
  })

  it('macOS unsigned updater verifies Ed25519 signature, strips Authorization on cross-origin redirect, and verifies SHA-256', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wss-macos-update-'))
    tempDirs.push(dir)
    const keys = generateTestKeypair()
    const dmgBytes = Buffer.from('fake-dmg-binary-payload-0.1.4')
    const dmgSha256 = createHash('sha256').update(dmgBytes).digest('hex')
    const dmgSha512 = createHash('sha512').update(dmgBytes).digest('base64')
    const feedYaml = `version: 0.1.4\npath: waibibabo-0.1.4-mac-arm64.dmg\nsha512: ${dmgSha512}\n`
    const signature = sign(null, Buffer.from(feedYaml, 'utf8'), keys.privateKey).toString('base64')

    const seenHeaders: Array<{ url: string; auth: string | null }> = []
    const fakeFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const headers = new Headers(init?.headers)
      seenHeaders.push({ url, auth: headers.get('authorization') })
      if (url.includes('/api/v1/desktop/updates/latest')) {
        return new Response(JSON.stringify({
          data: {
            version: '0.1.4',
            installer_filename: 'waibibabo-0.1.4-mac-arm64.dmg',
            installer_size: dmgBytes.length,
            installer_sha256: dmgSha256,
            installer_sha512: dmgSha512,
            feed_yaml: feedYaml,
            manifest_signature: signature,
            download_path: '/api/v1/desktop/updates/stable/mac-arm64/waibibabo-0.1.4-mac-arm64.dmg',
          },
        }), { status: 200, headers: { 'content-type': 'application/json', 'x-desktop-update-signature': signature } })
      }
      if (url.startsWith('https://www.waibibabo.com/api/v1/desktop/updates/stable/mac-arm64/')) {
        return new Response(null, { status: 302, headers: { location: 'https://acct.r2.cloudflarestorage.com/desktop-releases/app.dmg?X-Amz-Signature=1' } })
      }
      if (url.startsWith('https://acct.r2.cloudflarestorage.com/')) {
        return new Response(dmgBytes, { status: 200, headers: { 'content-length': String(dmgBytes.length) } })
      }
      return new Response('not found', { status: 404 })
    })

    const opened: string[] = []
    const updater = new MacOSUnsignedPlatformUpdater({
      arch: 'arm64',
      currentVersion: () => '0.1.3',
      downloadsDir: () => dir,
      openInstaller: async (p) => { opened.push(p); return '' },
      publicKey: keys.rawBase64,
      fetchImpl: fakeFetch,
    })
    updater.requestHeaders = { Authorization: 'Bearer du1.test-token' }
    updater.setFeedURL({ url: 'https://www.waibibabo.com/api/v1/desktop/updates/stable/mac-arm64' })

    const checked = await updater.checkForUpdates()
    expect(checked?.isUpdateAvailable).toBe(true)
    expect(checked?.updateInfo.version).toBe('0.1.4')

    const files = await updater.downloadUpdate()
    expect(files).toHaveLength(1)
    expect(await readFile(files[0]!)).toEqual(dmgBytes)
    // Authorization sent to platform origin, strictly stripped on cross-origin R2 redirect.
    expect(seenHeaders.find(h => h.url.includes('/updates/latest'))?.auth).toBe('Bearer du1.test-token')
    expect(seenHeaders.find(h => h.url.includes('/updates/stable/mac-arm64/'))?.auth).toBe('Bearer du1.test-token')
    expect(seenHeaders.find(h => h.url.includes('r2.cloudflarestorage.com'))?.auth).toBeNull()

    updater.quitAndInstall()
    expect(opened).toEqual([files[0]])
  })

  it('DesktopUpdateCoordinator skips silently when signed out and retries once on 401 token expiry', async () => {
    const emitter = new EventEmitter()
    let checkCalls = 0
    const setFeedURL = vi.fn()
    const checkForUpdates = vi.fn(async () => {
      checkCalls++
      if (checkCalls === 1) throw Object.assign(new Error('HTTP 401'), { statusCode: 401 })
      const info = { version: '0.1.4', files: [], path: '', sha512: '', releaseDate: '' }
      return { isUpdateAvailable: true, versionInfo: info, updateInfo: info }
    })
    const fakeUpdater = Object.assign(emitter, {
      channel: 'stable',
      allowDowngrade: false,
      allowPrerelease: true,
      autoDownload: false,
      autoInstallOnAppQuit: false,
      requestHeaders: null as Record<string, string> | null,
      setFeedURL,
      checkForUpdates,
      downloadUpdate: vi.fn(async () => []),
      quitAndInstall: vi.fn(),
    })

    let signedIn = false
    const resolveSession = vi.fn(async (force?: boolean) => {
      if (!signedIn) return null
      return { origin: 'https://sub.waibibabo.com', token: force ? 'du1.refreshed' : 'du1.stale' }
    })

    const coordinator = new DesktopUpdateCoordinator(
      state => state,
      async () => true,
      fakeUpdater,
      () => true,
      () => '0.1.3',
      undefined,
      'stable',
      async () => {},
      { target: 'win-x64', resolveSession },
    )

    // Signed out: silent idle without network call.
    expect(await coordinator.check(false)).toEqual({ phase: 'idle' })
    expect(checkForUpdates).not.toHaveBeenCalled()

    // Signed in: first call gets 401, triggers force refresh, second succeeds.
    signedIn = true
    const result = await coordinator.check(true)
    expect(result).toEqual({ phase: 'available', version: '0.1.4' })
    expect(resolveSession).toHaveBeenCalledWith(true)
    expect(fakeUpdater.requestHeaders).toEqual({ Authorization: 'Bearer du1.refreshed' })
    expect(setFeedURL).toHaveBeenCalledWith({
      provider: 'generic',
      url: 'https://sub.waibibabo.com/api/v1/desktop/updates/stable/win-x64',
      channel: 'stable',
    })
    coordinator.dispose()
  })
})
