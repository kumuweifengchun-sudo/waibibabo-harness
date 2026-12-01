/** Machine-routable failures for the built-in Obscura browser provider. @module */

import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every {@link ObscuraBrowserError} code:
 * - `OBSCURA_EXECUTABLE_NOT_FOUND` — no usable Obscura executable was found in config, bundled runtime, env, or PATH.
 * - `OBSCURA_OWNER_NOT_LIVE` — the calling Agent is no longer active or the provider is shutting down.
 * - `OBSCURA_FOREIGN_SESSION` — the browser tool or resource belongs to another Session's browser.
 * - `OBSCURA_CLEANUP_FAILED` — closing one or more Obscura browser processes failed.
 */
export const OBSCURA_BROWSER_ERROR_CODES = [
  'OBSCURA_EXECUTABLE_NOT_FOUND',
  'OBSCURA_OWNER_NOT_LIVE',
  'OBSCURA_FOREIGN_SESSION',
  'OBSCURA_CLEANUP_FAILED',
] as const

/** One code from {@link OBSCURA_BROWSER_ERROR_CODES}. */
export type ObscuraBrowserErrorCode = typeof OBSCURA_BROWSER_ERROR_CODES[number]

/** Structured failure raised by the Obscura browser provider. */
export class ObscuraBrowserError extends HarnessError {
  override readonly code: ObscuraBrowserErrorCode

  /**
   * @param message - actionable failure summary naming the cause and safe next step.
   * @param code - machine-routable error code.
   * @param options - optional underlying cause.
   */
  constructor(message: string, code: ObscuraBrowserErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'ObscuraBrowserError'
    this.code = code
  }
}
