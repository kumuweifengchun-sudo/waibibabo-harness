/** Platform reasoning metadata combined with the bundled native model catalog. */
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import type { BuiltinProvider } from '@earendil-works/pi-ai/providers/all'
import type { Api, Model, ModelThinkingLevel, ThinkingLevelMap } from '@earendil-works/pi-ai'
import type { ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai/config'
import { z } from 'zod'
import { AccountError } from './http.ts'
import { geminiToolCallFailure, INCOMPLETE_TOOL_CALL } from './gemini-tool-calls.ts'

/** Validated platform model listing, including optional gateway reasoning capabilities. */
export const platformModelsResponse = z.object({ data: z.array(z.object({
  id: z.string().min(1), context_window: z.number().int().positive().optional(), max_output_tokens: z.number().int().positive().optional(),
  supported_endpoints: z.array(z.string()).optional(),
  input_modalities: z.array(z.string()).optional(),
  reasoningEffort: z.string().optional(),
  supportsReasoningEffort: z.boolean().optional(),
  reasoningEfforts: z.array(z.object({ value: z.string(), label: z.string().optional(), default: z.boolean().optional() })).optional(),
})) })

/** Parsed gateway catalog retained for protocol and capacity changes. */
export type PlatformModelCatalog = z.infer<typeof platformModelsResponse>['data']

const manifestEntry = z.object({
  slug: z.string(), input_modalities: z.array(z.string()).nullish(),
  supported_reasoning_levels: z.array(z.object({ effort: z.string() })).nullish(),
  default_reasoning_level: z.string().nullish(),
  context_window: z.number().int().positive().nullish(), max_output_tokens: z.number().int().positive().nullish(),
})

/** Supplement authorized IDs with matching Codex metadata. Older gateways may only serve the ordinary list.
 * @param catalog - Models authorized by the group, in display order.
 * @param fetchManifest - Authenticated request returning the optional Codex manifest JSON.
 * @param signal - Optional caller cancellation.
 * @returns the ordinary catalog enriched by exact slug matches.
 */
export async function enrichModelCatalog(catalog: PlatformModelCatalog, fetchManifest: () => Promise<unknown>,
  signal?: AbortSignal): Promise<PlatformModelCatalog> {
  if (!catalog.length) return catalog
  let value: unknown
  try {
    value = await fetchManifest()
  } catch (error) {
    if (signal?.aborted || !(error instanceof AccountError) || error.code === 'authorization') throw error
    return catalog
  }
  const manifest = z.object({ models: z.array(z.unknown()) }).safeParse(value)
  if (!manifest.success) return catalog
  const entries = new Map<string, z.infer<typeof manifestEntry>>()
  for (const raw of manifest.data.models) {
    const parsed = manifestEntry.safeParse(raw)
    if (parsed.success) entries.set(parsed.data.slug, parsed.data)
  }
  return catalog.map((model) => {
    const metadata = entries.get(model.id)
    if (!metadata) return model
    return { ...model, input_modalities: model.input_modalities ?? metadata.input_modalities ?? undefined,
      context_window: model.context_window ?? metadata.context_window ?? undefined,
      max_output_tokens: model.max_output_tokens ?? metadata.max_output_tokens ?? undefined,
      reasoningEffort: model.reasoningEffort ?? metadata.default_reasoning_level ?? undefined,
      reasoningEfforts: model.reasoningEfforts ?? metadata.supported_reasoning_levels?.map(({ effort }) => ({ value: effort })) }
  })
}

/** Recover a retired Antigravity tier only if its exact public family is still authorized.
 * @param previous - Model selected before the catalog refresh.
 * @param catalog - Current group catalog.
 * @returns the matching public ID, if present.
 */
export function antigravityBase(previous: string, catalog: PlatformModelCatalog): string | undefined {
  if (!/^(?:gemini-|claude-|gpt-oss-)/u.test(previous)) return undefined
  const base = previous.replace(/-(?:tiered-(?:minimal|low|medium|high|xhigh)|minimal|low|medium|high|xhigh|max|tiered|thinking)$/u, '')
  return base !== previous && catalog.some(model => model.id === base) ? base : undefined
}

function stripClaudePrefix(name: string): string {
  return name.replace(/^(?:(?:us|eu|apac|jp|au|us-gov|global)\.)?anthropic\./u, '')
}

function canonicalClaudeId(id: string): string {
  return stripClaudePrefix(id.replace(/^.*[/:]/u, '').toLowerCase())
    .replace(/\[1m\]$/u, '')
    .replace(/-thinking$/u, '')
    .replace(/-\d{8}$/u, '')
    .replace(/^(claude-(?:opus|sonnet|haiku|fable|mythos)-\d+)\.(\d+)/u, '$1-$2')
}

function adaptiveClaudeModel(id: string): boolean {
  const name = canonicalClaudeId(id)
  return /^claude-(?:fable|mythos)(?:[-.]|$)/u.test(name)
    || /^claude-(?:opus|sonnet|haiku)-(?:4-(?:[6-9]|\d{2,})|(?:[5-9]|\d{2,}))(?:[-.]|$)/u.test(name)
}

function gpt63AstraModel(id: string): boolean {
  const name = id.replace(/^.*[/:]/u, '').toLowerCase()
  return /^gpt-6[._-]3-astra(?:-\d{4}-\d{2}-\d{2})?$/u.test(name)
}

function multimodalNativeFamily(id: string): boolean {
  const name = stripClaudePrefix(id.replace(/^.*[/:]/u, '').toLowerCase())
  if (gpt63AstraModel(name)) return true
  if (name.startsWith('claude-')) return !/^claude-(?:2|instant)(?:[-.]|$)/u.test(name)
  if (name.startsWith('gemini-')) return !/(?:^|-)(?:tts|embedding)(?:-|$)/u.test(name)
  if (name === 'grok' || name === 'grok-latest' || name === 'composer-2.5' || name.startsWith('grok-')) {
    if (/(?:^|-)(?:audio|video)(?:-|$)/u.test(name)) return false
    return name === 'grok' || name === 'grok-latest' || name === 'composer-2.5'
      || /^grok-(?:[4-9](?:[-.]|$)|build(?:[-.]|$)|composer(?:[-.]|$))/u.test(name)
      || /(?:^|-)vision(?:-|$)/u.test(name)
  }
  return /^minimax-m3(?:[-.]|$)/u.test(name)
}

function nativeModel(id: string, api: Api): Model<Api> | undefined {
  const name = stripClaudePrefix((id.split(/[/:]/u).at(-1) ?? id).toLowerCase()).replace(/^(claude-.*)\[1m\]$/u, '$1')
  let provider: BuiltinProvider
  if (/^(gpt|chatgpt|codex|o[1-9])(?:[-_.]|$)/u.test(name)) provider = 'openai'
  else if (name.startsWith('claude-')) provider = 'anthropic'
  else if (name.startsWith('gemini-')) provider = 'google'
  else if (name === 'grok' || name.startsWith('grok-')) provider = 'xai'
  else if (name.startsWith('deepseek-')) provider = 'deepseek'
  else if (name.startsWith('minimax-')) provider = 'minimax'
  else if (name.startsWith('kimi-')) provider = 'moonshotai'
  else if (name.startsWith('glm-')) provider = 'zai'
  else if (api === 'anthropic-messages') provider = 'anthropic'
  else if (api === 'google-generative-ai') provider = 'google'
  else provider = 'openai'
  const models = getBuiltinModels(provider)
  const catalogId = name === 'deepseek-v4-flash' ? 'deepseek-flash' : name
  const exact = models.find(model => model.id.toLowerCase() === catalogId)
  if (exact !== undefined || provider !== 'anthropic') return exact
  const canonical = canonicalClaudeId(id)
  return canonical === catalogId ? undefined : models.find(model => model.id.toLowerCase() === canonical)
}

function platformEfforts(entries: NonNullable<PlatformModelCatalog[number]['reasoningEfforts']>, api: Api): ThinkingLevelMap | undefined {
  const map: ThinkingLevelMap = { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null }
  const levels: readonly ModelThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  for (const { value } of entries) {
    const normalized = value.toLowerCase()
    const level = normalized === 'none' ? 'off' : levels.find(candidate => candidate === normalized)
    if (level !== undefined && !(api === 'google-generative-ai' && (level === 'xhigh' || level === 'max'))) map[level] = value
  }
  return levels.some(level => level !== 'off' && map[level] !== null) ? map : undefined
}

function reasoningCompat(native: Model<Api>, model: Model<Api>): Model<Api>['compat'] {
  const compat = native.compat
  if (native.api !== model.api || compat === undefined) return model.compat
  return { ...model.compat,
    ...'thinkingFormat' in compat ? { thinkingFormat: compat.thinkingFormat } : {},
    ...'supportsReasoningEffort' in compat ? { supportsReasoningEffort: compat.supportsReasoningEffort } : {},
    ...'requiresReasoningContentOnAssistantMessages' in compat
      ? { requiresReasoningContentOnAssistantMessages: compat.requiresReasoningContentOnAssistantMessages } : {},
    ...'forceAdaptiveThinking' in compat ? { forceAdaptiveThinking: compat.forceAdaptiveThinking } : {},
    ...'supportsTemperature' in compat ? { supportsTemperature: compat.supportsTemperature } : {} }
}

/** Enrich a group route without replacing its model ids, credentials, capacities or gateway URLs.
 * @param profile - Validated group route owned by the signed-in account.
 * @param catalog - Platform model capabilities; explicit declarations override bundled reasoning metadata.
 * @param platform - Group platform for public Gemini model families; omitted values use only advertised and native metadata.
 * @returns a route whose model selector and request serializer use the same reasoning capabilities.
 */
export function withModelCapabilities(profile: ResolvedPiAiProviderProfile, catalog: PlatformModelCatalog,
  platform?: string): ResolvedPiAiProviderProfile {
  const provider = profile.piProvider
  if (provider === undefined) return profile
  const entries = new Map(catalog.map(model => [model.id, model]))
  const reasoningDefaults = new Map<string, ModelThinkingLevel>()
  const models = provider.getModels().map((model) => {
    const native = nativeModel(model.id, model.api)
    const entry = entries.get(model.id)
    const kimi = /^k3\.1-pro(?:-highspeed)?$/iu.test(model.id.split(/[/:]/u).at(-1) ?? '')
    const adaptiveClaude = adaptiveClaudeModel(model.id)
    const gpt63Astra = gpt63AstraModel(model.id)
    const gemini = ['antigravity', 'gemini', 'composite'].includes(platform ?? '')
      && /^gemini-4-(?:argon|carbon|hydrogen|neon)$/u.test(model.id)
    const fallback = kimi ? ['low', 'high', 'max']
      : gemini ? ['low', 'medium', 'high', 'xhigh']
        : gpt63Astra ? ['low', 'medium', 'high', 'xhigh', 'max']
          : adaptiveClaude && native === undefined ? ['low', 'medium', 'high', 'xhigh', 'max']
            : undefined
    const fallbackDefault = gpt63Astra ? 'low' : fallback ? 'high' : undefined
    // Codex manifests emit a "none" placeholder for non-OpenAI models whose accounts have no synced capability snapshot.
    const ignorePlaceholder = entry?.supportsReasoningEffort !== false
      && (fallback !== undefined || (native?.reasoning === true && native.provider === 'google'))
      && entry?.reasoningEfforts !== undefined
      && platformEfforts(entry.reasoningEfforts, model.api) === undefined
    const listedEfforts = ignorePlaceholder ? undefined : entry?.reasoningEfforts
    const advertised = listedEfforts ?? fallback?.map(value => ({ value }))
    const efforts = advertised && platformEfforts(advertised, model.api)
    const reasoning = entry?.supportsReasoningEffort === false ? false
      : advertised !== undefined ? efforts !== undefined : native?.reasoning ?? false
    const compat = native === undefined ? undefined : reasoningCompat(native, model)
    const adaptiveCompat = model.api === 'anthropic-messages' && (kimi || adaptiveClaude)
      ? { ...compat, forceAdaptiveThinking: true, ...(native === undefined && adaptiveClaude ? { supportsTemperature: false } : {}) }
      : compat
    const defaultEffort = listedEfforts?.find(option => option.default)?.value
      ?? (ignorePlaceholder ? undefined : entry?.reasoningEffort) ?? fallbackDefault
    const level = defaultEffort === 'none' ? 'off' : defaultEffort
    const matched = efforts && (Object.keys(efforts) as ModelThinkingLevel[]).find(key => key === level && efforts[key] != null)
    if (reasoning && matched) reasoningDefaults.set(model.id, matched)
    const inputs = entry?.input_modalities?.length ? entry.input_modalities : native?.input
    // Codex manifests default non-OpenAI/Grok/DeepSeek platforms to ["text"] without full upstream snapshots,
    // and newer/tiered Gemini and Claude ids may be absent from the bundled catalog; native multimodal families still accept images.
    const input: Model<Api>['input'] = inputs?.includes('image') || multimodalNativeFamily(model.id)
      ? ['text', 'image'] : ['text']
    return { ...model, reasoning,
      input,
      ...native?.thinkingLevelMap === undefined ? {} : { thinkingLevelMap: native.thinkingLevelMap },
      ...adaptiveCompat === undefined ? {} : { compat: adaptiveCompat },
      ...efforts === undefined ? {} : { thinkingLevelMap: efforts } }
  })
  const retryPolicy = profile.retryPolicy
  return { ...profile, modelReasoningDefaults: reasoningDefaults, piProvider: { ...provider, getModels: () => models },
    retryPolicy: retryPolicy.mode === 'normal'
      ? { ...retryPolicy, retryableCodes: [...new Set([...retryPolicy.retryableCodes, INCOMPLETE_TOOL_CALL])] } : retryPolicy,
    validateToolCalls: (response, context, model) => geminiToolCallFailure(response, context, model, platform) }
}
