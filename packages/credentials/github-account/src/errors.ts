/** Typed error hierarchy and secret redaction for `@deepseek-ai/dsh-github-account`. */
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { GitHubFailureCode, GitHubResult } from './types.ts'

/** Structured domain error carrying a stable {@link GitHubFailureCode}. */
export class GitHubAccountError extends HarnessError {
  /** Stable category used by account callers to select recovery. */
  readonly failureCode: GitHubFailureCode

  /**
   * Create a structured GitHub account error.
   * @param failureCode - stable failure taxonomy code.
   * @param message - sanitized, actionable diagnostic message.
   * @param options - optional underlying cause.
   */
  constructor(failureCode: GitHubFailureCode, message: string, options?: ErrorOptions) {
    super(message, `GITHUB_${failureCode.toUpperCase().replaceAll('-', '_')}`, options)
    this.name = 'GitHubAccountError'
    this.failureCode = failureCode
  }
}

/**
 * Scrub any literal or URL-encoded token occurrences from diagnostics before returning or logging.
 * @param text - diagnostic message or command output.
 * @param secrets - secret strings that must never appear in output.
 * @returns redacted string.
 */
export function redactSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let result = text
  for (const secret of secrets) {
    if (!secret || secret.length < 4) continue
    result = result.replaceAll(secret, '[redacted]')
    const encoded = encodeURIComponent(secret)
    if (encoded !== secret) {
      result = result.replaceAll(encoded, '[redacted]')
    }
  }
  return result
}

/**
 * Convert an unknown thrown value into a sanitized {@link GitHubResult} failure.
 * @param error - caught exception.
 * @param secrets - secrets to strip from the message.
 * @returns typed failure result.
 */
export function toFailureResult<T = never>(
  error: unknown,
  secrets: readonly (string | undefined)[] = [],
): GitHubResult<T> {
  if (error instanceof GitHubAccountError) {
    return {
      ok: false,
      error: error.failureCode,
      message: redactSecrets(error.message, secrets),
    }
  }
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      return {
        ok: false,
        error: 'timeout',
        message: redactSecrets(error.message || 'GitHub request timed out.', secrets),
      }
    }
    return {
      ok: false,
      error: 'unknown',
      message: redactSecrets(error.message || 'Unexpected GitHub error.', secrets),
    }
  }
  return {
    ok: false,
    error: 'unknown',
    message: 'Unexpected GitHub error.',
  }
}
