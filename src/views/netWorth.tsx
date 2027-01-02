import { useState } from 'react'
import { Icon } from '../components/icons'
import { formatPaise } from '../domain/money'
import { axisTicks, type NetWorthPoint } from '../domain/netWorth'
import { formatDate, monthLabel } from '../lib/format'
import { Counting } from '../components/counting'

/** How many months back each choice goes. */
const RANGES = [{ id: '12', label: 'Last 12 months' }, { id: '36', label: 'Last 3 years' }, { id: 'all', label: 'All time' }]

/** Short axis amounts, exact enough to tell close steps apart. */
function axisLabel(value: number): string {
  const size = Math.abs(value)
  const [divisor, unit] = size >= 1e7 ? [1e7, 'Cr'] : size >= 1e5 ? [1e5, 'L'] : size >= 1e3 ? [1e3, 'K'] : [1, '']
  return `${value < 0 ? '−' : ''}${Number((size / divisor).toFixed(2))}${unit}`
}

function names(list: string[]): string {
  if (list.length > 3) return `${list.slice(0, 2).join(', ')} and ${list.length - 2} more`
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]
}

/** What someone counts of the money in joint accounts. The other half is the other person's. */
const halfOf = (whole: bigint): bigint => whole < 0n ? -((1n - whole) / 2n) : (whole + 1n) / 2n

