/** Gemini tool identity checks for native and Messages gateway responses. */
import { getCurrentTools, normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import type { AssistantMessage, Context as PiContext } from '@earendil-works/pi-ai'
import type { LlmFailure } from '@deepseek-ai/dsh-llm'
import { GEMINI_MODEL } from './model-protocol.ts'

/** Retryable before dispatch, even when the same response contains executable calls. */
export const INCOMPLETE_TOOL_CALL = 'SUB2API_INCOMPLETE_TOOL_CALL'

/** Check tool names against the declarations available on this request.
 * @param response - Completed provider response, before its calls are committed.
 * @param context - Prepared request, including tool additions and removals.
 * @param model - Requested model ID, including any gateway prefix.
 * @param platform - Selected group platform, identifying Gemini groups that use model aliases.
 * @returns A retryable failure for a missing tool name or required argument.
 */
export function geminiToolCallFailure(
  response: AssistantMessage, context: PiContext, model: string, platform?: string,
): LlmFailure | undefined {
  if (response.api !== 'google-generative-ai'
    && !(response.api === 'anthropic-messages' && (platform === 'gemini' || GEMINI_MODEL.test(model)))) return
  const tools = getCurrentTools(normalizeContext(context).messages)
  for (const call of response.content) {
    if (call.type !== 'toolCall') continue
    const tool = tools.find(t => t.name === call.name)
    // The Gemini-to-Messages bridge substitutes "tool" for an absent function name.
    if (typeof call.name !== 'string' || call.name.trim() === '' || (call.name === 'tool' && !tool)) {
      return { code: INCOMPLETE_TOOL_CALL, message: 'Gemini 网关返回了缺少工具名的调用，本次响应中的工具均未执行。请重新生成此步。' }
    }
    const schema = tool?.parameters
    const required = schema && 'required' in schema ? schema.required : undefined
    if (Array.isArray(required)) {
      const missing = required.filter((key): key is string => typeof key === 'string' && !Object.hasOwn(call.arguments, key))
      if (missing.length) return { code: INCOMPLETE_TOOL_CALL,
        message: `Gemini 网关返回的 ${call.name} 调用缺少必填参数 ${missing.join('、')}。本次响应中的工具均未执行。请重新生成此步。` }
    }
  }
}
