/** Account-wide, group-scoped, and family-aware model token budgets. */
import { z } from 'zod'
import { AccountError } from './http.ts'
import type { EffectiveModelLimit, ModelLimits } from './types.ts'

const CODEX_FALLBACK_WINDOW = 272_000
const GEMINI_CONTEXT_WINDOW = 1_048_576
const GEMINI_MAX_OUTPUT_TOKENS = 65_536
const GPT_CONTEXT_WINDOW = 486_400
const CLAUDE_CONTEXT_WINDOW = 262_144
const CLAUDE_LONG_CONTEXT_WINDOW = 1_048_576
const CLAUDE_LONG_MAX_OUTPUT_TOKENS = 64_000

/** Validates persisted and remotely supplied token budgets. */
export const modelLimitsSchema = z.object({
  contextWindow: z.number().int().min(1024),
  maxInputTokens: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
}).refine(value => value.maxInputTokens + value.maxOutputTokens <= value.contextWindow)

/** Validate a complete token-budget choice before persistence or model registration.
 * @param value - User or deployment supplied token budgets.
 * @returns validated budgets, rejecting incompatible input and output allocations.
 */
export function parseModelLimits(value: unknown): ModelLimits {
  const result = modelLimitsSchema.safeParse(value)
  if (!result.success) throw new AccountError('model-limits')
  return result.data
}

/** Resolve the window used by existing compaction after reserving the configured output.
 * @param limits - Validated context, input and output budgets.
 * @returns effective context window, which leaves at most the configured input capacity.
 */
export function effectiveContextWindow(limits: ModelLimits): number {
  return Math.min(limits.contextWindow, limits.maxInputTokens + limits.maxOutputTokens)
}

/** Resolved per-model capacity and the configuration tier that supplied it. */
export type ResolvedModelCapacity = EffectiveModelLimit

function capOutput(rawOutput: number, contextWindow: number): number {
  return Math.min(rawOutput, Math.max(1, contextWindow - 1))
}

/** Resolve effective context and output token caps across model, group, family, and fallback tiers.
 * @param model - Listed catalog entry with optional server-supplied capacities.
 * @param options - Explicit overrides and account defaults.
 * @returns effective token capacities and their winning tier.
 */
export function resolveModelCapacity(
  model: { readonly id: string; readonly context_window?: number | undefined; readonly max_output_tokens?: number | undefined },
  options: {
    readonly modelOverride?: ModelLimits | undefined
    readonly groupOverride?: ModelLimits | undefined
    readonly globalCustom?: ModelLimits | undefined
    readonly defaults: ModelLimits
  },
): ResolvedModelCapacity {
  if (options.modelOverride !== undefined) {
    return {
      contextWindow: effectiveContextWindow(options.modelOverride),
      maxOutputTokens: options.modelOverride.maxOutputTokens,
      source: 'model',
    }
  }
  if (options.groupOverride !== undefined) {
    return {
      contextWindow: effectiveContextWindow(options.groupOverride),
      maxOutputTokens: options.groupOverride.maxOutputTokens,
      source: 'group',
    }
  }
  const name = model.id.replace(/^.*[/:]/u, '').toLowerCase()
  const listedWindow = model.context_window
  if (name.startsWith('gemini-')) {
    const contextWindow = listedWindow !== undefined && listedWindow !== CODEX_FALLBACK_WINDOW ? listedWindow : GEMINI_CONTEXT_WINDOW
    return { contextWindow, maxOutputTokens: capOutput(model.max_output_tokens ?? GEMINI_MAX_OUTPUT_TOKENS, contextWindow), source: 'auto' }
  }
  if (name.startsWith('claude-')) {
    if (name.endsWith('[1m]')) {
      const contextWindow = listedWindow !== undefined && listedWindow >= 900_000 ? listedWindow : CLAUDE_LONG_CONTEXT_WINDOW
      return {
        contextWindow, maxOutputTokens: capOutput(model.max_output_tokens ?? CLAUDE_LONG_MAX_OUTPUT_TOKENS, contextWindow), source: 'auto',
      }
    }
    const contextWindow = listedWindow !== undefined && listedWindow !== CODEX_FALLBACK_WINDOW && listedWindow !== 1_000_000
      ? listedWindow : CLAUDE_CONTEXT_WINDOW
    return {
      contextWindow, maxOutputTokens: capOutput(model.max_output_tokens ?? options.defaults.maxOutputTokens, contextWindow), source: 'auto',
    }
  }
  if (/^(?:gpt|chatgpt|codex|o[1-9])(?:[-_.]|$)/u.test(name)) {
    const contextWindow = listedWindow !== undefined && ![CODEX_FALLBACK_WINDOW, 500_000, 1_050_000].includes(listedWindow)
      ? listedWindow : GPT_CONTEXT_WINDOW
    return {
      contextWindow, maxOutputTokens: capOutput(model.max_output_tokens ?? options.defaults.maxOutputTokens, contextWindow), source: 'auto',
    }
  }
  if (listedWindow !== undefined && listedWindow !== CODEX_FALLBACK_WINDOW) {
    return {
      contextWindow: listedWindow,
      maxOutputTokens: capOutput(model.max_output_tokens ?? options.defaults.maxOutputTokens, listedWindow),
      source: 'auto',
    }
  }
  if (options.globalCustom !== undefined) {
    return {
      contextWindow: effectiveContextWindow(options.globalCustom),
      maxOutputTokens: options.globalCustom.maxOutputTokens,
      source: 'global',
    }
  }
  const contextWindow = effectiveContextWindow(options.defaults)
  return {
    contextWindow,
    maxOutputTokens: capOutput(model.max_output_tokens ?? options.defaults.maxOutputTokens, contextWindow),
    source: 'auto',
  }
}
