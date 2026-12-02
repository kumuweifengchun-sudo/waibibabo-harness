/** Semi-automatic authenticated DMG updater for unsigned macOS builds. */
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { gt, valid } from 'semver'
import { z } from 'zod'
import type { OutgoingHttpHeaders } from 'node:http'
import electronUpdater, { type CancellationToken, type ProgressInfo, type UpdateCheckResult, type UpdateInfo } from 'electron-updater'
import { validateDesktopUpdateRedirectUrl, verifyEd25519ManifestSignature } from './manifest-signature.ts'

const { CancellationToken: UpdaterCancellationToken } = electronUpdater

const latestInfoSchema = z.object({
  version: z.string().min(1),
  installer_filename: z.string().min(1),
  installer_size: z.number().int().nonnegative().optional(),
  installer_sha256: z.string().optional(),
  installer_sha512: z.string().optional(),
  release_notes: z.string().optional(),
  feed_yaml: z.string().min(1),
  manifest_signature: z.string().optional(),
  download_path: z.string().startsWith('/api/v1/desktop/updates/'),
})

const envelopeSchema = z.object({
  data: latestInfoSchema.optional(),
}).passthrough()

interface CandidateDmg {
  readonly origin: string
  readonly version: string
  readonly filename: string
  readonly downloadPath: string
  readonly expectedSha256: string
  readonly expectedSha512: string
  readonly expectedSize: number
}

/** Configuration for the unsigned macOS DMG downloader. */
export interface MacOSUnsignedUpdaterOptions {
  readonly arch: 'arm64' | 'x64'
  readonly currentVersion: () => string
  readonly downloadsDir: () => string
  readonly openInstaller: (filePath: string) => Promise<string>
  readonly publicKey?: string
  readonly allowLoopbackHttp?: boolean
  readonly fetchImpl?: typeof fetch
}

/**
 * Implements the updater interface consumed by DesktopUpdateCoordinator so unsigned macOS builds
 * share the same polling, status indicator, progress bar, and Ed25519 verification as Windows.
 */
export class MacOSUnsignedPlatformUpdater extends EventEmitter {
  channel: string | null = 'stable'
  allowDowngrade = false
  allowPrerelease = true
  autoDownload = false
  autoInstallOnAppQuit = false
  requestHeaders: OutgoingHttpHeaders | null = null

  private feedOrigin = ''
  private candidate: CandidateDmg | undefined
  private downloadedFilePath: string | undefined

  /**
   * @param options - Platform environment, storage paths, and Ed25519 public key.
   */
  constructor(private readonly options: MacOSUnsignedUpdaterOptions) {
    super()
  }

  /**
   * Update the active feed base URL resolved from the signed-in platform origin.
   * @param feed - Generic provider descriptor containing the platform URL.
   */
  setFeedURL(feed: string | { readonly url?: string }): void {
    const raw = typeof feed === 'string' ? feed : feed.url
    if (typeof raw === 'string' && raw.length > 0) {
      this.feedOrigin = new URL(raw).origin
    }
  }

  /**
   * Query the platform for the newest published macOS DMG and verify its Ed25519 manifest signature.
   * @returns Standard UpdateCheckResult compatible with DesktopUpdateCoordinator.
   */
  async checkForUpdates(): Promise<UpdateCheckResult | null> {
    if (this.feedOrigin === '') throw new Error('desktop update: platform feed origin is not configured')
    const fetchFn = this.options.fetchImpl ?? fetch
    const target = `mac-${this.options.arch}`
    const selectedChannel = this.channel ?? 'stable'
    const url = new URL(`/api/v1/desktop/updates/latest?channel=${encodeURIComponent(selectedChannel)}&target=${encodeURIComponent(target)}`, this.feedOrigin)
    const response = await fetchFn(url, {
      method: 'GET',
      headers: this.authHeaders(),
      redirect: 'error',
    })
    if (response.status === 404) {
      this.candidate = undefined
      return this.buildCheckResult(this.options.currentVersion(), false)
    }
    if (!response.ok) {
      throw Object.assign(new Error(`HTTP ${String(response.status)} while checking macOS update`), { statusCode: response.status })
    }
    const rawJson: unknown = await response.json()
    const envelope = envelopeSchema.parse(rawJson)
    const payload = latestInfoSchema.parse(envelope.data ?? rawJson)
    const publicKey = this.options.publicKey?.trim() ?? ''
    if (publicKey !== '') {
      const sig = response.headers.get('x-desktop-update-signature') ?? payload.manifest_signature
      verifyEd25519ManifestSignature(publicKey, payload.feed_yaml, sig)
    }
    if (valid(payload.version) === null) throw new Error('desktop update: macOS feed version is invalid')
    const available = gt(payload.version, this.options.currentVersion())
    this.candidate = available
      ? {
        origin: this.feedOrigin,
        version: payload.version,
        filename: payload.installer_filename,
        downloadPath: payload.download_path,
        expectedSha256: (payload.installer_sha256 ?? '').trim().toLowerCase(),
        expectedSha512: (payload.installer_sha512 ?? '').trim(),
        expectedSize: payload.installer_size ?? 0,
      }
      : undefined
    return this.buildCheckResult(payload.version, available)
  }

