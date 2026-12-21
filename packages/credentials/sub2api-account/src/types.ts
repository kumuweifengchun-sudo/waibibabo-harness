/** Display-safe account data shared by the Host and client. */
import type { Branded } from '@deepseek-ai/dsh-brand'
/** Public settings used by the native email registration form. */
export interface RegistrationOptions {
  readonly enabled: boolean
  readonly emailVerification: boolean
  readonly registrationCode: boolean
  readonly affiliate: boolean
  readonly promo: boolean
  readonly captcha: boolean
  readonly notice: string
  readonly agreements: readonly { readonly id: string; readonly title: string }[]
}
/** Identifies one request to reserve a platform registration code. */
export type RegistrationId = Branded<'RegistrationId'>
/** Registration fields sent only to the account Host and platform. */
export interface RegistrationInput {
  readonly id: RegistrationId
  readonly email: string
  readonly registrationCode: string
  readonly password: string
  readonly emailCode: string
  readonly affiliate: string
  readonly promo: string
}
export type { GatewayId, PaymentOrderId, PaymentChannelId, SubscriptionPlanId, InvoiceId, InvoiceFileId, ImageOutputId,
  MediaTaskKey, MediaTask, VideoRequest, MediaSubmission, MediaReceipt, MediaProgress,
  InvoiceRequestKey, PlatformResult,
  GatewayEndpoint, GatewayView, ImageRequest, ImageReference, ImageReferenceId, ImageUploadLimits, GeneratedImage, ImageResult,
  PaymentMethod, SubscriptionPlan,
  CheckoutView, OrderRequest, PaymentLaunch, PaymentOrder, OrderPage, PlatformPageQuery, SubscriptionView,
  RechargeBatchId, RechargeBatch, RechargeBatchAction, RechargeOffer, RechargeQuote,
  InvoiceFile, InvoiceView, InvoicePage, InvoiceQuote, EvidenceFile, InvoiceRequest, PlatformFile,
  DailyCheckInRecord, DailyCheckInHistory, DailyCheckInStatus } from './platform-types.ts'

/** Server group identifier represented without number coercion on Remote calls. */
export type Sub2apiGroupId = Branded<'Sub2apiGroupId'>
/** Stable server account identifier. */
export type Sub2apiUserId = Branded<'Sub2apiUserId'>
/** Failure categories localized by the account UI. */
export type AccountFailure = 'network' | 'timeout' | 'server' | 'authorization' | 'credentials' | 'captcha' | 'two-factor' | 'protocol' | 'storage' | 'expired' | 'busy' | 'no-models' | 'revocation' | 'upgrade-required' | 'usage-filter' | 'validation' | 'unavailable' | 'uncertain' | 'conflict' | 'invoice-evidence' | 'gateway-unavailable' | 'account-line-unavailable' | 'insecure-gateway' | 'balance' | 'model-limits' | 'payment-gateway'
  | 'registration-input' | 'registration-code' | 'registration-expired' | 'registration-unknown' | 'email-code' | 'email-rate' | 'email-exists'
  | 'email-domain' | 'payment-limit' | 'payment-return' | 'payment-channel' | 'payment-input' | 'ledger-unavailable' | 'ledger-rate'
  | 'business-suffix' | 'business-exhausted' | 'business-inactive' | 'business-ambiguous' | 'business-lookup'
  | 'check-in-automatic' | 'invoice-disabled'
  | 'client-restricted'