export function NetWorth({ points, joint, shown, calculating, amountsHidden, money, onCalculate }: { points: NetWorthPoint[] | null; /** What the joint accounts hold, in paise. Null without one. */ joint?: { names: string[]; balance: bigint } | null; shown: boolean; calculating: boolean; amountsHidden: boolean; money: (value: string) => string; onCalculate: () => void }) {
  const [range, setRange] = useState('12')
  const paise = (value: bigint) => money(formatPaise(value))
  const now = points?.at(-1)
  const before = points?.at(-2)
  if (!points || !now) return <section className="panel net-worth" aria-label="Net worth"><h2>Net worth</h2><p>Net worth isn’t available right now. Please try again later.</p></section>

  const visible = range === 'all' ? points : points.slice(-Number(range) - 1)
  const change = before ? now.total - before.total : 0n
  return (
    <section className="panel net-worth" aria-label="Net worth">
      <header>
        <h2>Net worth</h2>
        {shown && points.length > 13 && <select className="control" aria-label="Net worth period" value={range} onChange={(event) => setRange(event.target.value)}>{RANGES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select>}
      </header>
      <div className="net-worth-figure" role="status">{shown
        ? <strong><Counting paise={now.total} show={paise} /></strong>
        : <button type="button" className="calculate" disabled={calculating} onClick={onCalculate}><Icon name="calculate" size={22} />{calculating ? 'Calculating…' : 'Calculate'}</button>}</div>
      {!shown ? <p>Not calculated yet with your latest entries and investments. Tap Calculate to see it.</p> : (
        <>
          {before && <p>{change === 0n ? `The same as on ${formatDate(before.day)}.` : `${change > 0n ? 'Up' : 'Down'} ${paise(change < 0n ? -change : change)} since ${formatDate(before.day)}.`}{now.added.length > 0 && ` This includes ${names(now.added)}, counted for the first time.`}</p>}
          <dl className="net-worth-parts">
            <div><dt>Bank and cash</dt><dd><Counting paise={now.cash} show={paise} /></dd></div>
            <div><dt>Investments</dt><dd>+ <Counting paise={now.investments} show={paise} /></dd></div>
            <div><dt>Card dues</dt><dd>− <Counting paise={now.cards} show={paise} /></dd></div>
            <div><dt>Loans</dt><dd>− <Counting paise={now.loans} show={paise} /></dd></div>
          </dl>
          {joint && <p className="net-worth-joint">{names(joint.names)} {joint.names.length === 1 ? 'is' : 'are'} joint, so half counts as yours: {paise(halfOf(joint.balance))} of {paise(joint.balance)}.</p>}
          {visible.length > 1 && <Trend points={visible} paise={paise} amountsHidden={amountsHidden} />}
          <p className="net-worth-note">{points.length === 1 ? 'Your trend line starts here and adds a point at the end of each month.' : `The line starts on ${formatDate(points[0].day)}, the earliest month end there are figures for.`} Money that people owe you is not included.</p>
          {visible.length > 1 && <details>
            <summary>See every month</summary>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Date</th><th className="num">Bank and cash</th><th className="num">Investments</th><th className="num">Card dues</th><th className="num">Loans</th><th className="num">Net worth</th></tr></thead>
                <tbody>{[...visible].reverse().map((point) => <tr key={point.day}><td>{formatDate(point.day)}</td><td className="num">{paise(point.cash)}</td><td className="num">{paise(point.investments)}</td><td className="num">{paise(point.cards)}</td><td className="num">{paise(point.loans)}</td><td className="num"><b>{paise(point.total)}</b></td></tr>)}</tbody>
              </table>
            </div>
          </details>}
        </>
      )}
    </section>
  )
}

function Trend({ points, paise, amountsHidden }: { points: NetWorthPoint[]; paise: (value: bigint) => string; amountsHidden: boolean }) {
  const totals = points.map((point) => Number(point.total) / 100)
  const ticks = axisTicks(totals)
  const [low, high] = [ticks[0], ticks[ticks.length - 1]]
  const up = (value: number) => ((value - low) / (high - low)) * 100
  const across = (index: number) => ((index + 0.5) / points.length) * 100
  // Crowded months are named every few points, counting back from today.
  const crowded = points.length > 7
  const every = !crowded ? 1 : Math.ceil(points.length / 6)
  return (
    <figure className="chart-body">
      <div className="net-worth-axis" aria-hidden="true">{ticks.map((tick) => <span key={tick} style={{ bottom: `${up(tick)}%` }}>{amountsHidden ? '' : axisLabel(tick)}</span>)}</div>
      <div className="chart-scroll">
        <div className="net-worth-plot" style={{ minWidth: points.length * 14 }}>
          <div className="net-worth-grid" aria-hidden="true">{ticks.map((tick) => <i key={tick} className={tick === 0 ? 'is-zero' : ''} style={{ bottom: `${up(tick)}%` }} />)}</div>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points={totals.map((total, index) => `${across(index)},${100 - up(total)}`).join(' ')} /></svg>
          <ol aria-label="Net worth by month">
            {points.map((point, index) => {
              const today = index === points.length - 1
              const label = today ? 'Today' : formatDate(point.day)
              const month = monthLabel(point.day).slice(0, 3)
              const named = (points.length - 1 - index) % every === 0
              return (
                <li key={point.day} className={[today && 'is-today', crowded && index === 0 && 'is-first', crowded && today && 'is-last'].filter(Boolean).join(' ')} tabIndex={0} aria-label={`${label}: net worth ${paise(point.total)}${point.added.length ? `, first counted ${names(point.added)}` : ''}`}>
                  <span className="chart-plot"><i style={{ bottom: `${up(totals[index])}%` }} /></span>
                  <span className="chart-month">{!named ? '\u00a0' : today ? 'Today' : point.day.slice(5, 7) === '01' || every > 2 ? `${month} ’${point.day.slice(2, 4)}` : month}</span>
                  <span className="chart-tip" aria-hidden="true" style={{ left: `${across(index)}%`, transform: `translateX(-${across(index)}%)` }}>
                    <em>{label}</em>
                    <span><b>{paise(point.total)}</b> net worth</span>
                    <span>{paise(point.cash)} bank and cash</span>
                    <span>+ {paise(point.investments)} investments</span>
                    <span>− {paise(point.cards)} card dues</span>
                    <span>− {paise(point.loans)} loans</span>
                    {point.added.length > 0 && <span className="net-worth-added">First counted: {names(point.added)}</span>}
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
