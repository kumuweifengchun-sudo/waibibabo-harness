import { describe, expect, it } from 'vitest'
import { formatCompactNumber, formatGroupedNumber } from '../src/client/compact-number.ts'

describe('formatCompactNumber', () => {
  it('formats counts across exact, K, M, and B tiers and promotes boundary rounding', () => {
    expect(formatCompactNumber(0)).toBe('0')
    expect(formatCompactNumber(517)).toBe('517')
    expect(formatCompactNumber(999)).toBe('999')
    expect(formatCompactNumber(1_000)).toBe('1K')
    expect(formatCompactNumber(3_000)).toBe('3K')
    expect(formatCompactNumber(8_983)).toBe('9K')
    expect(formatCompactNumber(12_240)).toBe('12.2K')
    expect(formatCompactNumber(32_828)).toBe('32.8K')
    expect(formatCompactNumber(99_949)).toBe('99.9K')
    expect(formatCompactNumber(99_950)).toBe('100K')
    expect(formatCompactNumber(272_713)).toBe('273K')
    expect(formatCompactNumber(517_000)).toBe('517K')
    expect(formatCompactNumber(999_499)).toBe('999K')
    expect(formatCompactNumber(999_500)).toBe('1M')
    expect(formatCompactNumber(1_230_000)).toBe('1.2M')
    expect(formatCompactNumber(2_738_476)).toBe('2.7M')
    expect(formatCompactNumber(3_044_017)).toBe('3M')
    expect(formatCompactNumber(751_529_171)).toBe('752M')
    expect(formatCompactNumber(999_499_999)).toBe('999M')
    expect(formatCompactNumber(999_500_000)).toBe('1B')
    expect(formatCompactNumber(1_250_000_000)).toBe('1.3B')
    expect(formatCompactNumber(125_400_000_000)).toBe('125B')
  })

  it('preserves negative signs and supports custom locale unit formatters', () => {
    expect(formatCompactNumber(-42)).toBe('-42')
    expect(formatCompactNumber(-3_000)).toBe('-3K')
    const units = {
      thousand: (v: string) => `${v}千`,
      million: (v: string) => `${v}百万`,
      billion: (v: string) => `${v}十亿`,
    }
    expect(formatCompactNumber(3_000, units)).toBe('3千')
    expect(formatCompactNumber(2_500_000, units)).toBe('2.5百万')
    expect(formatCompactNumber(1_200_000_000, units)).toBe('1.2十亿')
  })
})

describe('formatGroupedNumber', () => {
  it('groups integer digits with default or custom separators', () => {
    expect(formatGroupedNumber(0)).toBe('0')
    expect(formatGroupedNumber(517)).toBe('517')
    expect(formatGroupedNumber(3_000)).toBe('3,000')
    expect(formatGroupedNumber(751_529_171)).toBe('751,529,171')
    expect(formatGroupedNumber(-12_345.6)).toBe('-12,346')
    expect(formatGroupedNumber(1_000_000, ' ')).toBe('1 000 000')
  })
})
