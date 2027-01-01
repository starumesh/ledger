import { compactAmount, currentMonthStart, monthLabel } from '../lib/format'

/** One colour of bar. `label` is for the legend, and `tip` follows the amount of one month. */
export type ChartBar = { colour: 'income' | 'expense' | 'invested'; label: string; tip: string }

/** Rounds the top of the axis up to a clean number that splits into four even steps. */
function axisTop(largest: number): number {
  const unit = 10 ** Math.floor(Math.log10(largest))
  return ([1, 1.6, 2, 3, 4, 6, 8, 10].find((step) => step * unit >= largest) ?? 10) * unit
}

/** Bars side by side for each month. `amounts` has one for each bar, in the same order. Nothing shows while all are zero. */
export function MonthChart({ title, bars, months, money, amountsHidden }: { title: string; bars: ChartBar[]; months: { start: string; amounts: string[] }[]; money: (value: string) => string; amountsHidden: boolean }) {
  const largest = Math.max(...months.flatMap((month) => month.amounts.map(Number)))
  if (!(largest > 0)) return null
  const top = axisTop(largest)
  return (
    <figure className={`panel month-chart${bars.length > 2 ? ' has-invested' : ''}`}>
      <figcaption>
        <h2>{title}</h2>
        {bars.map((bar) => <span key={bar.colour} className="legend"><i className={`is-${bar.colour}`} />{bar.label}</span>)}
      </figcaption>
      <div className="chart-body">
        <div className="chart-axis" aria-hidden="true">{[4, 3, 2, 1, 0].map((step) => <span key={step}>{amountsHidden ? '' : compactAmount((top * step) / 4)}</span>)}</div>
        <div className="chart-scroll">
          <ol style={{ minWidth: months.length * (bars.length > 2 ? 40 : 34) }}>
            {months.map((month) => {
              const label = monthLabel(month.start || currentMonthStart())
              return (
                <li key={month.start} tabIndex={0} aria-label={`${label}: ${bars.map((bar, i) => `${bar.label.toLowerCase()} ${money(month.amounts[i])}`).join(', ')}`}>
                  <span className="chart-plot">{bars.map((bar, i) => <i key={bar.colour} className={`is-${bar.colour}`} style={{ height: `${(Math.max(0, Number(month.amounts[i])) / top) * 100}%` }} />)}</span>
                  <span className="chart-month">{label.slice(0, 3)}</span>
                  <span className="chart-tip" aria-hidden="true">
                    <em>{label}</em>
                    {bars.map((bar, i) => <span key={bar.colour}><i className={`is-${bar.colour}`} /><b>{money(month.amounts[i])}</b> {bar.tip}</span>)}
                  </span>
                </li>
              )
            })}
          </ol>
        </div>
      </div>
    </figure>
  )
}
