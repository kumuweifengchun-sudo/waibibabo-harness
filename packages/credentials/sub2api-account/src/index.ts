/** Sub2API account operations and group-scoped model registration for a local Host. */
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { LlmError, resolveImageAttachmentAccess, type AdapterRegistrationHandle, type GenerateOptions, type LlmModelInfo, type PreparedAdapterCall, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { resolveProfiles, type ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai/config'
import { authContextFrom, credentialStoreFrom } from '@deepseek-ai/dsh-llm-pi-ai/auth'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { z } from 'zod'
import { Config, platformOrigin } from './config.ts'
import { AccountError, PlatformClient, parse, tokenResponse, type PlatformRequestOptions } from './http.ts'
import { createAttempt, type SignInAttempt } from './sign-in.ts'
import { RegistrationFlow, registrationOptions } from './registration.ts'
import type { DesktopUpdateAuthSession, RegistrationId, RegistrationInput, RegistrationOptions } from './types.ts'
import { modelProtocol, protocolBaseURL } from './model-protocol.ts'
import { groupModelProvider, parseAccountGroupProvider } from './model-provider.ts'
import { antigravityBase, enrichModelCatalog, platformModelsResponse as modelsResponse, withModelCapabilities, type PlatformModelCatalog as ModelCatalog } from './model-capabilities.ts'
import { geminiTokenCounter } from './gemini-count.ts'
import { migrateModelOverrides } from './model-migration.ts'
import { isVideoCatalogEntry, isVideoModel } from './media-models.ts'
import { storedMediaTask } from './media-tasks.ts'
import { Sub2apiMedia } from './media-service.ts'
export { Sub2apiMedia } from './media-service.ts'
import { registerMediaTools, type MediaToolsHandle } from './media-tools.ts'
import type { MediaTask } from './platform-types.ts'
import { effectiveContextWindow, modelLimitsSchema, parseModelLimits, resolveModelCapacity } from './model-limits.ts'
import { usagePage, usageParameters } from './usage.ts'
import { detectGateway, gatewayEndpoints, type GatewayRoute } from './gateways.ts'
import { ResponsesTransport } from './responses-transport.ts'
import { imageRequest, imageResult } from './images.ts'
import { businessQrImageDataUrl, businessSuffix, checkoutView, dailyCheckInStatus, orderPage, orderRequest, paymentLaunch, paymentOrder, platformId, platformPageQuery, rechargeBatch, rechargeBatchOffer, rechargeBatchRequest, rechargeBatches, rechargeQuoteBody, subscriptions } from './commerce.ts'
import { invoiceAmount, invoiceDownload, invoiceForm, invoicePage, invoiceQuote, invoiceView } from './invoices.ts'
import type { CheckoutView, DailyCheckInStatus, GatewayEndpoint, GatewayId, GatewayView, ImageRequest, ImageResult, InvoiceFileId, InvoiceId, InvoicePage,
  InvoiceQuote, InvoiceRequest, InvoiceView, OrderPage, OrderRequest, PaymentLaunch, PaymentOrder, PaymentOrderId, PlatformFile,
  PaymentChannelId, PlatformPageQuery, PlatformResult, RechargeBatch, RechargeBatchAction, RechargeBatchId, RechargeOffer, SubscriptionView } from './platform-types.ts'
import type { AccountConnectionView, AccountFailure, AccountGroup, AccountView, MediaFeaturesView, ModelLimits, ModelProtocolChoice,
  ModelTransport, Sub2apiGroupId, Sub2apiUserId, UsageQuery, UsageResult } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sub2apiAccount: Sub2apiAccount
    /** Recoverable image and video tasks owned by the signed-in desktop grant. */
    sub2apiMedia: Sub2apiMedia
  }
}

const RECORD = brandString<CredentialKey>('sub2api-account/desktop')
const CONNECTION_RECORD = brandString<CredentialKey>('sub2api-account/connection')
const CATALOG_RECORD = brandString<CredentialKey>('sub2api-account/catalog')
const CODEX_MANIFEST_CLIENT_VERSION = '0.177.3'
const storedConnection = z.object({
  issuer: z.string(),
  origin: z.string().nullable(),
  deviceId: z.string().min(1).max(64).optional(),
  imageGenerationEnabled: z.boolean().optional(),
  videoGenerationEnabled: z.boolean().optional(),
})
const protocolSchema = z.enum(['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'])
const transportSchema = z.enum(['sse', 'websocket'])
const storedSession = z.object({
  issuer: z.string(), clientId: z.string().min(1), accessToken: z.string().min(1), refreshToken: z.string().min(1),
  expiresAt: z.number(), groupId: z.string().regex(/^[1-9]\d*$/).nullable(),
  hiddenGroups: z.array(z.string().regex(/^[1-9]\d*$/)).optional(),
  protocolOverrides: z.record(z.string(), z.record(z.string(), protocolSchema)).optional(),
  modelTransportOverrides: z.record(z.string(), z.record(z.string(), transportSchema)).optional(),
  modelLimits: modelLimitsSchema.optional(),
  groupLimitOverrides: z.record(z.string(), modelLimitsSchema).optional(),
  modelLimitOverrides: z.record(z.string(), z.record(z.string(), modelLimitsSchema)).optional(),
  mediaTasks: z.array(storedMediaTask).optional(),
  gatewayOrigin: z.string().optional(), gatewayInsecureAllowed: z.boolean().optional(),
})
type StoredSession = z.infer<typeof storedSession>
const storedRecord = z.union([storedSession, z.object({ issuer: z.string(), signedOut: z.literal(true) })])
const storedCatalog = z.object({
  issuer: z.string(),
  userId: z.string().min(1),
  etag: z.string().nullable().optional(),
  activeInferenceOrigin: z.string().optional(),
  profile: z.object({ id: z.string().min(1), name: z.string(), email: z.string(), balance: z.number() }),
  groups: z.array(z.object({
    id: z.string().regex(/^[1-9]\d*$/), name: z.string(), platform: z.string(),
    imageGeneration: z.boolean(), videoGeneration: z.boolean().optional(),
    antigravityOnly: z.boolean().optional(),
  })),
  gateways: z.array(z.object({
    id: z.string(), name: z.string(), origin: z.string(), description: z.string(), insecure: z.boolean(),
  })).optional(),
  catalogs: z.record(z.string(), modelsResponse.shape.data),
})
const desktopSnapshotResponse = z.object({
  gateways: z.unknown(),
  groups: z.array(z.object({
    id: z.number().int().positive(), name: z.string(), platform: z.string(), allow_image_generation: z.boolean().optional(),
    antigravity_only: z.boolean().optional(),
  })),
  models: z.record(z.string(), modelsResponse.shape.data),
})
const profileResponse = z.object({
  id: z.number().int().positive(), email: z.string(), username: z.string().optional(), balance: z.number(),
})
const publicFeatureSettings = z.object({
  invoice_enabled: z.boolean().optional(),
})
const groupsResponse = z.array(z.object({ id: z.number().int().positive(), name: z.string(), platform: z.string(),
  allow_image_generation: z.boolean().optional(), antigravity_only: z.boolean().optional() }))
const usageResponse = z.object({
  today_requests: z.number(), today_actual_cost: z.number(), total_requests: z.number(), total_actual_cost: z.number(),
})
const leaseResponse = z.object({
  id: z.number().int().positive(), key: z.string().min(1),
  group_id: z.number().int().positive(), expires_at: z.iso.datetime({ offset: true }),
})
const updateSessionResponse = z.object({
  token: z.string().min(1),
  expires_at: z.iso.datetime({ offset: true }),
})
const passwordResponse = z.union([
  z.object({ requires_2fa: z.literal(true), temp_token: z.string().min(1) }),
  z.object({ access_token: z.string().min(1), refresh_token: z.string().optional() }),
])

function settled<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason
  return result.value
}

const IMAGE_PLATFORMS = new Set(['openai', 'grok', 'composite'])

function mapGroups(groups: z.infer<typeof groupsResponse>): AccountGroup[] {
  return groups.map(group => ({
    id: String(group.id) as Sub2apiGroupId, name: group.name, platform: group.platform,
    imageGeneration: group.allow_image_generation === true && IMAGE_PLATFORMS.has(group.platform),
    videoGeneration: group.allow_image_generation === true && (group.platform === 'minimax' || group.platform === 'composite'),
    ...(group.platform === 'antigravity' && group.antigravity_only === true ? { antigravityOnly: true } : {}),
  }))
}

function selectDefaultGroup(groups: readonly AccountGroup[], preferred?: string | null): Sub2apiGroupId | null {
  const retained = preferred !== undefined && preferred !== null
    ? groups.find(group => group.id === preferred)?.id
    : undefined
  return retained ?? groups.find(group => group.antigravityOnly !== true)?.id ?? groups[0]?.id ?? null
}

function formatClientRestrictedMessage(rawMessage: string, group?: AccountGroup): string {
  const target = group === undefined ? '当前分组' : `当前分组「${group.name}」`
  if (/antigravity_client_only|official\s+antigravity\s+clients/iu.test(rawMessage) || group?.antigravityOnly === true) {
    return `${target}仅限官方 Antigravity 客户端调用（403），暂不支持在 WSS 中使用，请切换到其他模型分组或联系管理员关闭客户端限制`
  }
  if (/claude\s+code\s+clients/iu.test(rawMessage)) {
    return `${target}仅限 Claude Code 客户端调用（403），暂不支持在 WSS 中使用，请切换到其他模型分组`
  }
  if (/codex\s+official\s+clients|codex_client_not_allowed|codex\s+clients\s+are\s+not\s+allowed/iu.test(rawMessage)) {
    return `${target}触发了 Codex 客户端限制（403），暂不支持在 WSS 中使用，请切换到其他模型分组`
  }
  return `${target}开启了客户端访问限制（403），暂不支持在 WSS 中调用，请切换到其他模型分组`
}

class PlatformPiAiAdapter extends PiAiAdapter {
  constructor(
    options: ConstructorParameters<typeof PiAiAdapter>[0],
    private readonly listForProvider: (provider: string) => readonly LlmModelInfo[],
    private readonly groupForProvider: (provider: string) => AccountGroup | undefined,
  ) {
    super(options)
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve(this.listForProvider(provider))
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const prepared = await super.prepareCall(provider, model, signal)
    return {
      ...prepared,
      stream: options => this.formatFailures(options.provider, prepared.stream(options)),
    }
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.formatFailures(options.provider, super.stream(options))
  }

  private async * formatFailures(provider: string, chunks: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    const group = this.groupForProvider(provider)
    try {
      for await (const chunk of chunks) {
        if (chunk.type === 'finish' && chunk.reason.kind === 'error' && chunk.reason.failure.code === 'CLIENT_RESTRICTED') {
          yield {
            ...chunk,
            reason: {
              kind: 'error',
              failure: {
                ...chunk.reason.failure,
                message: formatClientRestrictedMessage(chunk.reason.failure.message, group),
              },
            },
          }
          continue
        }
        yield chunk
      }
    } catch (error: unknown) {
      if (error instanceof LlmError && error.code === 'CLIENT_RESTRICTED') {
        throw new LlmError(formatClientRestrictedMessage(error.message, group), 'CLIENT_RESTRICTED', {
          ...error.failure,
          cause: error,
        })
      }
      throw error
    }
  }
}

/** Owns account credentials, browser attempts and the model routes they authorize. */
export class Sub2apiAccount extends TypertRemoteService {
  static inject = ['credentials', 'webServer', 'llm']
  static Config = Config
  private readonly options: ReturnType<typeof Config>
  private http: PlatformClient
  private readonly issuer: string
  private readonly accountOrigins: readonly string[]
  private accountOrigin: string | null = null
  private deviceId: string | undefined
  private imageGenerationEnabled = true
  private videoGenerationEnabled = true
  private invoiceEnabled = true
  private mediaTools: MediaToolsHandle | undefined
  private desktopCatalogUnsupported = false
  private desktopSnapshotUnsupported = false
  private connectionChanging = false
  private readonly defaultModelLimits: ModelLimits
  private readonly lifetime = new AbortController()
  private readonly listeners = new Set<() => void>()
  private readonly operations = new Set<Promise<unknown>>()
  private readonly adapter: PiAiAdapter
  private readonly responses: ResponsesTransport
  private readonly owner: Context
  private profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile> = new Map()
  private catalog: ModelCatalog = []
  private readonly groupCatalogs = new Map<Sub2apiGroupId, ModelCatalog>()
  private catalogEtag: string | null = null
  private activeInferenceOrigin: string | undefined
  private restoredFromCache = false
  private revalidatedAfterRestore = false
  private revalidatingCatalog = false
  private registration: AdapterRegistrationHandle | undefined
  private session: StoredSession | undefined
  private attempt: SignInAttempt | undefined
  private revision = 0
  private selectionRevision = 0
  private tokenFlight: Promise<string> | undefined
  private readonly leaseFlights = new Map<Sub2apiGroupId, Promise<string>>()
  private readonly leases = new Map<Sub2apiGroupId, { key: string; expiresAt: number }>()
  private gateways: readonly GatewayEndpoint[] | undefined
  private readonly modelGateways = new Map<Sub2apiGroupId, PlatformClient>()
  private readonly gatewayFlights = new Map<Sub2apiGroupId, Promise<GatewayRoute>>()
  private imageCreating = false
  private refreshingBalance = false
  private orderCreating = false
  private readonly signup = new RegistrationFlow()
  private signupBusy = false
  private view: AccountView
  private initialization: Promise<void> | undefined

