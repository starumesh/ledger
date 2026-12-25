import { calendarQuarterRange, calendarYearRange, financialQuarterRange, indianFinancialYearRange, indianFinancialYearStart } from './money'

export type Quarter = 1 | 2 | 3 | 4
export type PeriodMode = 'month' | 'financial' | 'calendar' | 'financial-quarter' | 'calendar-quarter'

/** The periods Insights can open on. A custom range has no dates of its own, so it is not one of them. */
export const PERIODS: { mode: PeriodMode; label: string }[] = [
  { mode: 'month', label: 'Month' },
  { mode: 'financial', label: 'Indian financial year' },
  { mode: 'calendar', label: 'Calendar year' },
  { mode: 'financial-quarter', label: 'Financial quarter' },
  { mode: 'calendar-quarter', label: 'Calendar quarter' },
]

/** The screen the app opens on: the current month's ledger, or Insights on one period. */
export type LaunchScreen = 'ledger' | `insights:${PeriodMode}`

export function readLaunchScreen(value: unknown): LaunchScreen {
  const period = PERIODS.find((item) => value === `insights:${item.mode}`)
  return period ? `insights:${period.mode}` : 'ledger'
}

export function launchPeriod(screen: LaunchScreen): PeriodMode | null {
  return PERIODS.find((item) => screen === `insights:${item.mode}`)?.mode ?? null
}

/** The year and quarter that hold today. A financial year is named by the calendar year it starts in. */
export function currentPeriod(mode: PeriodMode, today: string): { year: number; quarter: Quarter } {
  const calendarQuarter = Math.ceil(Number(today.slice(5, 7)) / 3)
  if (!mode.startsWith('financial')) return { year: Number(today.slice(0, 4)), quarter: calendarQuarter as Quarter }
  return { year: indianFinancialYearStart(today), quarter: (calendarQuarter === 1 ? 4 : calendarQuarter - 1) as Quarter }
}

export function periodRange(mode: PeriodMode, year: number, quarter: Quarter, month: string): { start: string; end: string } {
  if (mode === 'calendar') return calendarYearRange(year)
  if (mode === 'financial') return indianFinancialYearRange(year)
  if (mode === 'calendar-quarter') return calendarQuarterRange(year, quarter)
  if (mode === 'financial-quarter') return financialQuarterRange(year, quarter)
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()
  return { start: `${month}-01`, end: `${month}-${String(lastDay).padStart(2, '0')}` }
}

/** How a period reads in a sentence. A month is named by the caller. */
export function periodName(mode: Exclude<PeriodMode, 'month'>, year: number, quarter: Quarter): string {
  const financialYear = `financial year ${year}–${String((year + 1) % 100).padStart(2, '0')}`
  if (mode === 'financial') return `the ${financialYear}`
  if (mode === 'financial-quarter') return `Q${quarter} of the ${financialYear}`
  return mode === 'calendar' ? String(year) : `Q${quarter} of ${year}`
}
