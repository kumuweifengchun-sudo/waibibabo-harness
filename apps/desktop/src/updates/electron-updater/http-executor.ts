/** Electron-native inactivity deadlines, safe cross-origin redirects, and Ed25519 manifest verification. */
import type { OutgoingHttpHeaders, RequestOptions } from 'node:http'
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js'
import type { ClientRequest, IncomingMessage } from 'electron'
import {
  isDesktopFeedManifestPath,
  validateDesktopUpdateRedirectUrl,
  verifyEd25519ManifestSignature,
} from '../manifest-signature.ts'

/** Optional platform-update security settings attached to the updater transport. */
export interface DesktopUpdateTransportOptions {
  /** Base64 or PEM Ed25519 public key; when non-empty, YAML manifests must carry a valid signature header. */
  readonly publicKey?: string | undefined
  /** Permit loopback HTTP redirects in local development tests. */
  readonly allowLoopbackHttp?: boolean | undefined
}

function headerString(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value[0]
  return undefined
}

function requestOrigin(options: RequestOptions): string | undefined {
  const protocol = options.protocol ?? 'https:'
  const host = options.host ?? (options.hostname ? `${options.hostname}${options.port ? `:${String(options.port)}` : ''}` : undefined)
  if (host === undefined) return undefined
  try { return new URL(`${protocol}//${host}`).origin } catch { return undefined }
}

/** Retains electron-updater transport and proxy handling while bounding silent connections and verifying manifests. */
export class DesktopUpdateHttpExecutor extends ElectronHttpExecutor {
  private readonly manifestSignatures = new WeakMap<RequestOptions, string | undefined>()

  /**
   * @param idleTimeoutMs - Maximum silence before headers or between response chunks, not a total download deadline.
   * @param proxyLogin - Existing updater login event forwarding.
   * @param security - Optional Ed25519 manifest verification and redirect policy.
   */
  constructor(
    private readonly idleTimeoutMs: number,
    proxyLogin?: ConstructorParameters<typeof ElectronHttpExecutor>[0],
    private readonly security: DesktopUpdateTransportOptions = {},
  ) {
    super(proxyLogin)
    if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs < 1000 || idleTimeoutMs > 2_147_483_647) {
      throw new Error('desktop update: HTTP idle timeout must be an integer from 1000 through 2147483647')
    }
  }

  override createRequest(options: RequestOptions, callback: (response: IncomingMessage) => void): ClientRequest {
    const publicKey = this.security.publicKey?.trim() ?? ''
    if (publicKey === '' || !isDesktopFeedManifestPath(options.path)) {
      return super.createRequest(options, callback)
    }
    return super.createRequest(options, (response: IncomingMessage) => {
      if (response.statusCode === 200) {
        this.manifestSignatures.set(options, headerString(response.headers['x-desktop-update-signature']))
      }
      callback(response)
    })
  }

  override async doApiRequest(
    options: RequestOptions,
    cancellationToken: Parameters<ElectronHttpExecutor['doApiRequest']>[1],
    requestProcessor: Parameters<ElectronHttpExecutor['doApiRequest']>[2],
    redirectCount?: number,
  ): Promise<string> {
    const data = await super.doApiRequest(options, cancellationToken, requestProcessor, redirectCount)
    const publicKey = this.security.publicKey?.trim() ?? ''
    if (publicKey !== '' && isDesktopFeedManifestPath(options.path)) {
      const signature = this.manifestSignatures.get(options)
      this.manifestSignatures.delete(options)
      if (typeof data !== 'string' || data.length === 0) {
        throw new Error('desktop update: received empty update manifest')
      }
      verifyEd25519ManifestSignature(publicKey, data, signature)
    }
    return data
  }

  override addErrorAndTimeoutHandlers(request: ClientRequest, reject: (error: Error) => void): void {
    // The upstream socket timer is for Node HTTP; Electron ClientRequest has response/close events instead.
    super.addErrorAndTimeoutHandlers(request, reject, this.idleTimeoutMs)
    let response: IncomingMessage | undefined
    let timer: ReturnType<typeof setTimeout>
    const stop = (): void => {
      clearTimeout(timer)
      request.off('response', onResponse)
      request.off('abort', stop)
      request.off('error', stop)
      response?.off('data', refresh)
      response?.off('end', stop)
      response?.off('error', stop)
    }
    const refresh = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        stop()
        reject(Object.assign(new Error('Desktop update connection timed out'), { code: 'ETIMEDOUT' }))
        request.abort()
      }, this.idleTimeoutMs)
    }
    const onResponse = (incoming: IncomingMessage): void => {
      response = incoming
      response.on('data', refresh)
      response.once('end', stop)
      response.once('error', stop)
      refresh()
    }
    request.once('response', onResponse)
    // Electron 44 can emit writable close after finish, before response headers arrive.
    request.once('abort', stop)
    request.once('error', stop)
    refresh()
  }

  override addRedirectHandlers(
    request: ClientRequest,
    options: RequestOptions,
    reject: (error: Error) => void,
    redirectCount: number,
    handler: (options: RequestOptions) => void,
  ): void {
    request.on('redirect', (_statusCode: number, _method: string, redirectUrl: string) => {
      request.abort()
      if (redirectCount > this.maxRedirects) {
        reject(this.createMaxRedirectError())
        return
      }
      try {
        const parsed = validateDesktopUpdateRedirectUrl(redirectUrl, this.security.allowLoopbackHttp)
        const nextOptions = ElectronHttpExecutor.prepareRedirectUrlOptions(parsed.toString(), options)
        const fromOrigin = requestOrigin(options)
        if (fromOrigin !== parsed.origin && nextOptions.headers !== undefined && !Array.isArray(nextOptions.headers)) {
          // Strip Authorization across origins so private R2/S3 presigned URLs never receive or reject Bearer tokens.
          const sanitized: OutgoingHttpHeaders = {}
          for (const [name, value] of Object.entries(nextOptions.headers)) {
            if (value === undefined) continue
            const lower = name.toLowerCase()
            if (lower === 'authorization' || lower === 'cookie' || lower === 'proxy-authorization') continue
            sanitized[name] = value
          }
          nextOptions.headers = sanitized
        }
        handler(nextOptions)
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }
}
