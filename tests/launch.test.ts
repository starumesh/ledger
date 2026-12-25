import { describe, expect, it } from 'vitest'
import { currentPeriod, launchPeriod, periodName, periodRange, readLaunchScreen } from '../src/domain/launch'

describe('launch screen', () => {
  it('falls back to the ledger for anything it does not know', () => {
    for (const value of [undefined, null, true, 'insights', 'insights:custom', 'ledger']) expect(readLaunchScreen(value)).toBe('ledger')
    expect(readLaunchScreen('insights:calendar-quarter')).toBe('insights:calendar-quarter')
    expect(launchPeriod('ledger')).toBeNull()
    expect(launchPeriod('insights:month')).toBe('month')
  })

  it('opens each period on the one that holds today', () => {
    expect(currentPeriod('financial', '2027-02-10')).toEqual({ year: 2026, quarter: 4 })
    expect(currentPeriod('financial-quarter', '2026-12-26')).toEqual({ year: 2026, quarter: 3 })
    expect(currentPeriod('financial-quarter', '2026-04-01')).toEqual({ year: 2026, quarter: 1 })
    expect(currentPeriod('calendar', '2027-02-10')).toEqual({ year: 2027, quarter: 1 })
    for (const today of ['2026-12-26', '2027-01-01', '2027-03-31', '2027-04-01', '2027-07-15']) {
      for (const mode of ['month', 'financial', 'calendar', 'financial-quarter', 'calendar-quarter'] as const) {
        const { year, quarter } = currentPeriod(mode, today)
        const range = periodRange(mode, year, quarter, today.slice(0, 7))
        expect(range.start <= today && today <= range.end, `${mode} on ${today}`).toBe(true)
      }
    }
    expect(periodRange('month', 2028, 1, '2028-02')).toEqual({ start: '2028-02-01', end: '2028-02-29' })
  })

  it('names periods in words', () => {
    expect(periodName('financial', 2026, 1)).toBe('the financial year 2026–27')
    expect(periodName('financial-quarter', 2099, 3)).toBe('Q3 of the financial year 2099–00')
    expect(periodName('calendar-quarter', 2026, 4)).toBe('Q4 of 2026')
  })
})