  /** @param ctx - local Host with credentials, HTTP callbacks and model registration. @param config - public deployment settings. */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'sub2apiAccount')
    this.owner = ctx
    this.options = Config(config)
    this.defaultModelLimits = parseModelLimits({ contextWindow: this.options.defaultContextWindow,
      maxOutputTokens: this.options.defaultMaxTokens,
      maxInputTokens: config.defaultMaxInputTokens ?? this.options.defaultContextWindow - this.options.defaultMaxTokens })
    this.issuer = platformOrigin(this.options.platformOrigin, this.options.allowLoopbackHttp)
    this.accountOrigins = [...new Set([this.issuer,
      ...this.options.accountOrigins.map(value => platformOrigin(value, this.options.allowLoopbackHttp))])]
    this.http = this.accountClient()
    this.view = { productName: this.options.productName, platformOrigin: this.issuer, connection: this.connectionView(), mediaFeatures: this.mediaFeaturesView(), invoiceEnabled: this.invoiceEnabled, status: 'signed-out', authorizationUrl: null,
      profile: null, groups: [], selectedGroup: null, hiddenGroups: [], models: [], modelProtocols: [],
      imageUploadLimits: { maxCount: this.options.imageReferenceMaxCount, maxBytes: this.options.imageReferenceLimitBytes },
      mediaPollIntervalMs: this.options.mediaPollIntervalMs,
      modelLimits: this.defaultModelLimits, modelLimitOverrides: {}, balanceStale: false, usage: null, usageError: null, error: null }
    this.responses = new ResponsesTransport(this.options, this.lifetime.signal)
    const media = new Sub2apiMedia(ctx, {
      owner: () => this.mediaOwner(), group: id => this.view.groups.find(group => group.id === id),
      run: (operation, mutation) => this.feature(operation, mutation),
      gateway: async (group, owner) => {
        const { client } = await this.gatewayRoute(group)
        const token = await this.key(group)
        if (this.mediaOwner() !== owner) throw new AccountError('authorization')
        return { client, token }
      },
      videoModels: async (group, signal) => {
        const catalog = await this.groupCatalogOnly(group, signal)
        return catalog.filter(isVideoCatalogEntry).map(model => model.id)
      },
      receipts: (owner, change) => this.mediaReceipts(owner, change), uploadLimits: this.view.imageUploadLimits,
      timeoutMs: this.options.imageTimeoutMs, responseBytes: this.options.imageResponseLimitBytes,
    })
    ctx.inject(['tools', 'fs', 'workingDirectory'], (child) => {
      const handle = registerMediaTools(child, {
        isSignedIn: () => this.view.status === 'signed-in' && this.session !== undefined,
        isImageEnabled: () => this.imageGenerationEnabled,
        isVideoEnabled: () => this.videoGenerationEnabled,
        groups: () => this.view.groups,
        selectedGroup: () => this.view.selectedGroup,
        imageUploadLimits: () => this.view.imageUploadLimits,
        mediaPollIntervalMs: () => this.options.mediaPollIntervalMs,
        mediaOutputDir: () => this.options.mediaOutputDir,
        videoToolTimeoutMs: () => this.options.videoToolTimeoutMs,
        imageTimeoutMs: () => this.options.imageTimeoutMs,
        mediaDownloadLimitBytes: () => this.options.mediaDownloadLimitBytes,
        getImageModels: (groupId, signal) => this.getImageModels(groupId, signal),
        getVideoModels: (groupId, signal) => media.videoModels(groupId, signal),
        generateImages: (input, signal) => this.generateImagesForTool(input, signal),
        submitTask: (submission, signal) => media.submitForTool(submission, signal),
        pollTask: (key, signal) => media.poll(key, signal),
      })
      this.mediaTools = handle
      child.effect(() => () => {
        if (this.mediaTools === handle) this.mediaTools = undefined
      }, 'sub2api-account: media tools handle')
    })
    this.adapter = new PlatformPiAiAdapter({
      profiles: () => this.profiles,
      prepareHeaders: (request, headers) => {
        if (request.purpose !== undefined) {
          headers.set('x-codex-turn-metadata', JSON.stringify({ request_kind: request.purpose.replaceAll('-', '_') }))
        }
        return headers
      },
      responsesFetch: (request, reportFailure) => this.responses.fetchFor(
        request.baseURL,
        request.purpose === 'session-title' ? undefined : request.sessionId,
        reportFailure,
        request.purpose === 'session-title' ? 'sse' : this.modelTransport(request.model, this.providerGroup(request.provider)),
      ),
      resolveApiKey: async (provider) => {
        const groupId = this.providerGroup(provider)
        if (this.lifetime.signal.aborted || this.session === undefined || groupId === undefined) {
          throw new LlmError('请登录平台账号并选择模型分组', 'MISSING_CREDENTIAL')
        }
        try { return await this.key(groupId) } catch { throw new LlmError('请刷新平台账号后重试模型请求', 'MISSING_CREDENTIAL') }
      },
      auth: { credentials: credentialStoreFrom(ctx), authContext: authContextFrom(ctx) },
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, path => ctx.get('fs')?.processPathFromHostPath(path), ref),
    }, (provider) => {
      if (this.lifetime.signal.aborted || this.session === undefined || this.providerGroup(provider) === undefined) return []
      const profile = this.profiles.get(provider)
      const models = profile?.piProvider?.getModels() ?? []
      return models.map(model => ({ provider, id: model.id, name: model.name, inputModalities: [...model.input] }))
    }, (provider) => {
      const groupId = this.providerGroup(provider)
      return groupId === undefined ? undefined : this.view.groups.find(group => group.id === groupId)
    })
    ctx.effect(() => async () => {
      this.lifetime.abort()
      this.attempt?.close()
      this.changed()
      await this.responses.dispose()
      await Promise.allSettled([...this.operations])
      this.registration?.()
    }, 'sub2api-account: request and model lifetime')
    ctx.effect(() => {
      const timer = setInterval(() => { void this.track(this.refreshBalance()) }, this.options.accountRefreshIntervalMs)
      timer.unref()
      return () => { clearInterval(timer) }
    }, 'sub2api-account: automatic balance refresh')
    ctx.effect(() => {
      const timer = setInterval(() => { void this.track(this.revalidateCatalog()) }, this.options.catalogRefreshIntervalMs)
      timer.unref()
      return () => { clearInterval(timer) }
    }, 'sub2api-account: conditional catalog revalidation')
  }

  [Service.init](): Promise<void> {
    this.initialization = this.track(this.restore())
    return this.initialization
  }

  private async restore(): Promise<void> {
    const [connection, record, catalogRecord] = await this.storage(() => Promise.all([
      this.ctx.credentials.readRecord(CONNECTION_RECORD),
      this.ctx.credentials.readRecord(RECORD),
      this.ctx.credentials.readRecord(CATALOG_RECORD),
    ]))
    if (this.lifetime.signal.aborted) return
    if (connection !== undefined) {
      if (connection.kind !== 'grant') throw new AccountError('storage')
      const selected = parse(storedConnection, connection.payload)
      if (selected.issuer === this.issuer) {
        this.accountOrigin = selected.origin
        this.deviceId = selected.deviceId
        this.imageGenerationEnabled = selected.imageGenerationEnabled ?? true
        this.videoGenerationEnabled = selected.videoGenerationEnabled ?? true
        this.http = this.accountClient()
        this.mediaTools?.reconcile()
        this.publish({ connection: this.connectionView(), mediaFeatures: this.mediaFeaturesView() })
      }
    }
    if (record === undefined) return
    if (record.kind !== 'grant') throw new AccountError('storage')
    const session = parse(storedRecord, record.payload)
    if ('signedOut' in session) return
    if (session.issuer !== this.http.origin) {
      await this.clearRecord(session.clientId)
      return
    }
    this.session = session
    const hidden = (session.hiddenGroups ?? []) as Sub2apiGroupId[]
    if (catalogRecord?.kind === 'grant') {
      const parsed = storedCatalog.safeParse(catalogRecord.payload)
      if (parsed.success && parsed.data.issuer === session.issuer) {
        const cached = parsed.data
        this.catalogEtag = cached.etag ?? null
        this.gateways = cached.gateways as readonly GatewayEndpoint[] | undefined
        for (const [id, entries] of Object.entries(cached.catalogs)) {
          this.groupCatalogs.set(id as Sub2apiGroupId, entries)
        }
        const groups = cached.groups.map(group => ({
          id: group.id as Sub2apiGroupId, name: group.name, platform: group.platform,
          imageGeneration: group.imageGeneration && IMAGE_PLATFORMS.has(group.platform),
          ...(group.videoGeneration !== undefined && { videoGeneration: group.videoGeneration }),
          ...(group.platform === 'antigravity' && group.antigravityOnly === true && { antigravityOnly: true }),
        }))
        const selected = selectDefaultGroup(groups, session.groupId)
        const inferenceOrigin = this.cachedInferenceOrigin(cached.activeInferenceOrigin)
        if (inferenceOrigin !== undefined) {
          this.publish({
            status: 'signed-in', selectedGroup: selected, hiddenGroups: hidden, groups,
            profile: {
              id: cached.profile.id as Sub2apiUserId, name: cached.profile.name,
              email: cached.profile.email, balance: cached.profile.balance,
            },
          })
          const client = new PlatformClient(inferenceOrigin, this.options.requestTimeoutMs, this.lifetime.signal)
          if (selected !== null) this.modelGateways.set(selected, client)
          await this.applyLoadedCatalogs(client, inferenceOrigin)
          this.restoredFromCache = true
          return
        }
      }
    }
    this.publish({ status: 'signed-in', selectedGroup: session.groupId as Sub2apiGroupId | null, hiddenGroups: hidden })
  }

  private cachedInferenceOrigin(cachedActive?: string): string | undefined {
    const endpoints = this.gateways
    if (endpoints === undefined) return this.session?.gatewayOrigin === undefined ? cachedActive : undefined
    if (this.session?.gatewayOrigin !== undefined) {
      const chosen = endpoints.find(endpoint => endpoint.origin === this.session?.gatewayOrigin)
      if (chosen === undefined) return undefined
      if (chosen.insecure && chosen.origin !== this.issuer && this.session.gatewayInsecureAllowed !== true) return undefined
      return chosen.origin
    }
    const origins = this.allowedAutoGatewayOrigins(endpoints)
    if (origins.length === 1) return origins[0]
    return cachedActive !== undefined && origins.includes(cachedActive) ? cachedActive : undefined
  }

  private connectionView(): AccountConnectionView {
    return { origins: this.accountOrigins, selected: this.accountOrigin, active: this.http.activeOrigin }
  }

  private accountClient(): PlatformClient {
    const client = new PlatformClient(this.issuer, this.options.requestTimeoutMs, this.lifetime.signal, {
      origins: this.accountOrigins.filter(origin => origin !== this.issuer), selected: this.accountOrigin,
      timeoutMs: this.options.connectionProbeTimeoutMs,
      changed: () => { if (this.http === client) this.publish({ connection: this.connectionView() }) },
    })
    return client
  }

  private mediaFeaturesView(): MediaFeaturesView {
    return {
      imageGenerationEnabled: this.imageGenerationEnabled,
      videoGenerationEnabled: this.videoGenerationEnabled,
    }
  }

  private async saveConnectionRecord(origin: string | null, deviceId: string): Promise<void> {
    await this.storage(() => this.ctx.credentials.modifyRecord(CONNECTION_RECORD, () => Promise.resolve({
      kind: 'grant',
      payload: {
        issuer: this.issuer,
        origin,
        deviceId,
        imageGenerationEnabled: this.imageGenerationEnabled,
        videoGenerationEnabled: this.videoGenerationEnabled,
      },
    })))
  }

  /** Enable or disable WSS image and video generation features (sidebar panels and chat tools).
   * @param features - Updated enablement flags persisted per device.
   * @returns updated account view reflecting the active media feature flags.
   */
  @Remote
  setMediaFeatures(features: MediaFeaturesView): Promise<AccountView> {
    return this.report(async () => {
      if (typeof features.imageGenerationEnabled !== 'boolean' || typeof features.videoGenerationEnabled !== 'boolean') {
        throw new AccountError('validation')
      }
      const deviceId = this.deviceId ?? randomUUID()
      const previousImage = this.imageGenerationEnabled
      const previousVideo = this.videoGenerationEnabled
      this.imageGenerationEnabled = features.imageGenerationEnabled
      this.videoGenerationEnabled = features.videoGenerationEnabled
      try {
        await this.saveConnectionRecord(this.accountOrigin, deviceId)
      } catch (error) {
        this.imageGenerationEnabled = previousImage
        this.videoGenerationEnabled = previousVideo
        throw error
      }
      this.deviceId = deviceId
      this.mediaTools?.reconcile()
      this.publish({ mediaFeatures: this.mediaFeaturesView(), error: null })
    })
  }

  /** Save the device's account connection independently of model routes and login credentials.
   * @param origin - A configured account origin, or null for automatic detection.
   * @returns updated routing state; an unavailable manual selection stays saved for explicit repair.
   */
  @Remote
  setAccountOrigin(origin: string | null): Promise<AccountView> {
    return this.report(async () => {
      if (this.attempt !== undefined || this.signupBusy || this.connectionChanging) throw new AccountError('busy')
      if (origin !== null && !this.accountOrigins.includes(origin)) throw new AccountError('account-line-unavailable')
      this.connectionChanging = true
      try {
        const deviceId = this.deviceId ?? randomUUID()
        await this.saveConnectionRecord(origin, deviceId)
        this.deviceId = deviceId
        this.desktopCatalogUnsupported = false
        this.desktopSnapshotUnsupported = false
        this.accountOrigin = origin
        this.http = this.accountClient()
        this.publish({ connection: this.connectionView(), error: null })
        await this.http.connectionOrigin()
        if (this.session !== undefined) await this.refreshData()
      } finally { this.connectionChanging = false }
    })
  }

  private publish(patch: Partial<AccountView>): void {
    const group = patch.selectedGroup === undefined ? this.view.selectedGroup : patch.selectedGroup
    const hidden = (this.session?.hiddenGroups ?? []) as Sub2apiGroupId[]
    const groupLimit = group === null ? undefined : this.session?.groupLimitOverrides?.[group]
    const rawGroups = patch.groups ?? this.view.groups
    const groups = rawGroups.map((item) => {
      const catalog = this.groupCatalogs.get(item.id)
      const { modelCount: _previousCount, ...rest } = item
      return catalog === undefined ? rest : {
        ...rest, modelCount: catalog.filter(entry => !isVideoCatalogEntry(entry)).length,
      }
    })
    const { groupLimitOverride: _previousGroupLimit, ...base } = { ...this.view, ...patch, groups }
    this.view = {
      ...base, hiddenGroups: patch.hiddenGroups ?? hidden,
      modelLimits: this.session?.modelLimits ?? this.defaultModelLimits,
      modelLimitsCustomized: this.session?.modelLimits !== undefined,
      ...(groupLimit === undefined ? {} : { groupLimitOverride: groupLimit }),
      groupLimitOverrides: this.session?.groupLimitOverrides ?? {},
      modelLimitOverrides: this.session?.modelLimitOverrides?.[group ?? ''] ?? {},
    }
    this.changed()
  }

  private async storage<T>(action: () => Promise<T>): Promise<T> {
    try { return await action() } catch (error) {
      if (error instanceof AccountError) throw error
      throw new AccountError('storage')
    }
  }

  private changed(): void { for (const notify of this.listeners) notify() }

  private track<T>(operation: Promise<T>): Promise<T> {
    this.operations.add(operation)
    void operation.then(() => this.operations.delete(operation), () => this.operations.delete(operation))
    return operation
  }

  private async report(action: () => Promise<void>): Promise<AccountView> {
    const revision = this.revision
    try { await this.initialization; await this.track(action()) } catch (error) {
      if (!this.lifetime.signal.aborted && revision === this.revision) {
        this.publish({ error: error instanceof AccountError ? error.code : 'network' })
      }
    }
    return this.view
  }

  private providerGroup(provider: string): Sub2apiGroupId | undefined {
    const userId = this.view.profile?.id
    if (userId === undefined) return undefined
    const groupId = parseAccountGroupProvider(userId, provider)
    if (groupId === undefined || !this.view.groups.some(group => group.id === groupId)) return undefined
    return groupId
  }

  private clearModels(): void {
    this.responses.clear()
    this.catalog = []
    this.profiles = new Map()
    this.registration?.replace([])
    this.publish({ models: [], modelProtocols: [], effectiveModelLimits: {} })
  }

  private clearRoutes(): void {
    this.leases.clear()
    this.leaseFlights.clear()
    this.modelGateways.clear()
    this.gatewayFlights.clear()
    this.groupCatalogs.clear()
    this.catalogEtag = null
    this.activeInferenceOrigin = undefined
    this.restoredFromCache = false
    this.revalidatedAfterRestore = false
    this.clearModels()
  }

  private async saveCatalogCache(): Promise<void> {
    const profile = this.view.profile
    const session = this.session
    if (profile === null || session === undefined || this.lifetime.signal.aborted) return
    const payload = {
      issuer: session.issuer,
      userId: profile.id,
      etag: this.catalogEtag,
      ...(this.activeInferenceOrigin !== undefined && { activeInferenceOrigin: this.activeInferenceOrigin }),
      profile: { id: profile.id, name: profile.name, email: profile.email, balance: profile.balance },
      groups: this.view.groups.map(({ id, name, platform, imageGeneration, videoGeneration, antigravityOnly }) => ({
        id, name, platform, imageGeneration,
        ...(videoGeneration !== undefined && { videoGeneration }),
        ...(antigravityOnly === true && { antigravityOnly: true }),
      })),
      ...(this.gateways !== undefined && { gateways: this.gateways.map(endpoint => ({ ...endpoint })) }),
      catalogs: Object.fromEntries(this.groupCatalogs),
    }
    try {
      await this.ctx.credentials.modifyRecord(CATALOG_RECORD, () => Promise.resolve({ kind: 'grant', payload }))
    } catch (_cacheWriteError) { /* Catalog cache is advisory; live in-memory routes remain active. */ }
  }

  private async clearCatalogCache(): Promise<void> {
    try {
      await this.ctx.credentials.modifyRecord(CATALOG_RECORD, () => Promise.resolve(undefined))
    } catch (_cacheClearError) { /* Stale catalog cache is ignored when no matching session exists. */ }
  }

  private async save(session: StoredSession): Promise<void> {
    const revision = this.revision
    const record = await this.storage(() => this.ctx.credentials.modifyRecord(RECORD, (previous) => {
      if (revision !== this.revision || this.lifetime.signal.aborted) throw new AccountError('authorization')
      if (previous !== undefined) {
        if (previous.kind !== 'grant') throw new AccountError('storage')
        const stored = parse(storedRecord, previous.payload)
        if (!('signedOut' in stored)) {
          if (stored.clientId !== session.clientId || stored.issuer !== session.issuer) throw new AccountError('busy')
          return Promise.resolve({ kind: 'grant', payload: { ...stored, groupId: session.groupId } })
        }
      }
      return Promise.resolve({ kind: 'grant', payload: { ...session } })
    }))
    if (revision !== this.revision) throw new AccountError('authorization')
    if (record?.kind !== 'grant') throw new AccountError('storage')
    this.session = parse(storedSession, record.payload)
  }

  private async clearRecord(clientId: string | undefined): Promise<void> {
    await this.storage(() => this.ctx.credentials.modifyRecord(RECORD, (previous) => {
      if (previous === undefined) return Promise.resolve(undefined)
      if (previous.kind !== 'grant') throw new AccountError('storage')
      const current = parse(storedRecord, previous.payload)
      if ('signedOut' in current || current.clientId !== clientId) return Promise.resolve(undefined)
      return Promise.resolve({ kind: 'grant', payload: { issuer: current.issuer, signedOut: true } })
    }))
  }

  private mediaOwner(): string | undefined {
    return this.session && `${this.revision}/${this.session.clientId}`
  }

  private async mediaReceipts(owner: string, change?: (tasks: MediaTask[]) => MediaTask[]): Promise<MediaTask[]> {
    const read = (record: Awaited<ReturnType<Context['credentials']['readRecord']>>) => {
      if (record?.kind !== 'grant' || this.mediaOwner() !== owner) throw new AccountError('authorization')
      const session = parse(storedRecord, record.payload)
      if ('signedOut' in session || session.clientId !== this.session?.clientId || session.issuer !== this.issuer) throw new AccountError('authorization')
      return session
    }
    const tasks = (session: StoredSession) => (session.mediaTasks ?? []).map(task => ({
      ...task, groupId: task.groupId as Sub2apiGroupId, key: task.key as MediaTask['key'],
    }))
    const record = await this.storage(() => change === undefined ? this.ctx.credentials.readRecord(RECORD)
      : this.ctx.credentials.modifyRecord(RECORD, (previous) => {
        const session = read(previous)
        return Promise.resolve({ kind: 'grant', payload: { ...session, mediaTasks: change(tasks(session)).map(task => ({ ...task })) } })
      }))
    return tasks(read(record))
  }

  private async invalidate(current: StoredSession): Promise<void> {
    if (this.session?.clientId !== current.clientId) return
    this.revision++
    this.session = undefined
    this.clearRoutes()
    this.publish({ status: 'signed-out', profile: null, groups: [], selectedGroup: null, hiddenGroups: [], usage: null, usageError: null, error: 'authorization' })
    await this.clearRecord(current.clientId)
    await this.clearCatalogCache()
    try {
      await this.http.request('/api/v1/desktop/oauth/revoke', {
        body: new URLSearchParams({ client_id: current.clientId, token: current.refreshToken }), empty: true,
      })
    } catch (_revocationError) { /* Server rejection already invalidated the session; remote cleanup is best-effort. */ }
  }

  private async access(): Promise<string> {
    await this.initialization
    const current = this.session
    if (current === undefined) throw new AccountError('authorization')
    if (current.expiresAt - Date.now() > this.options.refreshLeewayMs) return current.accessToken
    if (this.tokenFlight !== undefined) return this.tokenFlight
    const revision = this.revision
    const flight = this.track((async () => {
      // The credential store serializes refresh rotation across Host processes.
      const record = await this.storage(() => this.ctx.credentials.modifyRecord(RECORD, async (previous) => {
        if (revision !== this.revision || previous?.kind !== 'grant') throw new AccountError('authorization')
        const latest = parse(storedRecord, previous.payload)
        if ('signedOut' in latest) throw new AccountError('authorization')
        if (latest.issuer !== current.issuer || latest.clientId !== current.clientId) throw new AccountError('authorization')
        if (latest.expiresAt - Date.now() > this.options.refreshLeewayMs) return undefined
        const result = parse(tokenResponse, await this.http.request('/api/v1/desktop/oauth/token', { body: new URLSearchParams({
          grant_type: 'refresh_token', client_id: latest.clientId, refresh_token: latest.refreshToken,
          resource: this.http.origin + '/api/v1/desktop', scope: 'desktop',
        }) }))
        if (revision !== this.revision) throw new AccountError('authorization')
        return { kind: 'grant', payload: { ...latest, accessToken: result.access_token, refreshToken: result.refresh_token, expiresAt: Date.now() + result.expires_in * 1000 } }
      }))
      if (revision !== this.revision || record?.kind !== 'grant') throw new AccountError('authorization')
      const next = parse(storedSession, record.payload)
      this.session = next
      return next.accessToken
    })())
    this.tokenFlight = flight
    try { return await flight } catch (error) {
      if (error instanceof AccountError && error.code === 'authorization' && revision === this.revision) await this.invalidate(current)
      throw error
    } finally { if (this.tokenFlight === flight) this.tokenFlight = undefined }
  }

  private async withAccess<T>(operation: (token: string) => Promise<T>): Promise<T> {
    const revision = this.revision
    const token = await this.access()
    try {
      const result = await operation(token)
      if (revision !== this.revision) throw new AccountError('authorization')
      return result
    } catch (error) {
      if (error instanceof AccountError && error.code === 'authorization' && revision === this.revision && this.session?.accessToken === token) {
        await this.invalidate(this.session)
      }
      throw error
    }
  }

  private authenticated(path: string, body?: object, signal?: AbortSignal,
    options: Pick<PlatformRequestOptions, 'method' | 'timeoutMs' | 'empty'> = {}): Promise<unknown> {
    return this.withAccess(token => this.http.request(path, { ...options, token,
      ...body === undefined ? {} : { body }, ...signal === undefined ? {} : { signal } }))
  }

  /**
   * Issue a short-lived update-only session for the Electron main process; never exposed on Remote RPC.
   * @param signal - Optional cancellation signal for the platform exchange.
   * @returns Active platform origin and scoped update token, or null when signed out.
   */
  async issueUpdateSession(signal?: AbortSignal): Promise<DesktopUpdateAuthSession | null> {
    await this.initialization
    if (this.session === undefined || this.view.status !== 'signed-in') return null
    const origin = await this.http.connectionOrigin()
    const result = parse(updateSessionResponse, await this.authenticated('/api/v1/desktop/updates/session', {}, signal))
    return { origin, token: result.token, expiresAt: result.expires_at }
  }

  private async key(groupId: Sub2apiGroupId | null = this.view.selectedGroup): Promise<string> {
    if (groupId === null || this.session === undefined || !this.view.groups.some(group => group.id === groupId)) throw new AccountError('authorization')
    const lease = this.leases.get(groupId)
    if (lease !== undefined && lease.expiresAt - Date.now() > this.options.refreshLeewayMs) return lease.key
    const pending = this.leaseFlights.get(groupId)
    if (pending !== undefined) return pending
    const revision = this.revision
    const flight = this.track((async () => {
      const result = parse(leaseResponse, await this.authenticated('/api/v1/desktop/key', { group_id: Number(groupId) }))
      if (revision !== this.revision || String(result.group_id) !== groupId) throw new AccountError('authorization')
      this.leases.set(groupId, { key: result.key, expiresAt: Date.parse(result.expires_at) })
      return result.key
    })())
    this.leaseFlights.set(groupId, flight)
    try { return await flight } finally { if (this.leaseFlights.get(groupId) === flight) this.leaseFlights.delete(groupId) }
  }

  private async loadModels(cached?: ModelCatalog): Promise<void> {
    const revision = this.revision
    const selectionRevision = this.selectionRevision
    const userId = this.view.profile?.id
    const selectedGroupId = this.view.selectedGroup
    if (userId === undefined || selectedGroupId === null || this.view.groups.length === 0) {
      this.clearModels()
      return
    }
    if (cached !== undefined) {
      this.groupCatalogs.set(selectedGroupId, cached)
    } else if (this.session?.gatewayOrigin !== undefined && !this.groupCatalogs.has(selectedGroupId)) {
      const { client, catalog } = await this.modelCatalog(selectedGroupId)
      if (revision !== this.revision || selectionRevision !== this.selectionRevision) return
      this.groupCatalogs.set(selectedGroupId, catalog)
      await this.populateKeylessGroupCatalogs()
      if (revision !== this.revision || selectionRevision !== this.selectionRevision) return
      const origin = await client.connectionOrigin()
      if (revision !== this.revision || selectionRevision !== this.selectionRevision) return
      await this.applyLoadedCatalogs(client, origin)
      return
    } else {
      await this.populateGroupCatalogs()
      if (revision !== this.revision || selectionRevision !== this.selectionRevision) return
    }
    const { client: gateway } = await this.gatewayRoute(selectedGroupId)
    const inferenceOrigin = await gateway.connectionOrigin()
    if (revision !== this.revision || selectionRevision !== this.selectionRevision) return
    await this.applyLoadedCatalogs(gateway, inferenceOrigin)
  }

  private async populateKeylessGroupCatalogs(): Promise<boolean> {
    if (this.desktopCatalogUnsupported) return false
    const missing = this.view.groups.filter(group => !this.groupCatalogs.has(group.id))
    if (missing.length === 0) return true
    const first = missing[0]
    if (first === undefined) return true
    const firstCatalog = await this.desktopGroupCatalog(first.id, undefined, true)
    if (firstCatalog === undefined) return false
    this.groupCatalogs.set(first.id, firstCatalog)
    const remaining = missing.slice(1)
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (cursor < remaining.length) {
        const next = remaining[cursor++]
        if (next === undefined) return
        try {
          const loaded = await this.desktopGroupCatalog(next.id, undefined, true)
          if (loaded !== undefined) this.groupCatalogs.set(next.id, loaded)
        } catch (error) {
          if (error instanceof AccountError && error.code === 'authorization') throw error
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, remaining.length) }, () => worker()))
    return true
  }

  private async populateGroupCatalogs(): Promise<void> {
    const missing = this.view.groups.filter(group => !this.groupCatalogs.has(group.id))
    if (missing.length === 0) return
    if (await this.populateKeylessGroupCatalogs()) return
    const hidden = new Set(this.session?.hiddenGroups ?? [])
    const selectedId = this.view.selectedGroup
    const needed = missing.filter(group => group.id === selectedId || !hidden.has(group.id))
    for (const group of needed) {
      try {
        const { catalog } = await this.modelCatalog(group.id)
        this.groupCatalogs.set(group.id, catalog)
      } catch (error) {
        if (group.id === selectedId || error instanceof AccountError && error.code === 'authorization') throw error
      }
    }
  }

  private async applyLoadedCatalogs(gateway: PlatformClient, inferenceOrigin: string): Promise<void> {
    this.activeInferenceOrigin = inferenceOrigin
    const revision = this.revision
    const selectionRevision = this.selectionRevision
    const userId = this.view.profile?.id
    const selectedGroupId = this.view.selectedGroup
    if (userId === undefined || selectedGroupId === null) {
      this.clearModels()
      return
    }
    const defaults = this.ctx.get('agentDefaultModel')
    const currentSelection = defaults?.currentSelection()
    for (const group of this.view.groups) {
      const entries = (this.groupCatalogs.get(group.id) ?? []).filter(model => !isVideoCatalogEntry(model))
      if (entries.length === 0 || !['antigravity', 'gemini', 'composite'].includes(group.platform)) continue
      const groupProvider = groupModelProvider(userId, group.id)
      await this.migrateCatalogSettings(group.id, entries,
        currentSelection?.provider === groupProvider ? currentSelection.model : undefined)
      if (revision !== this.revision || selectionRevision !== this.selectionRevision) return
    }
    const hidden = new Set(this.session?.hiddenGroups ?? [])
    const limits = this.session?.modelLimits ?? this.defaultModelLimits
    const globalCustom = this.session?.modelLimits
    const rawProfiles: Record<string, {
      displayName: string
      defaultContextWindow: number
      defaultMaxTokens: number
      models: Array<{ id: string; api: ReturnType<typeof modelProtocol>; baseURL: string; input: ['text']; contextWindow: number; maxTokens: number }>
    }> = {}
    const groupByProvider = new Map<string, { group: AccountGroup; models: ModelCatalog }>()
    const shortName = this.options.productShortName || this.options.productName
    for (const group of this.view.groups) {
      if (hidden.has(group.id)) continue
      const chatModels = (this.groupCatalogs.get(group.id) ?? []).filter(model => !isVideoCatalogEntry(model))
      if (chatModels.length === 0) continue
      const providerId = groupModelProvider(userId, group.id)
      const overrides = this.session?.protocolOverrides?.[group.id]
      const groupOverride = this.session?.groupLimitOverrides?.[group.id]
      const limitChoices = this.session?.modelLimitOverrides?.[group.id]
      rawProfiles[providerId] = {
        displayName: `${shortName} · ${group.name}`,
        defaultContextWindow: effectiveContextWindow(groupOverride ?? limits),
        defaultMaxTokens: (groupOverride ?? limits).maxOutputTokens,
        models: chatModels.map((model) => {
          const choice: ModelProtocolChoice = overrides !== undefined && Object.hasOwn(overrides, model.id)
            ? overrides[model.id] ?? 'auto' : 'auto'
          const effective = modelProtocol(model.id, group.platform, model.supported_endpoints ?? [],
            choice === 'auto' ? this.options.protocol : choice)
          const override = limitChoices !== undefined && Object.hasOwn(limitChoices, model.id) ? limitChoices[model.id] : undefined
          const capacity = resolveModelCapacity(model, {
            modelOverride: override, groupOverride, globalCustom, defaults: this.defaultModelLimits,
          })
          return {
            id: model.id, api: effective, baseURL: protocolBaseURL(inferenceOrigin, effective),
            input: ['text'], contextWindow: capacity.contextWindow,
            maxTokens: capacity.maxOutputTokens,
          }
        }),
      }
      groupByProvider.set(providerId, { group, models: chatModels })
    }
    const selectedRaw = this.groupCatalogs.get(selectedGroupId) ?? []
    const selectedChat = selectedRaw.filter(model => !isVideoCatalogEntry(model))
    const selectedGroup = this.view.groups.find(group => group.id === selectedGroupId)
    const selectedOverrides = this.session?.protocolOverrides?.[selectedGroupId]
    const selectedGroupOverride = this.session?.groupLimitOverrides?.[selectedGroupId]
    const selectedLimitChoices = this.session?.modelLimitOverrides?.[selectedGroupId]
    const effectiveModelLimits: Record<string, ReturnType<typeof resolveModelCapacity>> = {}
    const selectedProtocols = selectedChat.map((model) => {
      const choice: ModelProtocolChoice = selectedOverrides !== undefined && Object.hasOwn(selectedOverrides, model.id)
        ? selectedOverrides[model.id] ?? 'auto' : 'auto'
      const effective = modelProtocol(model.id, selectedGroup?.platform ?? '', model.supported_endpoints ?? [],
        choice === 'auto' ? this.options.protocol : choice)
      const override = selectedLimitChoices !== undefined && Object.hasOwn(selectedLimitChoices, model.id)
        ? selectedLimitChoices[model.id] : undefined
      effectiveModelLimits[model.id] = resolveModelCapacity(model, {
        modelOverride: override, groupOverride: selectedGroupOverride, globalCustom, defaults: this.defaultModelLimits,
      })
      return {
        model: model.id, choice, effective,
        transport: effective === 'openai-responses' ? this.modelTransport(model.id, selectedGroupId) : null,
      }
    })
    this.catalog = selectedChat
    const resolved = resolveProfiles(rawProfiles)
    const nextProfiles = new Map<string, ResolvedPiAiProviderProfile>()
    for (const [providerId, profile] of resolved) {
      const meta = groupByProvider.get(providerId)
      nextProfiles.set(providerId, {
        ...withModelCapabilities(profile, meta?.models ?? [], meta?.group.platform),
        ...(this.options.geminiCountTokensRatio > 0 && {
          countGoogleInputTokens: geminiTokenCounter(gateway, this.options.geminiCountTokensRatio, this.options.connectionProbeTimeoutMs),
        }),
      })
    }
    const providerIds = [...nextProfiles.keys()]
    if (providerIds.length === 0) {
      this.profiles = new Map()
      this.registration?.replace([])
      this.publish({ models: selectedChat.map(model => model.id), modelProtocols: selectedProtocols, effectiveModelLimits })
      if (selectedRaw.length === 0 && !hidden.has(selectedGroupId)) throw new AccountError('no-models')
      return
    }
    this.profiles = nextProfiles
    if (this.registration === undefined) this.registration = this.owner.llm.registerAdapter(providerIds, this.adapter)
    else this.registration.replace(providerIds)
    for (const providerId of providerIds) this.ctx.emit('llm/models-updated', providerId)

    if (defaults !== undefined) {
      const current = defaults.currentSelection()
      const currentMeta = groupByProvider.get(current.provider)
      const stillValid = currentMeta !== undefined && currentMeta.models.some(model => model.id === current.model)
      if (!stillValid) {
        const selectedProvider = groupModelProvider(userId, selectedGroupId)
        const targetProvider = nextProfiles.has(current.provider) ? current.provider
          : nextProfiles.has(selectedProvider) ? selectedProvider : providerIds[0]
        const targetMeta = targetProvider === undefined ? undefined : groupByProvider.get(targetProvider)
        const firstTargetModel = targetMeta?.models[0]
        if (targetProvider !== undefined && targetMeta !== undefined && firstTargetModel !== undefined) {
          const managed = ['antigravity', 'gemini', 'composite'].includes(targetMeta.group.platform)
          const migrated = current.provider === targetProvider && managed
            ? antigravityBase(current.model, targetMeta.models) : undefined
          const supported = migrated ? (await this.adapter.resolveModel(targetProvider, migrated)).reasoning?.efforts : undefined
          const tier = current.model.split('-').at(-1)
          const effort = supported?.find(item => item.id === current.reasoningEffort) ?? supported?.find(item => item.id === tier)
          if (revision !== this.revision || selectionRevision !== this.selectionRevision) return
          await defaults.saveSelection({
            provider: targetProvider, model: migrated ?? firstTargetModel.id, ...(effort && { reasoningEffort: effort.id }),
          })
        }
      }
    }
    if (revision === this.revision && selectionRevision === this.selectionRevision) {
      this.publish({ models: selectedChat.map(model => model.id), modelProtocols: selectedProtocols, effectiveModelLimits })
    }
  }

  private async migrateCatalogSettings(groupId: Sub2apiGroupId, catalog: ModelCatalog, preferred: string | undefined): Promise<void> {
    const current = this.session
    if (current === undefined) throw new AccountError('authorization')
    const change = (latest: StoredSession): StoredSession => {
      const protocolOverrides = migrateModelOverrides(latest.protocolOverrides, groupId, catalog, preferred)
      const modelTransportOverrides = migrateModelOverrides(latest.modelTransportOverrides, groupId, catalog, preferred)
      const modelLimitOverrides = migrateModelOverrides(latest.modelLimitOverrides, groupId, catalog, preferred)
      return protocolOverrides === latest.protocolOverrides && modelTransportOverrides === latest.modelTransportOverrides
        && modelLimitOverrides === latest.modelLimitOverrides ? latest
        : { ...latest, protocolOverrides, modelTransportOverrides, modelLimitOverrides }
    }
    if (change(current) === current) return
    const revision = this.revision
    const selectionRevision = this.selectionRevision
    const record = await this.storage(() => this.ctx.credentials.modifyRecord(RECORD, (previous) => {
      if (previous?.kind !== 'grant' || revision !== this.revision) throw new AccountError('authorization')
      const latest = parse(storedSession, previous.payload)
      if (latest.clientId !== current.clientId || latest.issuer !== current.issuer) throw new AccountError('authorization')
      if (selectionRevision !== this.selectionRevision) throw new AccountError('busy')
      return Promise.resolve({ kind: 'grant', payload: change(latest) })
    }))
    if (revision === this.revision && selectionRevision === this.selectionRevision && record?.kind === 'grant') {
      this.session = parse(storedSession, record.payload)
    }
  }

  private modelTransport(model: string, groupId: Sub2apiGroupId | undefined | null = this.view.selectedGroup): ModelTransport {
    const overrides = this.session?.modelTransportOverrides?.[groupId ?? '']
    const selected = overrides !== undefined && Object.hasOwn(overrides, model) ? overrides[model] : undefined
    return selected ?? (this.options.responsesTransport === 'sse' ? 'sse' : 'websocket')
  }

  private async refreshBalance(): Promise<void> {
    const owner = this.view.profile?.id
    const revision = this.revision
    const current = () => revision === this.revision && !this.lifetime.signal.aborted
    if (this.session === undefined || owner === undefined || this.refreshingBalance || !current()) return
    this.refreshingBalance = true
    try {
      const profile = parse(profileResponse, await this.authenticated('/api/v1/desktop/profile'))
      if (current() && owner === String(profile.id)) {
        this.publish({ profile: { id: owner, name: profile.username || profile.email, email: profile.email,
          balance: profile.balance }, balanceStale: false })
      }
    } catch {
      if (current()) this.publish({ balanceStale: true })
    } finally { this.refreshingBalance = false }
  }

  private async fetchDesktopSnapshot(ifNoneMatch?: string):
  Promise<{ kind: 'unsupported' } | { kind: 'not-modified' } | {
    kind: 'updated'
    etag: string | null
    groups: AccountGroup[]
    gateways: readonly GatewayEndpoint[]
    models: Map<Sub2apiGroupId, ModelCatalog>
  }> {
    if (this.desktopSnapshotUnsupported) return { kind: 'unsupported' }
    try {
      const response = await this.withAccess(token => this.http.requestConditional('/api/v1/desktop/catalog', {
        token, ...(ifNoneMatch !== undefined && { ifNoneMatch }),
      }))
      if (!response.modified) return { kind: 'not-modified' }
      const parsed = parse(desktopSnapshotResponse, response.data)
      const gateways = gatewayEndpoints(parsed.gateways, this.http.origin)
      const groups = mapGroups(parsed.groups)
      const models = new Map<Sub2apiGroupId, ModelCatalog>()
      for (const [id, entries] of Object.entries(parsed.models)) {
        models.set(id as Sub2apiGroupId, entries)
      }
      return { kind: 'updated', etag: response.etag, groups, gateways, models }
    } catch (error) {
      if (error instanceof AccountError && error.code === 'unavailable') {
        this.desktopSnapshotUnsupported = true
        return { kind: 'unsupported' }
      }
      throw error
    }
  }

  private async revalidateCatalog(): Promise<void> {
    const revision = this.revision
    const selectionRevision = this.selectionRevision
    const current = () => revision === this.revision && selectionRevision === this.selectionRevision && !this.lifetime.signal.aborted
    if (this.session === undefined || this.view.profile === null || this.revalidatingCatalog || !current()) return
    this.revalidatingCatalog = true
    try {
      const snapshot = await this.fetchDesktopSnapshot(this.catalogEtag ?? undefined)
      if (!current() || snapshot.kind !== 'updated') return
      if (snapshot.etag !== null && snapshot.etag === this.catalogEtag) return
      this.catalogEtag = snapshot.etag
      this.gateways = snapshot.gateways
      this.groupCatalogs.clear()
      for (const [id, entries] of snapshot.models) this.groupCatalogs.set(id, entries)
      const selected = selectDefaultGroup(snapshot.groups, this.session?.groupId)
      this.publish({ groups: snapshot.groups, selectedGroup: selected })
      if (selected !== this.session.groupId) {
        await this.save({ ...this.session, groupId: selected })
      }
      if (!current()) return
      await this.loadModels()
      await this.saveCatalogCache()
    } catch {
      /* Retain cached catalogs across transient background revalidation failures. */
    } finally { this.revalidatingCatalog = false }
  }

  private async refreshData(): Promise<void> {
    if (this.session === undefined) return
    const revision = this.revision
    const selectionRevision = this.selectionRevision
    const results = await Promise.allSettled([
      this.authenticated('/api/v1/desktop/profile').then(value => parse(profileResponse, value)),
      this.fetchDesktopSnapshot(),
      this.authenticated('/api/v1/desktop/usage').then(value => parse(usageResponse, value)),
      this.http.request('/api/v1/settings/public').then(value => parse(publicFeatureSettings, value)),
    ])
    const profile = settled(results[0])
    const snapshot = settled(results[1])
    const publicSettingsResult = results[3]
    if (publicSettingsResult.status === 'fulfilled' && publicSettingsResult.value.invoice_enabled !== undefined) {
      this.invoiceEnabled = publicSettingsResult.value.invoice_enabled
    }
    let visible: AccountGroup[]
    if (snapshot.kind === 'updated') {
      this.catalogEtag = snapshot.etag
      this.gateways = snapshot.gateways
      this.groupCatalogs.clear()
      for (const [id, entries] of snapshot.models) this.groupCatalogs.set(id, entries)
      visible = snapshot.groups
    } else {
      const groups = parse(groupsResponse, await this.authenticated('/api/v1/desktop/groups'))
      visible = mapGroups(groups)
      const allowed = new Set(visible.map(group => group.id))
      for (const id of this.groupCatalogs.keys()) {
        if (!allowed.has(id)) this.groupCatalogs.delete(id)
      }
      this.catalogEtag = null
    }
    const usageResult = results[2]
    const usage = usageResult.status === 'fulfilled' ? usageResult.value : undefined
    if (revision !== this.revision || selectionRevision !== this.selectionRevision) return
    const selected = selectDefaultGroup(visible, this.session?.groupId)
    this.publish({ status: 'signed-in', error: null, balanceStale: false, invoiceEnabled: this.invoiceEnabled,
      profile: { id: String(profile.id) as Sub2apiUserId,
        name: profile.username || profile.email, email: profile.email, balance: profile.balance },
      groups: visible, selectedGroup: selected,
      usage: usage === undefined ? this.view.usage : { todayRequests: usage.today_requests, todayCost: usage.today_actual_cost,
        totalRequests: usage.total_requests, totalCost: usage.total_actual_cost },
      usageError: usageResult.status === 'fulfilled' ? null
        : usageResult.reason instanceof AccountError ? usageResult.reason.code : 'network',
    })
    await this.save({ ...this.session, groupId: selected })
    await this.loadModels()
    await this.saveCatalogCache()
  }

  /** Read account state and restore available models after a Host restart.
   * @returns display-safe account state; query failures retain the stored login.
   */
  @Remote
  getState(): Promise<AccountView> {
    return this.report(async () => {
      if (this.session === undefined) return
      if (this.view.profile === null) {
        await this.refreshData()
        return
      }
      if (this.restoredFromCache && !this.revalidatedAfterRestore) {
        this.revalidatedAfterRestore = true
        void this.track(this.revalidateCatalog())
      }
    })
  }

  /** Refresh profile, allowed groups, account usage and the selected model catalog.
   * @returns updated state, retaining previous details on transient failure.
   */
  @Remote
  refresh(): Promise<AccountView> {
    return this.report(async () => {
      this.groupCatalogs.clear()
      await this.refreshData()
    })
  }

  /** Select one server-authorized group for inspection and overrides in settings without withdrawing other groups.
   * @param groupId - group from the current account snapshot.
   * @returns state after switching the inspected group.
   */
  @Remote
  selectGroup(groupId: Sub2apiGroupId): Promise<AccountView> {
    return this.report(async () => {
      if (this.session === undefined || !this.view.groups.some(group => group.id === groupId)) throw new AccountError('authorization')
      const selectionRevision = ++this.selectionRevision
      const session = { ...this.session, groupId }
      await this.save(session)
      if (selectionRevision !== this.selectionRevision) return
      this.publish({ selectedGroup: groupId, error: null })
      const existing = this.groupCatalogs.get(groupId)
      await this.loadModels(existing)
      await this.saveCatalogCache()
    })
  }

  /** Show or hide one authorized group in conversation model pickers while keeping its settings editable.
   * @param groupId - Group from the current account snapshot.
   * @param visible - Whether models of this group appear in conversation pickers.
   * @returns updated account state after re-registering visible providers.
   */
  @Remote
  setGroupVisibility(groupId: Sub2apiGroupId, visible: boolean): Promise<AccountView> {
    return this.report(async () => {
      if (this.session === undefined || !this.view.groups.some(group => group.id === groupId)) throw new AccountError('authorization')
      await this.updateModelSettings((latest) => {
        const current = new Set(latest.hiddenGroups ?? [])
        if (visible) current.delete(groupId)
        else current.add(groupId)
        const hiddenGroups = [...current]
        const { hiddenGroups: _previous, ...rest } = latest
        return hiddenGroups.length === 0 ? rest : { ...rest, hiddenGroups }
      })
    })
  }

  /** Set or remove the protocol override for a model in the current account's selected group.
   * @param groupId - Group shown when the client rendered the control.
   * @param model - Exact id from the current group's model catalog.
   * @param protocol - Selected wire protocol, or auto to remove the override.
   * @returns state after durable storage and model registration; already prepared requests keep their original protocol.
   */
  @Remote
  setModelProtocol(groupId: Sub2apiGroupId, model: string, protocol: ModelProtocolChoice): Promise<AccountView> {
    return this.report(async () => {
      const current = this.session
      if (current === undefined) throw new AccountError('authorization')
      if (groupId !== this.view.selectedGroup || !this.catalog.some(value => value.id === model)) throw new AccountError('busy')
      const choice = protocol === 'auto' ? protocol : parse(protocolSchema, protocol)
      await this.updateModelSettings((latest) => {
        const previousChoices = latest.protocolOverrides?.[groupId] ?? {}
        const group = choice === 'auto'
          ? Object.fromEntries(Object.entries(previousChoices).filter(([id]) => id !== model)) : { ...previousChoices, [model]: choice }
        return { ...latest, protocolOverrides: { ...latest.protocolOverrides, [groupId]: group } }
      })
    })
  }

  /** Save the Responses transport for a model in the selected group.
   * @param groupId - Group shown when the client rendered the control.
   * @param model - Exact id of a current-group model using Responses.
   * @param transport - HTTP streaming or WebSocket with safe HTTP fallback.
   * @returns state after persistence; subsequent requests use the selection and active requests may finish.
   */
  @Remote
  setModelTransport(groupId: Sub2apiGroupId, model: string, transport: ModelTransport): Promise<AccountView> {
    return this.report(async () => {
      if (this.session === undefined) throw new AccountError('authorization')
      if (groupId !== this.view.selectedGroup || !this.catalog.some(value => value.id === model)) throw new AccountError('busy')
      if (!this.view.modelProtocols.some(value => value.model === model && value.effective === 'openai-responses')) {
        throw new AccountError('validation')
      }
      const choice = parse(transportSchema, transport)
      await this.updateModelSettings(latest => ({ ...latest, modelTransportOverrides: {
        ...latest.modelTransportOverrides, [groupId]: { ...latest.modelTransportOverrides?.[groupId], [model]: choice },
      } }))
    })
  }

  /** Save or reset the fallback allocation inherited by models without family, group, or model capacities.
   * @param limits - Context budget and disjoint input/output caps, or null to restore deployment defaults.
   * @returns account state after persistence and model-registration refresh.
   */
  @Remote
  setModelLimits(limits: ModelLimits | null): Promise<AccountView> {
    return this.report(async () => {
      const chosen = limits === null ? null : parseModelLimits(limits)
      await this.updateModelSettings((latest) => {
        if (chosen !== null) return { ...latest, modelLimits: chosen }
        const { modelLimits: _removed, ...rest } = latest
        return rest
      })
    })
  }

  /** Set a group-wide allocation or restore automatic per-model capacities for one group.
   * @param groupId - Group from the current account snapshot.
   * @param limits - Explicit budgets shared by unoverridden models in this group, or null for automatic matching.
   * @returns account state after saving and refreshing model metadata.
   */
  @Remote
  setGroupLimitOverride(groupId: Sub2apiGroupId, limits: ModelLimits | null): Promise<AccountView> {
    return this.report(async () => {
      if (this.session === undefined || !this.view.groups.some(group => group.id === groupId)) throw new AccountError('authorization')
      const chosen = limits === null ? null : parseModelLimits(limits)
      await this.updateModelSettings((latest) => {
        const previous = latest.groupLimitOverrides ?? {}
        const nextGroups = chosen === null ? Object.fromEntries(Object.entries(previous).filter(([id]) => id !== groupId))
          : { ...previous, [groupId]: chosen }
        const { groupLimitOverrides: _removed, ...rest } = latest
        return Object.keys(nextGroups).length === 0 ? rest : { ...rest, groupLimitOverrides: nextGroups }
      })
    })
  }

  /** Set an individual allocation or restore inheritance for one current-group model.
   * @param groupId - Group shown when the client rendered the control.
   * @param model - Exact model id from that group's catalog.
   * @param limits - Explicit budgets, or null to inherit the account defaults.
   * @returns account state after saving and refreshing model metadata.
   */
  @Remote
  setModelLimitOverride(groupId: Sub2apiGroupId, model: string, limits: ModelLimits | null): Promise<AccountView> {
    return this.report(async () => {
      if (groupId !== this.view.selectedGroup || !this.catalog.some(value => value.id === model)) throw new AccountError('busy')
      const chosen = limits === null ? null : parseModelLimits(limits)
      await this.updateModelSettings((latest) => {
        const previous = latest.modelLimitOverrides?.[groupId] ?? {}
        const group = chosen === null ? Object.fromEntries(Object.entries(previous).filter(([id]) => id !== model))
          : { ...previous, [model]: chosen }
        return { ...latest, modelLimitOverrides: { ...latest.modelLimitOverrides, [groupId]: group } }
      })
    })
  }

  private async updateModelSettings(change: (latest: StoredSession) => StoredSession): Promise<void> {
    const current = this.session
    if (current === undefined) throw new AccountError('authorization')
    const revision = this.revision
    const selectionRevision = ++this.selectionRevision
    const catalog = this.catalog
    const record = await this.storage(() => this.ctx.credentials.modifyRecord(RECORD, (previous) => {
      if (previous?.kind !== 'grant' || revision !== this.revision) throw new AccountError('authorization')
      const latest = parse(storedSession, previous.payload)
      if (latest.clientId !== current.clientId || latest.issuer !== current.issuer) throw new AccountError('authorization')
      if (selectionRevision !== this.selectionRevision || latest.groupId !== current.groupId) throw new AccountError('busy')
      return Promise.resolve({ kind: 'grant', payload: change(latest) })
    }))
    if (revision !== this.revision || selectionRevision !== this.selectionRevision || record?.kind !== 'grant') return
    this.session = parse(storedSession, record.payload)
    const hidden = new Set(this.session.hiddenGroups ?? [])
    const missingVisible = this.view.groups.some(group => !hidden.has(group.id) && !this.groupCatalogs.has(group.id))
    if (this.groupCatalogs.size > 0 || catalog.length > 0 || missingVisible) {
      await this.loadModels(!missingVisible && catalog.length > 0 ? catalog : undefined)
      await this.saveCatalogCache()
    } else {
      this.publish({})
    }
    this.publish({ error: null })
  }

  private async feature<T>(action: () => Promise<T>, mutation = false, validation: AccountFailure = 'validation'): Promise<PlatformResult<T>> {
    const revision = this.revision
    try {
      await this.initialization
      if (this.session === undefined) throw new AccountError('authorization')
      const data = await this.track(action())
      if (revision !== this.revision || this.lifetime.signal.aborted) throw new AccountError('authorization')
      return { ok: true, data }
    } catch (error) {
      const code = error instanceof AccountError ? error.code : 'network'
      if (code === 'invoice-disabled' && revision === this.revision && !this.lifetime.signal.aborted) {
        this.invoiceEnabled = false
        this.publish({ invoiceEnabled: false })
      }
      return { ok: false, error: mutation && ['network', 'timeout', 'server', 'protocol'].includes(code) ? 'uncertain'
        : code === 'credentials' || code === 'validation' ? validation : code }
    }
  }

  private async readGateways(signal?: AbortSignal): Promise<GatewayView> {
    const values = gatewayEndpoints(await this.authenticated('/api/v1/desktop/gateways', undefined, signal), this.http.origin)
    this.gateways = values
    return this.gatewayView(values)
  }

  private gatewayView(endpoints: readonly GatewayEndpoint[]): GatewayView {
    const selected = this.session?.gatewayOrigin as GatewayId | undefined
    const group = this.view.selectedGroup
    const current = group === null ? undefined : this.modelGateways.get(group) ?? this.modelGateways.values().next().value
    const active = current?.origin as GatewayId | undefined
    return { endpoints, selected: selected ?? null, active: active ?? null }
  }

  private allowedAutoGatewayOrigins(endpoints: readonly GatewayEndpoint[]): string[] {
    return endpoints.filter(endpoint => !endpoint.insecure || this.options.allowLoopbackHttp
      && ['127.0.0.1', '[::1]'].includes(new URL(endpoint.origin).hostname)).map(endpoint => endpoint.origin)
  }

  private async gatewayRoute(groupId: Sub2apiGroupId): Promise<GatewayRoute> {
    if (this.session === undefined) throw new AccountError('authorization')
    const endpoints = this.gateways ?? (await this.readGateways()).endpoints
    if (this.session.gatewayOrigin !== undefined) {
      const chosen = endpoints.find(endpoint => endpoint.origin === this.session?.gatewayOrigin)
      if (chosen === undefined) throw new AccountError('gateway-unavailable')
      if (chosen.insecure && chosen.origin !== this.issuer && this.session.gatewayInsecureAllowed !== true) throw new AccountError('insecure-gateway')
      return { client: new PlatformClient(chosen.origin, this.options.requestTimeoutMs, this.lifetime.signal) }
    }
    const cached = this.modelGateways.get(groupId) ?? this.modelGateways.values().next().value
    if (cached !== undefined && endpoints.some(endpoint => endpoint.origin === cached.origin)) {
      this.modelGateways.set(groupId, cached)
      return { client: cached }
    }
    const origins = this.allowedAutoGatewayOrigins(endpoints)
    const singleOrigin = origins.length === 1 ? origins[0] : undefined
    if (singleOrigin !== undefined && !this.desktopCatalogUnsupported) {
      const client = new PlatformClient(singleOrigin, this.options.requestTimeoutMs, this.lifetime.signal)
      this.modelGateways.set(groupId, client)
      return { client }
    }
    const pending = this.gatewayFlights.get(groupId)
    if (pending !== undefined) return pending
    const revision = this.revision
    const selectionRevision = this.selectionRevision
    const flight = this.track((async () => {
      const route = await detectGateway(origins, await this.key(groupId), this.options.connectionProbeTimeoutMs,
        this.lifetime.signal, this.options.requestTimeoutMs)
      if (revision !== this.revision || selectionRevision !== this.selectionRevision) throw new AccountError('busy')
      this.modelGateways.set(groupId, route.client)
      return route
    })())
    this.gatewayFlights.set(groupId, flight)
    try { return await flight } finally { if (this.gatewayFlights.get(groupId) === flight) this.gatewayFlights.delete(groupId) }
  }

  private async desktopGroupCatalog(
    groupId: Sub2apiGroupId,
    signal?: AbortSignal,
    allowWithManualGateway = false,
  ): Promise<ModelCatalog | undefined> {
    if (this.desktopCatalogUnsupported || (!allowWithManualGateway && this.session?.gatewayOrigin !== undefined)) return undefined
    try {
      const path = `/api/v1/desktop/groups/${groupId}/models`
      const listed = parse(modelsResponse, await this.authenticated(path, undefined, signal)).data
      return await enrichModelCatalog(listed, () => this.authenticated(`${path}?client_version=${CODEX_MANIFEST_CLIENT_VERSION}`, undefined, signal,
        { timeoutMs: this.options.connectionProbeTimeoutMs }), signal)
    } catch (error) {
      if (error instanceof AccountError && error.code === 'unavailable') {
        this.desktopCatalogUnsupported = true
        return undefined
      }
      throw error
    }
  }

  private async groupCatalogOnly(groupId: Sub2apiGroupId, signal?: AbortSignal): Promise<ModelCatalog> {
    const cached = this.session?.gatewayOrigin === undefined ? this.groupCatalogs.get(groupId) : undefined
    if (cached !== undefined) return cached
    const fetched = await this.desktopGroupCatalog(groupId, signal)
    if (fetched !== undefined) {
      this.groupCatalogs.set(groupId, fetched)
      return fetched
    }
    return (await this.modelCatalog(groupId, undefined, signal)).catalog
  }

  private async modelCatalog(groupId: Sub2apiGroupId, cached?: ModelCatalog,
    signal?: AbortSignal): Promise<{ client: PlatformClient; catalog: ModelCatalog }> {
    const revision = this.revision
    const selectionRevision = this.selectionRevision
    const preloaded = cached ?? await this.desktopGroupCatalog(groupId, signal)
    const route = await this.gatewayRoute(groupId)
    try {
      const catalog = preloaded ?? await (async () => {
        const listed = route.catalog ?? parse(modelsResponse, await route.client.request('/v1/models', {
          token: await this.key(groupId), ...signal === undefined ? {} : { signal },
        })).data
        return await enrichModelCatalog(listed, async () => route.client.request(`/v1/models?client_version=${CODEX_MANIFEST_CLIENT_VERSION}`, {
          token: await this.key(groupId), timeoutMs: this.options.connectionProbeTimeoutMs, ...(signal && { signal }),
        }), signal)
      })()
      if (revision !== this.revision || selectionRevision !== this.selectionRevision) throw new AccountError('busy')
      this.modelGateways.set(groupId, route.client)
      return { client: route.client, catalog }
    } catch (error) {
      if (this.modelGateways.get(groupId) === route.client) this.modelGateways.delete(groupId)
      throw error
    }
  }

  /** Read advertised inference addresses and routing choices, independently of the account connection.
   * @param signal - Request cancellation.
   * @returns available gateways and the saved selection.
   */
  @Remote
  getGateways(signal?: AbortSignal): Promise<PlatformResult<GatewayView>> {
    return this.feature(() => this.readGateways(signal))
  }

  /** Save an administrator-advertised inference address for subsequent model and image requests.
   * @param id - Address id from the latest platform list, or null to detect an inference route automatically.
   * @param allowInsecure - Explicit acknowledgement that HTTP sends inference keys and prompts without encryption.
   * @returns current addresses after durable selection and model refresh.
   */
  @Remote
  setGateway(id: GatewayId | null, allowInsecure: boolean): Promise<PlatformResult<GatewayView>> {
    return this.feature(async () => {
      const current = this.session
      if (current === undefined) throw new AccountError('authorization')
      const revision = this.revision
      const listed = await this.readGateways()
      const chosen = id === null ? undefined : listed.endpoints.find(value => value.id === id)
      if (id !== null && chosen === undefined) throw new AccountError('gateway-unavailable')
      if (chosen?.insecure && chosen.origin !== this.http.origin && !allowInsecure) throw new AccountError('insecure-gateway')
      const selectionRevision = ++this.selectionRevision
      const record = await this.storage(() => this.ctx.credentials.modifyRecord(RECORD, (previous) => {
        if (previous?.kind !== 'grant' || revision !== this.revision) throw new AccountError('authorization')
        const latest = parse(storedSession, previous.payload)
        if (latest.clientId !== current.clientId || latest.issuer !== current.issuer) throw new AccountError('authorization')
        const { gatewayOrigin: _origin, gatewayInsecureAllowed: _consent, ...rest } = latest
        return Promise.resolve({ kind: 'grant', payload: chosen === undefined ? rest
          : { ...rest, gatewayOrigin: chosen.origin, gatewayInsecureAllowed: allowInsecure } })
      }))
      if (record?.kind !== 'grant' || revision !== this.revision || selectionRevision !== this.selectionRevision) throw new AccountError('busy')
      this.session = parse(storedSession, record.payload)
      this.modelGateways.clear()
      this.gatewayFlights.clear()
      if (chosen !== undefined) this.groupCatalogs.clear()
      this.clearModels()
      await this.loadModels()
      await this.saveCatalogCache()
      this.publish({ error: null })
      return this.gatewayView(listed.endpoints)
    })
  }

  /** List an image group's models independently of the conversation group.
   * @param groupId - An image-enabled group belonging to the current account.
   * @param signal - Client cancellation.
   * @returns model ids advertised for this group's inference credential.
   */
  @Remote
  getImageModels(groupId: Sub2apiGroupId, signal?: AbortSignal): Promise<PlatformResult<readonly string[]>> {
    return this.feature(async () => {
      if (!this.view.groups.some(group => group.id === groupId && group.imageGeneration)) throw new AccountError('unavailable')
      const catalog = await this.groupCatalogOnly(groupId, signal)
      return [...new Set(catalog.filter(model => !isVideoCatalogEntry(model)).map(model => model.id))]
    })
  }

  /** Generate images through one authorized group without changing the conversation model.
   * @param input - Explicit user prompt, image options and optional reference files for image editing.
   * @param signal - User cancellation; cancellation does not reverse possible upstream billing.
   * @returns image previews or an explicit failure, with no automatic request replay.
   */
  @Remote
  generateImages(input: ImageRequest, signal?: AbortSignal): Promise<PlatformResult<ImageResult>> {
    return this.feature(async () => {
      if (this.imageCreating) throw new AccountError('busy')
      this.imageCreating = true
      try { return await this.executeImageGeneration(input, signal) }
      finally { this.imageCreating = false }
    }, true)
  }

  private generateImagesForTool(input: ImageRequest, signal?: AbortSignal): Promise<PlatformResult<ImageResult>> {
    return this.feature(() => this.executeImageGeneration(input, signal), true)
  }

  private async executeImageGeneration(input: ImageRequest, signal?: AbortSignal): Promise<ImageResult> {
    if (isVideoModel(input.model)) throw new AccountError('validation')
    const group = this.view.groups.find(item => item.id === input.groupId && item.imageGeneration)
    const uploadLimits = group?.platform === 'grok'
      ? { ...this.view.imageUploadLimits, maxCount: Math.min(this.view.imageUploadLimits.maxCount, 5) }
      : this.view.imageUploadLimits
    const request = imageRequest(input, uploadLimits)
    if (!group) throw new AccountError('unavailable')
    try {
      const { client: gateway } = await this.gatewayRoute(input.groupId)
      const data = await gateway.request(request.path, { body: request.body, token: await this.key(input.groupId),
        timeoutMs: this.options.imageTimeoutMs, maxBytes: this.options.imageResponseLimitBytes,
        ...signal === undefined ? {} : { signal } })
      return imageResult(data)
    } catch (error) {
      if (error instanceof AccountError && error.code === 'authorization') this.leases.delete(input.groupId)
      throw error
    }
  }

  /** Read native checkout prices, subscription plans and method availability.
   * @param signal - Client cancellation.
   * @returns platform checkout data without provider secrets.
   */
  @Remote
  getCheckout(signal?: AbortSignal): Promise<PlatformResult<CheckoutView>> {
    return this.feature(async () => {
      const result = await Promise.allSettled([
        this.authenticated('/api/v1/desktop/payment/checkout-info', undefined, signal),
        this.authenticated('/api/v1/desktop/payment/config', undefined, signal),
      ])
      return checkoutView(settled(result[0]), settled(result[1]))
    })
  }

  /** Read subscription status and remaining-period progress for the current account.
   * @param signal - Client cancellation.
   * @returns user-owned subscriptions.
   */
  @Remote
  getSubscriptions(signal?: AbortSignal): Promise<PlatformResult<readonly SubscriptionView[]>> {
    return this.feature(async () => subscriptions(await this.authenticated('/api/v1/desktop/subscriptions', undefined, signal)))
  }

  /** Create one order after the user selects a recharge amount or subscription.
   * @param input - Explicit purchase selection.
   * @returns order amounts and a payment page or QR code; uncertain results must be checked in order history.
   */
  @Remote
  createOrder(input: OrderRequest): Promise<PlatformResult<PaymentLaunch>> {
    return this.feature(async () => {
      if (this.orderCreating) throw new AccountError('busy')
      const activeOrigin = await this.http.connectionOrigin()
      const body = orderRequest(input, activeOrigin)
      this.orderCreating = true
      try { return await paymentLaunch(await this.authenticated('/api/v1/desktop/payment/orders', body), activeOrigin) }
      finally { this.orderCreating = false }
    }, true, 'payment-input')
  }

  /** Read only the current account's payment orders.
   * @param query - Bounded pagination and status.
   * @param signal - Client cancellation.
   * @returns user-owned orders and totals.
   */
  @Remote
  getOrders(query: PlatformPageQuery, signal?: AbortSignal): Promise<PlatformResult<OrderPage>> {
    return this.feature(async () => orderPage(await this.authenticated('/api/v1/desktop/payment/orders/my?' + platformPageQuery(query), undefined, signal)))
  }

  /** Refresh one order and optionally ask its provider to verify payment.
   * @param id - Owned order identifier.
   * @param verify - Query the payment provider through the platform.
   * @param ledger - Explicitly request Alipay reconciliation for an owned Alipay order.
   * @returns authoritative order state; a browser return alone never marks payment successful.
   */
  @Remote
  getOrder(id: PaymentOrderId, verify: boolean, ledger?: boolean): Promise<PlatformResult<PaymentOrder>> {
    return this.feature(async () => {
      const order = paymentOrder(await this.authenticated('/api/v1/desktop/payment/orders/' + platformId(id)))
      if (!verify || (!ledger && order.businessAttemptsLeft !== undefined)) return order
      if (ledger && !['alipay', 'alipay_direct'].includes(order.method)) throw new AccountError('validation')
      const path = ledger ? '/verify-alipay-ledger' : '/verify'
      return paymentOrder(await this.authenticated('/api/v1/desktop/payment/orders' + path, { out_trade_no: order.number }))
    })
  }

  /** Verify an owned Alipay business QR order by submitting the last 6 digits of the Alipay trade number.
   * @param id - Owned order identifier.
   * @param suffix - Last 6 digits of the payer's Alipay transaction number.
   * @returns updated order state and remaining verification attempts.
   */
  @Remote
  verifyBusinessPayment(id: PaymentOrderId, suffix: string): Promise<PlatformResult<PaymentOrder>> {
    return this.feature(async () => paymentOrder(await this.authenticated('/api/v1/desktop/payment/orders/verify-business', {
      order_id: Number(platformId(id)), suffix: businessSuffix(suffix),
    })))
  }

  /** Fetch the original merchant QR image attached to an owned pending Alipay business QR order.
   * @param id - Owned order identifier.
   * @returns validated data URL carrying the original PNG, JPEG or WebP image bytes.
   */
  @Remote
  getBusinessQrImage(id: PaymentOrderId): Promise<PlatformResult<string>> {
    return this.feature(async () => {
      const data = await this.withAccess(token => this.http.file(
        '/api/v1/desktop/payment/orders/' + platformId(id) + '/business-qr-image',
        { token, maxBytes: 10 * 1024 * 1024 },
      ))
      return businessQrImageDataUrl(data.bytes, data.mime)
    })
  }

  /** Read today's daily check-in status and optional calendar history for the signed-in account.
   * @param history - Include full check-in records, total reward and longest streak when true.
   * @param signal - Client cancellation.
   * @returns platform check-in status.
   */
  @Remote
  getDailyCheckIn(history?: boolean, signal?: AbortSignal): Promise<PlatformResult<DailyCheckInStatus>> {
    return this.feature(async () => dailyCheckInStatus(await this.authenticated(
      '/api/v1/desktop/check-in' + (history ? '?history=true' : ''), undefined, signal,
    )))
  }

  /** Claim today's manual daily check-in reward and refresh balance when newly credited.
   * @returns authoritative check-in status including whether this call newly claimed the reward.
   */
  @Remote
  claimDailyCheckIn(): Promise<PlatformResult<DailyCheckInStatus>> {
    return this.feature(async () => {
      const status = dailyCheckInStatus(await this.authenticated('/api/v1/desktop/check-in', {}))
      if (status.claimed && status.reward > 0 && this.view.profile !== null) {
        this.publish({ profile: { ...this.view.profile, balance: status.balance }, balanceStale: false })
      }
      return status
    }, true)
  }

  /** Cancel an owned pending payment order through the platform's existing rules.
   * @param id - Owned order identifier.
   * @returns acknowledgement only after the platform confirms cancellation.
   */
  @Remote
  cancelOrder(id: PaymentOrderId): Promise<PlatformResult<null>> {
    return this.feature(async () => { await this.authenticated('/api/v1/desktop/payment/orders/' + platformId(id) + '/cancel', {}); return null }, true)
  }

  /** Price a split recharge before creating a batch.
   * @param amountCents - Requested balance recharge in minor currency units.
   * @param channel - Selected Alipay channel.
   * @returns a server quote with no order created.
   */
  @Remote
  quoteRechargeBatch(amountCents: number, channel: PaymentChannelId): Promise<PlatformResult<RechargeOffer>> {
    return this.feature(async () => rechargeBatchOffer(await this.authenticated(
      '/api/v1/desktop/payment/recharge-batches/quote', rechargeQuoteBody(amountCents, channel))))
  }

  /** Read the current account's recent recharge batches.
   * @param before - Optional exclusive cursor.
   * @param signal - Client cancellation.
   * @returns the most recent owned batches before the cursor.
   */
  @Remote
  getRechargeBatches(before?: RechargeBatchId, signal?: AbortSignal): Promise<PlatformResult<readonly RechargeBatch[]>> {
    return this.feature(async () => {
      const activeOrigin = await this.http.connectionOrigin()
      return rechargeBatches(await this.authenticated(
        '/api/v1/desktop/payment/recharge-batches' + (before === undefined ? '' : '?before_id=' + platformId(before)), undefined, signal),
      activeOrigin)
    })
  }

  /** Read or update an owned recharge batch.
   * @param action - Explicit operation for an owned recharge batch.
   * @returns current progress. Confirmation retries reuse the same request key.
   */
  @Remote
  updateRechargeBatch(action: RechargeBatchAction): Promise<PlatformResult<RechargeBatch>> {
    return this.feature(async () => {
      const { suffix, body } = rechargeBatchRequest(action)
      const activeOrigin = await this.http.connectionOrigin()
      return rechargeBatch(await this.authenticated('/api/v1/desktop/payment/recharge-batches' + suffix, body), activeOrigin)
    }, action.kind !== 'refresh')
  }

  /** List user-owned invoice applications.
   * @param query - Pagination and status.
   * @param signal - Client cancellation.
   * @returns invoice summaries and attachment metadata.
   */
  @Remote
  getInvoices(query: PlatformPageQuery, signal?: AbortSignal): Promise<PlatformResult<InvoicePage>> {
    return this.feature(async () => invoicePage(await this.authenticated('/api/v1/desktop/invoices?' + platformPageQuery(query), undefined, signal)))
  }

  /** Read one owned invoice, including current version and issued files.
   * @param id - Invoice id from the account's list.
   * @returns the current application.
   */
  @Remote
  getInvoice(id: InvoiceId): Promise<PlatformResult<InvoiceView>> {
    return this.feature(async () => invoiceView(await this.authenticated('/api/v1/desktop/invoices/' + platformId(id))))
  }

  /** Calculate invoice fees on the server before submitting evidence.
   * @param paymentAmount - Actual payment amount in CNY.
   * @returns server-calculated amounts in integer cents.
   */
  @Remote
  quoteInvoice(paymentAmount: string): Promise<PlatformResult<InvoiceQuote>> {
    return this.feature(async () => invoiceQuote(await this.authenticated('/api/v1/desktop/invoices/quote?payment_amount=' + invoiceAmount(paymentAmount))))
  }

  /** Submit or edit an application with the website's evidence and version checks.
   * @param input - Fields, screenshots and stable retry key.
   * @returns the saved application; uncertain retries must retain the same key and fields.
   */
  @Remote
  saveInvoice(input: InvoiceRequest): Promise<PlatformResult<InvoiceView>> {
    return this.feature(async () => {
      const body = invoiceForm(input)
      const path = '/api/v1/desktop/invoices' + (input.id === null ? '' : '/' + platformId(input.id))
      return invoiceView(await this.authenticated(path, body, undefined, {
        method: input.id === null ? 'POST' : 'PUT', timeoutMs: this.options.invoiceTimeoutMs,
      }))
    }, true)
  }

  /** Download a file from the latest owned invoice without exposing authentication headers.
   * @param id - Invoice identifier.
   * @param fileId - File identifier present in that invoice.
   * @returns verified PNG, JPEG or PDF content for a user-initiated save.
   */
  @Remote
  getInvoiceFile(id: InvoiceId, fileId: InvoiceFileId): Promise<PlatformResult<PlatformFile>> {
    return this.feature(async () => {
      const path = '/api/v1/desktop/invoices/' + platformId(id)
      const current = invoiceView(await this.authenticated(path))
      const file = current.files.find(value => value.id === fileId)
      if (file === undefined) throw new AccountError('unavailable')
      const data = await this.withAccess(token => this.http.file(path + '/files/' + encodeURIComponent(file.id),
        { token, timeoutMs: this.options.invoiceTimeoutMs, maxBytes: 20 * 1024 * 1024 }))
      return invoiceDownload(file, data.bytes, data.mime)
    })
  }

  /** Query the signed-in user's platform usage records and totals for identical filters.
   * @param query - Date range, model, group, request mode and pagination; user identity always comes from the stored grant.
   * @param signal - Cancellation owned by the requesting client view.
   * @returns display-safe usage or an explicit query failure; no request bodies or credentials are retained.
   */
  @Remote
  async getUsage(query: UsageQuery, signal?: AbortSignal): Promise<UsageResult> {
    try {
      const parameters = usageParameters(query)
      const revision = this.revision
      const values = await this.track(Promise.allSettled([
        this.authenticated('/api/v1/desktop/usage/records?' + parameters, undefined, signal),
        this.authenticated('/api/v1/desktop/usage/stats?' + parameters, undefined, signal),
      ]))
      if (revision !== this.revision) throw new AccountError('authorization')
      const records = settled(values[0])
      const statistics = values[1]
      return { ok: true, data: statistics.status === 'fulfilled' ? usagePage(records, statistics.value)
        : usagePage(records, undefined, statistics.reason instanceof AccountError ? statistics.reason.code : 'network') }
    } catch (error) {
      return { ok: false, error: error instanceof AccountError ? error.code : 'network' }
    }
  }

  private async ensureDeviceId(): Promise<string> {
    if (this.deviceId !== undefined) return this.deviceId
    const deviceId = randomUUID()
    await this.saveConnectionRecord(this.accountOrigin, deviceId)
    this.deviceId = deviceId
    return deviceId
  }

  private async prepareSignIn(): Promise<SignInAttempt> {
    if (this.session !== undefined || this.attempt !== undefined || this.signupBusy || this.connectionChanging) throw new AccountError('busy')
    const revision = this.revision
    const attempt = createAttempt(this.owner, this.http, this.options, () => this.ensureDeviceId(), {
      complete: (active, code) => this.track(this.complete(active, code)),
      failed: (active, error) => { if (this.attempt === active) this.endAttempt(error) },
    })
    this.attempt = attempt
    this.publish({ status: 'signing-in', authorizationUrl: null, error: null })
    try {
      await attempt.initialize()
      if (revision !== this.revision || this.attempt !== attempt) throw new AccountError('authorization')
      return attempt
    } catch (error) {
      if (this.attempt === attempt) this.endAttempt(error instanceof AccountError ? error.code : 'network')
      throw error
    }
  }

  private endAttempt(error: AccountFailure | null): void {
    if (this.attempt === undefined) return
    this.attempt.close()
    this.attempt = undefined
    this.publish({ status: this.session === undefined ? 'signed-out' : 'signed-in', authorizationUrl: null, error })
  }

  private async complete(attempt: SignInAttempt, code: string): Promise<void> {
    if (this.attempt !== attempt) throw new AccountError('authorization')
    const result = parse(tokenResponse, await this.http.request('/api/v1/desktop/oauth/token', {
      signal: attempt.signal,
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: attempt.clientId,
        code, redirect_uri: attempt.redirectUri, code_verifier: attempt.verifier, resource: this.http.origin + '/api/v1/desktop', scope: 'desktop' }),
    }))
    if (this.attempt !== attempt || attempt.signal.aborted) throw new AccountError('authorization')
    attempt.committing = true
    try {
      await this.save({ issuer: this.http.origin, clientId: attempt.clientId, accessToken: result.access_token,
        refreshToken: result.refresh_token, expiresAt: Date.now() + result.expires_in * 1000, groupId: null })
    } catch {
      try { await this.http.request('/api/v1/desktop/oauth/revoke', { body: new URLSearchParams({ client_id: attempt.clientId, token: result.refresh_token }), empty: true }) }
      catch { this.ctx.logger.warn('sub2api-account: unsaved authorization could not be revoked') }
      throw new AccountError('storage')
    }
    this.endAttempt(null)
    this.publish({ status: 'signed-in' })
    await this.report(() => this.refreshData())
  }

  private async signupOperation<T>(action: () => Promise<T>, kind: 'policy' | 'code' | 'submit'): Promise<PlatformResult<T>> {
    await this.initialization
    if (this.signupBusy || this.session || this.attempt || this.connectionChanging) return { ok: false, error: 'busy' }
    if (kind !== 'policy') this.signupBusy = true
    try { return { ok: true, data: await this.track(action()) } }
    catch (error) {
      const code = error instanceof AccountError ? error.code : 'network'
      if (kind === 'submit' && ['network', 'timeout', 'protocol', 'server'].includes(code)) return { ok: false, error: 'registration-unknown' }
      return { ok: false, error: code === 'credentials' || code === 'validation' ? 'registration-input' : code }
    } finally { if (kind !== 'policy') this.signupBusy = false }
  }

  /** Read the platform's public registration settings.
   * @returns Enabled signup fields, agreement links and verification requirements.
   */
  @Remote
  getRegistrationOptions(): Promise<PlatformResult<RegistrationOptions>> {
    return this.signupOperation(() => registrationOptions(this.http), 'policy')
  }

  /** Send an email verification code for the current signup attempt.
   * @param id - Form attempt identifier, reused on resend.
   * @param email - Email address being registered.
   * @param code - Platform registration code.
   * @returns platform resend delay in seconds.
   */
  @Remote
  sendRegistrationCode(id: RegistrationId, email: string, code: string): Promise<PlatformResult<number>> {
    return this.signupOperation(() => this.signup.send(this.http, id, email, code), 'code')
  }

  /** Create a platform account from the native signup form.
   * @param input - Confirmed email registration fields.
   * @returns Confirmation after the platform creates the account.
   */
  @Remote
  registerAccount(input: RegistrationInput): Promise<PlatformResult<null>> {
    return this.signupOperation(async () => {
      const http = this.http
      const refreshToken = await this.signup.submit(http, input)
      if (refreshToken) {
        try { await http.request('/api/v1/auth/logout', { body: { refresh_token: refreshToken } }) }
        catch { this.ctx.logger.warn('sub2api-account: signup session revocation failed') }
      }
      return null
    }, 'submit')
  }

  /** Start system-browser authorization with a loopback callback and PKCE.
   * @returns the platform authorization URL and pending account state.
   */
  @Remote
  startSignIn(): Promise<AccountView> {
    return this.report(async () => {
      if (this.attempt !== undefined && this.view.authorizationUrl !== null) return
      const attempt = await this.prepareSignIn()
      this.publish({ authorizationUrl: attempt.authorizationUrl })
    })
  }

  /** Verify platform credentials without persisting the password or browser session.
   * @param email - existing platform email account.
   * @param password - password used only for the current authentication request.
   * @returns signed-in, two-factor-required, or failed state.
   */
  @Remote
  signInWithPassword(email: string, password: string): Promise<AccountView> {
    return this.report(async () => {
      const attempt = await this.prepareSignIn()
      try {
        const result = parse(passwordResponse, await this.http.request('/api/v1/auth/login', { body: { email, password }, signal: attempt.signal }))
        if (this.attempt !== attempt) return
        if ('requires_2fa' in result) {
          attempt.tempToken = result.temp_token
          this.publish({ status: 'two-factor' })
          return
        }
        await this.authorizePassword(attempt, result)
      } catch (error) {
        if (this.attempt === attempt) this.endAttempt(error instanceof AccountError && error.code !== 'authorization' ? error.code : 'credentials')
      }
    })
  }

  private async authorizePassword(
    attempt: SignInAttempt, login: { access_token: string; refresh_token?: string | undefined },
  ): Promise<void> {
    try {
      const result = parse(z.object({ redirect_url: z.string() }), await this.http.request('/api/v1/user/desktop/authorize', {
        token: login.access_token, signal: attempt.signal,
        body: { authorization: attempt.authorization, approved: true, scope: 'desktop', read_only: false },
      }))
      await attempt.accept(new URL(result.redirect_url))
    } finally {
      if (login.refresh_token !== undefined) {
        try { await this.http.request('/api/v1/auth/logout', { body: { refresh_token: login.refresh_token } }) }
        catch { this.ctx.logger.warn('sub2api-account: the temporary browser-session revocation failed') }
      }
    }
  }

  /** Complete the current password login's platform two-factor challenge.
   * @param code - six-digit authenticator code.
   * @returns signed-in state or a retryable two-factor failure.
   */
  @Remote
  finishTwoFactor(code: string): Promise<AccountView> {
    return this.report(async () => {
      const attempt = this.attempt
      if (attempt?.tempToken === undefined || !/^\d{6}$/.test(code)) throw new AccountError('two-factor')
      const result = parse(z.object({ access_token: z.string().min(1), refresh_token: z.string().optional() }),
        await this.http.request('/api/v1/auth/login/2fa', { body: { temp_token: attempt.tempToken, totp_code: code }, signal: attempt.signal }))
      delete attempt.tempToken
      if (this.attempt !== attempt) return
      try {
        await this.authorizePassword(attempt, result)
      } catch (error) {
        if (this.attempt === attempt) this.endAttempt(error instanceof AccountError ? error.code : 'network')
      }
    })
  }

  /** Cancel a pending authorization; an admitted credential commit finishes first.
   * @returns settled account state, excluding late callbacks.
   */
  @Remote
  async cancelSignIn(): Promise<AccountView> {
    if (this.attempt?.committing) await this.attempt.running
    else this.endAttempt(null)
    return this.view
  }

  /** Remove local login and revoke the device grant and associated inference leases.
   * @returns signed-out state; a remote cleanup failure remains visible.
   */
  @Remote
  async signOut(): Promise<AccountView> {
    await this.initialization
    await this.cancelSignIn()
    const session = this.session
    this.revision++
    return this.report(async () => {
      await this.clearRecord(session?.clientId)
      await this.clearCatalogCache()
      this.session = undefined
      this.tokenFlight = undefined
      this.invoiceEnabled = true
      this.clearRoutes()
      this.publish({ status: 'signed-out', invoiceEnabled: true, profile: null, groups: [], selectedGroup: null, hiddenGroups: [], usage: null, usageError: null, error: null })
      if (session === undefined) return
      try {
        await this.http.request('/api/v1/desktop/oauth/revoke', { body: new URLSearchParams({ client_id: session.clientId, token: session.refreshToken }), empty: true })
      } catch { throw new AccountError('revocation') }
    })
  }

  /** Observe initial state and later committed account changes.
   * @param signal - Remote subscription lifetime; ending it does not cancel login.
   * @returns sanitized snapshots with no passwords, tokens or API keys.
   */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<AccountView> {
    await this.initialization
    let pending = true
    let wake: (() => void) | undefined
    const notify = (): void => { pending = true; wake?.() }
    this.listeners.add(notify)
    signal.addEventListener('abort', notify, { once: true })
    try {
      while (!signal.aborted && !this.lifetime.signal.aborted) {
        if (pending) { pending = false; yield this.view; continue }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally {
      this.listeners.delete(notify)
      signal.removeEventListener('abort', notify)
    }
  }
}

export default Sub2apiAccount