  /**
   * Download the verified DMG using authenticated 302 redirect (stripping Authorization across origins).
   * @param cancellationToken - Optional cancellation token from checkForUpdates.
   * @returns Paths of downloaded installer files.
   */
  async downloadUpdate(cancellationToken?: CancellationToken): Promise<string[]> {
    const candidate = this.candidate
    if (candidate === undefined) throw new Error('desktop update: no macOS update candidate is available')
    const fetchFn = this.options.fetchImpl ?? fetch
    const abort = new AbortController()
    if (cancellationToken?.cancelled === true) abort.abort()
    cancellationToken?.once('cancel', () => { abort.abort() })

    let currentUrl = new URL(candidate.downloadPath, candidate.origin)
    let response: Response | undefined
    for (let hop = 0; hop < 6; hop++) {
      const headers = currentUrl.origin === candidate.origin ? this.authHeaders() : {}
      const res = await fetchFn(currentUrl, { method: 'GET', headers, redirect: 'manual', signal: abort.signal })
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (location === null || location === '') throw new Error('desktop update: redirect missing Location header')
        currentUrl = validateDesktopUpdateRedirectUrl(new URL(location, currentUrl).toString(), this.options.allowLoopbackHttp)
        continue
      }
      response = res
      break
    }
    if (response === undefined) throw new Error('desktop update: too many redirects')
    if (!response.ok || response.body === null) {
      throw Object.assign(new Error(`HTTP ${String(response.status)} while downloading macOS DMG`), { statusCode: response.status })
    }

    const dir = this.options.downloadsDir()
    await mkdir(dir, { recursive: true })
    const safeFilename = candidate.filename.replace(/[\\/]/g, '_')
    const finalPath = join(dir, safeFilename)
    const partPath = `${finalPath}.part-${String(Date.now())}`

    const total = Number(response.headers.get('content-length') ?? candidate.expectedSize ?? 0)
    const sha256 = createHash('sha256')
    const sha512 = createHash('sha512')
    let transferred = 0
    const writer = createWriteStream(partPath)

    try {
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const buf = Buffer.from(value)
        sha256.update(buf)
        sha512.update(buf)
        transferred += buf.length
        if (!writer.write(buf)) {
          await new Promise<void>((resolve, reject) => {
            writer.once('drain', resolve)
            writer.once('error', reject)
          })
        }
        const percent = total > 0 ? Math.min(99.9, (transferred / total) * 100) : 0
        const progress: ProgressInfo = { total, delta: buf.length, transferred, percent, bytesPerSecond: 0 }
        this.emit('download-progress', progress)
      }
      await new Promise<void>((resolve, reject) => {
        writer.once('error', reject)
        writer.end(() => { resolve() })
      })

      const actualSha256 = sha256.digest('hex')
      const actualSha512 = sha512.digest('base64')
      if (candidate.expectedSha256 !== '' && actualSha256 !== candidate.expectedSha256) {
        throw new Error('desktop update: downloaded macOS DMG SHA-256 mismatch')
      }
      if (candidate.expectedSha512 !== '' && actualSha512 !== candidate.expectedSha512) {
        throw new Error('desktop update: downloaded macOS DMG SHA-512 mismatch')
      }
      await rename(partPath, finalPath)
      this.downloadedFilePath = finalPath
      const info: UpdateInfo = {
        version: candidate.version,
        files: [],
        path: finalPath,
        sha512: actualSha512,
        releaseDate: new Date().toISOString(),
      }
      this.emit('download-progress', { total, delta: 0, transferred, percent: 100, bytesPerSecond: 0 } satisfies ProgressInfo)
      this.emit('update-downloaded', info)
      return [finalPath]
    } catch (error) {
      writer.destroy()
      await rm(partPath, { force: true }).catch(() => undefined)
      throw error
    }
  }

  /**
   * Open the downloaded DMG in Finder so the user can drag the updated app into /Applications.
   */
  quitAndInstall(): void {
    const filePath = this.downloadedFilePath
    if (filePath === undefined) {
      this.emit('error', new Error('desktop update: macOS DMG is not ready'))
      return
    }
    void this.options.openInstaller(filePath).then((errorMessage) => {
      if (errorMessage !== '') this.emit('error', new Error(`desktop update: could not open DMG: ${errorMessage}`))
    }).catch((error: unknown) => {
      this.emit('error', error instanceof Error ? error : new Error(String(error)))
    })
  }

  /** Discard prepared candidate and temp state on channel change. */
  async discard(): Promise<void> {
    this.candidate = undefined
    this.downloadedFilePath = undefined
  }

  private authHeaders(): Record<string, string> {
    const headers: Record<string, string> = {}
    if (this.requestHeaders !== null) {
      for (const [k, v] of Object.entries(this.requestHeaders)) {
        if (typeof v === 'string') headers[k] = v
      }
    }
    return headers
  }

  private buildCheckResult(version: string, available: boolean): UpdateCheckResult {
    return {
      isUpdateAvailable: available,
      versionInfo: { version, files: [], path: '', sha512: '', releaseDate: '' },
      updateInfo: { version, files: [], path: '', sha512: '', releaseDate: '' },
      cancellationToken: new UpdaterCancellationToken(),
    }
  }
}
