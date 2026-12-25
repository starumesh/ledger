import type { PeriodMode, Quarter } from '../domain/launch'
import { MonthNavigator } from './ui'

const MONTHS = { calendar: ['Jan to Mar', 'Apr to Jun', 'Jul to Sep', 'Oct to Dec'], financial: ['Apr to Jun', 'Jul to Sep', 'Oct to Dec', 'Jan to Mar'] }

/** The month, year or quarter to choose for a kind of period. */
export function PeriodFields({ mode, month, year, quarter, nameMonths = false, onMonth, onYear, onQuarter }: {
  mode: PeriodMode
  month: string
  year: string
  quarter: Quarter
  /** Spells out the months of each quarter, for screens that do not say which kind of quarter it is. */
  nameMonths?: boolean
  onMonth: (month: string) => void
  onYear: (year: string) => void
  onQuarter: (quarter: Quarter) => void
}) {
  if (mode === 'month') return <MonthNavigator monthStart={`${month}-01`} onMonthChange={(next) => onMonth(next.slice(0, 7))} />
  const financial = mode.startsWith('financial')
  return (
    <>
      <input className="control year" inputMode="numeric" value={year} onChange={(event) => onYear(event.target.value)} aria-label={financial ? 'Year the financial year starts' : 'Year'} />
      {mode.endsWith('quarter') && (
        <select className="control" aria-label="Quarter" value={quarter} onChange={(event) => onQuarter(Number(event.target.value) as Quarter)}>
          {([1, 2, 3, 4] as const).map((item) => <option key={item} value={item}>Q{item}{nameMonths ? `, ${MONTHS[financial ? 'financial' : 'calendar'][item - 1]}` : ''}</option>)}
        </select>
      )}
    </>
  )
}