/** Inference wire protocols implemented by the bundled adapter. */
export type ModelProtocol = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai'
/** A user override or automatic model-specific selection. */
export type ModelProtocolChoice = 'auto' | ModelProtocol
/** Responses delivery preference; WebSocket retains safe HTTP fallback. */
export type ModelTransport = 'sse' | 'websocket'
/** Shared defaults for all models and groups of the signed-in platform account. */
export interface ModelLimits {
  readonly contextWindow: number
  readonly maxInputTokens: number
  readonly maxOutputTokens: number
}
/** Rule that supplied the effective token capacity of a model. */
export type ModelLimitSource = 'auto' | 'global' | 'group' | 'model'
/** Effective token capacities and winning configuration tier for one model. */
export interface EffectiveModelLimit {
  readonly contextWindow: number
  readonly maxOutputTokens: number
  readonly source: ModelLimitSource
}
/** Protocol selected for one model in the active group. */
export interface ModelProtocolView {
  readonly model: string
  readonly choice: ModelProtocolChoice
  readonly effective: ModelProtocol
  /** Selected Responses transport; null for protocols without WebSocket support. */
  readonly transport: ModelTransport | null
}
/** Account details exposed without login or inference credentials. */
export interface AccountProfile {
  readonly id: Sub2apiUserId
  readonly email: string
  readonly name: string
  readonly balance: number
}
/** One group the authenticated user can select. */
export interface AccountGroup {
  readonly id: Sub2apiGroupId
  readonly name: string
  readonly platform: string
  readonly imageGeneration: boolean
  /** Whether the group permits native MiniMax video tasks. */
  readonly videoGeneration?: boolean
  /** Whether this Antigravity group only allows official Antigravity clients. */
  readonly antigravityOnly?: boolean
  /** Number of chat models loaded in this group's catalog, when known. */
  readonly modelCount?: number
}
/** Authoritative account usage reported by the server. */
export interface AccountUsage {
  readonly todayRequests: number
  readonly todayCost: number
  readonly totalRequests: number
  readonly totalCost: number
}
/** Device-local account routing, independent of inference endpoints and sign-in credentials. */
export interface AccountConnectionView {
  readonly origins: readonly string[]
  /** Null selects the fastest verified account origin automatically. */
  readonly selected: string | null
  readonly active: string | null
}
/** Device-local switches controlling whether WSS exposes image and video generation features. */
export interface MediaFeaturesView {
  readonly imageGenerationEnabled: boolean
  readonly videoGenerationEnabled: boolean
}
/** Complete safe snapshot, including pending browser or two-factor sign-in. */
export interface AccountView {
  readonly productName: string
  readonly platformOrigin: string
  readonly connection?: AccountConnectionView
  readonly mediaFeatures?: MediaFeaturesView
  /** Whether the platform currently allows invoice applications; omitted defaults to enabled. */
  readonly invoiceEnabled?: boolean
  readonly status: 'signed-out' | 'signing-in' | 'two-factor' | 'signed-in'
  readonly authorizationUrl: string | null
  readonly profile: AccountProfile | null
  readonly groups: readonly AccountGroup[]
  readonly selectedGroup: Sub2apiGroupId | null
  /** Groups hidden from conversation model pickers by user choice while remaining configurable in settings. */
  readonly hiddenGroups?: readonly Sub2apiGroupId[]
  readonly models: readonly string[]
  readonly modelProtocols: readonly ModelProtocolView[]
  readonly modelLimits: ModelLimits
  /** Whether the signed-in session stores a custom fallback allocation in modelLimits. */
  readonly modelLimitsCustomized?: boolean
  /** Explicit allocation shared by unoverridden models in the currently selected group. */
  readonly groupLimitOverride?: ModelLimits
  /** Explicit group-wide allocations keyed by group ID across the signed-in account. */
  readonly groupLimitOverrides?: Readonly<Record<string, ModelLimits>>
  /** Upload limits shared with the image form before it reads local files. */
  readonly imageUploadLimits: import('./platform-types.ts').ImageUploadLimits
  /** Recommended time between read-only media task polls. */
  readonly mediaPollIntervalMs?: number
  /** Explicit allocations for models of the currently selected group; absent entries inherit group or automatic limits. */
  readonly modelLimitOverrides: Readonly<Record<string, ModelLimits>>
  /** Resolved capacities for models of the currently selected group, keyed by model ID. */
  readonly effectiveModelLimits?: Readonly<Record<string, EffectiveModelLimit>>
  /** Whether the last automatic balance refresh failed; retained amounts remain visible. */
  readonly balanceStale: boolean
  readonly usage: AccountUsage | null
  /** Statistics may be unavailable without preventing account and model access. */
  readonly usageError?: AccountFailure | null
  readonly error: AccountFailure | null
}

/** Identifier of one user-owned usage record. */
export type Sub2apiUsageId = Branded<'Sub2apiUsageId'>
/** Filters shared by the usage table and its server-calculated totals. */
export interface UsageQuery {
  readonly page: number
  readonly pageSize: number
  readonly startDate: string
  readonly endDate: string
  readonly timezone: string
  readonly model: string
  readonly groupId: Sub2apiGroupId | null
  readonly stream: boolean | null
  readonly requestType?: 'sync' | 'stream' | 'ws_v2'
}
/** User-visible usage fields; API credentials and upstream account details are excluded. */
export interface UsageRecord {
  readonly id: Sub2apiUsageId
  readonly createdAt: string
  readonly model: string
  readonly requestId: string
  readonly group: string | null
  readonly apiKey: string | null
  readonly endpoint: string | null
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly inputCost: number
  readonly outputCost: number
  readonly cacheReadCost: number
  readonly cacheWriteCost: number
  readonly totalCost: number
  readonly actualCost: number
  readonly multiplier: number
  readonly durationMs: number | null
  readonly firstTokenMs: number | null
  readonly stream: boolean
  readonly requestType?: string
  readonly reasoningEffort?: string
  readonly cacheWrite5mTokens?: number
  readonly cacheWrite1hTokens?: number
  readonly billingType: number
  readonly imageCount: number
  readonly responseModel?: string
  readonly videoCount?: number
  readonly videoDurationSeconds?: number
  readonly videoResolution?: string
}
/** One page plus totals for the entire selected date range and filters. */
export interface UsagePage {
  readonly items: readonly UsageRecord[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
  readonly totalPages: number
  readonly requests: number | null
  readonly tokens: number | null
  readonly cost: number | null
  readonly statisticsError?: AccountFailure
}
/** Query failure stays in the usage surface and never becomes an empty successful result. */
export type UsageResult = { readonly ok: true; readonly data: UsagePage } | { readonly ok: false; readonly error: AccountFailure }
/** Short-lived scoped session handed only to the Electron main process for authenticated updates. */
export interface DesktopUpdateAuthSession {
  readonly origin: string
  readonly token: string
  readonly expiresAt: string
}
