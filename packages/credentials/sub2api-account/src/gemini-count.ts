/** Read-only Gemini input preflight on the inference route of the prepared request. */
import { z } from 'zod'
import { AccountError, type PlatformClient } from './http.ts'

const sdkPayload = z.object({ contents: z.array(z.unknown()), config: z.object({
  systemInstruction: z.string().optional(), tools: z.array(z.unknown()).optional(), toolConfig: z.unknown().optional(),
}).optional() })

/** Count the input actually sent by the Gemini SDK when a long request approaches its budget.
 * @param client - Same group inference gateway as the prepared model.
 * @param ratio - Estimate-to-budget fraction for starting a count, or zero to disable.
 * @param timeoutMs - Deadline for this optional read.
 * @returns a preflight that defers to normal inference if the counting operation is unavailable.
 */
export function geminiTokenCounter(client: PlatformClient, ratio: number, timeoutMs: number) {
  return async (payload: unknown, model: string, inputBudget: number, token: string, signal: AbortSignal): Promise<number | undefined> => {
    if (ratio === 0 || !/^(?!\.+$)(?!.*\.\.)[\w./:-]+$/u.test(model)) return undefined
    const parsed = sdkPayload.safeParse(payload)
    if (!parsed.success) return undefined
    const { contents, config } = parsed.data
    const request = { model: 'models/' + model, contents, ...config?.systemInstruction && {
      systemInstruction: { parts: [{ text: config.systemInstruction }] } },
    ...config?.tools && { tools: config.tools }, ...config?.toolConfig !== undefined && { toolConfig: config.toolConfig } }
    if (Buffer.byteLength(JSON.stringify(request)) / 3 < inputBudget * ratio) return undefined
    try {
      const value = await client.request('/v1beta/models/' + encodeURIComponent(model) + ':countTokens', {
        token, signal, timeoutMs, body: { generateContentRequest: request },
      })
      const counted = z.object({ totalTokens: z.number().int().positive() }).safeParse(value)
      return counted.success ? counted.data.totalTokens : undefined
    } catch (error) {
      if (signal.aborted || !(error instanceof AccountError)) throw error
      return undefined
    }
  }
}
