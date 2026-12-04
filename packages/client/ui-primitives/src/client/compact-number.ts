/** Compact human-readable numeric counts shared across client presenters. @module @deepseek-ai/dsh-client-ui-primitives/compact-number */

/** Optional locale-owned unit formatters for compact count tiers. */
export interface CompactNumberUnits {
  thousand: (value: string) => string
  million: (value: string) => string
  billion: (value: string) => string
}

const DEFAULT_UNITS: CompactNumberUnits = {
  thousand: value => `${value}K`,
  million: value => `${value}M`,
  billion: value => `${value}B`,
}

function formatScaled(scaled: number): string {
  return scaled >= 100
    ? String(Math.round(scaled))
    : String(Math.round(scaled * 10) / 10)
}

/**
 * Format a numeric count into compact K / M / B notation (`517`, `3K`, `12.2K`, `273K`, `3M`, `752M`, `1.2B`).
 * Values under 100 of the chosen unit round to one decimal place without a trailing `.0`;
 * values at or above 100 round to a whole unit. Boundary values that would round to `1000`
 * promote to the next tier (`999,500` -> `1M`, `999,500,000` -> `1B`).
 * @param value - Finite numeric count; negative values keep their sign.
 * @param units - Optional locale-owned tier formatters; defaults to `K`, `M`, and `B`.
 * @returns Compact count string.
 */
export function formatCompactNumber(value: number, units: CompactNumberUnits = DEFAULT_UNITS): string {
  const prefix = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  if (abs < 1_000) return `${prefix}${abs}`

  const thousands = abs / 1_000
  if (thousands < 999.5) return `${prefix}${units.thousand(formatScaled(thousands))}`

  const millions = abs / 1_000_000
  if (millions < 999.5) return `${prefix}${units.million(formatScaled(millions))}`

  return `${prefix}${units.billion(formatScaled(abs / 1_000_000_000))}`
}

/**
 * Format an exact integer count with three-digit grouping (e.g. `751,529,171`).
 * @param value - Finite numeric count; fractional inputs are rounded to the nearest integer.
 * @param separator - Group separator between three-digit chunks; defaults to `,`.
 * @returns Exact grouped integer string.
 */
export function formatGroupedNumber(value: number, separator = ','): string {
  const prefix = value < 0 ? '-' : ''
  const digits = String(Math.round(Math.abs(value)))
  const groups: string[] = []
  for (let end = digits.length; end > 0; end -= 3) {
    groups.unshift(digits.slice(Math.max(0, end - 3), end))
  }
  return `${prefix}${groups.join(separator)}`
}
