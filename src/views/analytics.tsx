import { useEffect, useState } from 'react'
import { plainError } from '../services/errors'
import { PERIODS, currentPeriod, periodName, periodRange, type PeriodMode, type Quarter } from '../domain/launch'
import { formatPaise, parsePaise } from '../domain/money'
import { Banner, MonthNavigator } from '../components/ui'
import { purchaseDateOf } from '../domain/cardPurchase'
import { compactAmount, currentMonthStart, formatDate, greeting, monthLabel, todayIso } from '../lib/format'
import { widgetShown } from '../domain/widgets'
import type { Report, Widgets } from '../services/repository'
import * as api from '../services/repository'

type Mode = PeriodMode | 'custom'
type Breakdown = { cards: { name: string; amount: string }[]; accounts: { name: string; amount: string }[]; people: { name: string; amount: string }[] }

export function Analytics({ name, period, money, amountsHidden }: { name: string; period: PeriodMode; money: (value: string) => string; amountsHidden: boolean }) {
  const today = todayIso()
  const [opening] = useState(() => {
    const current = currentPeriod(period, today)
    return { ...current, ...periodRange(period, current.year, current.quarter, today.slice(0, 7)) }
  })
  const [mode, setMode] = useState<Mode>(period)
  const [year, setYear] = useState(String(opening.year))
  const [quarter, setQuarter] = useState<Quarter>(opening.quarter)
  const [month, setMonth] = useState(today.slice(0, 7))
  const [start, setStart] = useState(opening.start)
  const [end, setEnd] = useState(opening.end)
  const [report, setReport] = useState<Report | null>(null)
  const [series, setSeries] = useState<Report[]>([])
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null)
  const [widgets, setWidgets] = useState<Widgets | null>(null)
  const [error, setError] = useState('')

  useEffect(() => { api.getWidgets().then(setWidgets).catch(() => setWidgets({})) }, [])

  useEffect(() => {
    if (mode === 'custom' || !/^\d{4}$/.test(year)) return
    const range = periodRange(mode, Number(year), quarter, month)
    setStart(range.start)
    setEnd(range.end)
  }, [mode, month, year, quarter])

  useEffect(() => {
    let active = true
    setError('')
    Promise.all([api.periodReport(start, end), api.periodSeries(start, end), api.listExpenses(), api.listAccounts(), api.listCards(), api.listExpensePayments()])
      .then(([nextReport, nextSeries, expenses, accounts, cards, payments]) => {
        if (!active) return
        setReport(nextReport)
        setSeries(nextSeries)
        const inRange = (date: string) => date >= start && date <= end
        const cardTotals = new Map<string, bigint>()
        for (const expense of expenses) {
          if (expense.paymentMethod !== 'credit_card' || !expense.cardId || !inRange(purchaseDateOf(expense))) continue
          cardTotals.set(expense.cardId, (cardTotals.get(expense.cardId) ?? 0n) + parsePaise(expense.amount))
        }
        const accountTotals = new Map<string, bigint>()
        for (const payment of payments) {
          if (!inRange(payment.paymentDate)) continue
          accountTotals.set(payment.accountId, (accountTotals.get(payment.accountId) ?? 0n) + parsePaise(payment.amount))
        }
        const personTotals = new Map<string, bigint>()
        for (const expense of expenses) {
          const person = expense.personName?.trim()
          if (!person || !inRange(purchaseDateOf(expense))) continue
          personTotals.set(person, (personTotals.get(person) ?? 0n) + parsePaise(expense.amount))
        }
        const ranked = (totals: Map<string, bigint>, names: Map<string, string>) => [...totals.entries()]
          .map(([id, value]) => ({ name: names.get(id) ?? id, amount: formatPaise(value) }))
          .sort((a, b) => parsePaise(b.amount) > parsePaise(a.amount) ? 1 : parsePaise(b.amount) < parsePaise(a.amount) ? -1 : a.name.localeCompare(b.name))
        setBreakdown({
          cards: ranked(cardTotals, new Map(cards.map((card) => [card.id, card.name]))),
          accounts: ranked(accountTotals, new Map(accounts.map((account) => [account.id, account.name]))),
          people: [...personTotals.entries()].map(([name, value]) => ({ name, amount: formatPaise(value) })).sort((a, b) => parsePaise(b.amount) > parsePaise(a.amount) ? 1 : parsePaise(b.amount) < parsePaise(a.amount) ? -1 : a.name.localeCompare(b.name)),
        })
      })
      .catch((err) => active && setError(plainError(err)))
    return () => { active = false }
  }, [start, end])

  const dates = `${formatDate(start, '')} to ${formatDate(end, '')}`
  const summary = mode === 'custom' || (mode !== 'month' && !/^\d{4}$/.test(year))
    ? `Your insights from ${dates}.`
    : mode === 'month' ? `Your insights for ${monthLabel(start)}.` : `Your insights for ${periodName(mode, Number(year), quarter)}, ${dates}.`

  return (
    <section className="insights">
      <header className="page-head">
        <div>
          <h1>{greeting()}, {name}</h1>
          <p>{summary}</p>
        </div>
        <div className="page-head-actions">
          <select className="control" aria-label="Period" value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
            {PERIODS.map((item) => <option key={item.mode} value={item.mode}>{item.label}</option>)}
            <option value="custom">Custom range</option>
          </select>
          {mode === 'month' && <MonthNavigator monthStart={`${month}-01`} onMonthChange={(next) => setMonth(next.slice(0, 7))} />}
          {mode !== 'custom' && mode !== 'month' && <input className="control year" inputMode="numeric" value={year} onChange={(event) => setYear(event.target.value)} aria-label={mode.startsWith('financial') ? 'Year the financial year starts' : 'Year'} />}
          {(mode === 'financial-quarter' || mode === 'calendar-quarter') && (
            <select className="control" aria-label="Quarter" value={quarter} onChange={(event) => setQuarter(Number(event.target.value) as Quarter)}>
              <option value={1}>Q1</option><option value={2}>Q2</option><option value={3}>Q3</option><option value={4}>Q4</option>
            </select>
          )}
          {mode === 'custom' && (
            <>
              <input className="control" type="date" aria-label="From" value={start} onChange={(event) => setStart(event.target.value)} />
              <input className="control" type="date" aria-label="To" value={end} onChange={(event) => setEnd(event.target.value)} />
            </>
          )}
        </div>
      </header>
      {error && <Banner tone="error">{error}</Banner>}
      {!report ? (!error && <div className="skeleton" role="status"><span className="sr-only">Loading insights…</span><i /><i /></div>) : (
        <>
          <dl className="stat-row">
            <div><dt>Opening</dt><dd>{money(report.openingBalance)}</dd></div>
            <div><dt>Income received</dt><dd>{money(report.incomeReceived)}</dd></div>
            <div><dt>Cash expenses paid</dt><dd>{money(report.expensesPaid)}</dd></div>
            <div><dt>Actual closing cash</dt><dd>{money(report.actualAvailableCash)}</dd></div>
          </dl>
          <dl className="stat-row is-minor" aria-label="Cards and loans">
            <div><dt>Card purchases</dt><dd>{money(report.cardPurchases)}</dd></div>
            <div><dt>EMI principal paid</dt><dd>{money(report.emiPrincipal)}</dd></div>
            <div><dt>EMI interest paid</dt><dd>{money(report.emiInterest)}</dd></div>
            <div><dt>Loan principal still owed</dt><dd>{money(report.loanOutstandingPrincipal)}</dd></div>
          </dl>
          {series.length > 1 && widgets && widgetShown(widgets, 'chart') && <MonthChart series={series} money={money} amountsHidden={amountsHidden} />}
          {breakdown && <div className="insights-breakdowns">
            <BreakdownPanel title="Card purchases" empty="No card purchases in this range." rows={breakdown.cards} money={money} />
            <BreakdownPanel title="Account spending" empty="No expense payments in this range." rows={breakdown.accounts} money={money} />
            <BreakdownPanel title="Expenses by person / vendor" empty="No expenses linked to a person or vendor in this range." rows={breakdown.people} money={money} />
          </div>}
          <div className="panel">
            <h2>Months in this range</h2>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Month</th><th className="num">Income</th><th className="num">Expenses paid</th><th className="num">EMIs due</th><th className="num">Projected close</th></tr></thead>
                <tbody>
                  {series.map((item) => (
                    <tr key={item.start}>
                      <td>{monthLabel(item.start || currentMonthStart())}</td>
                      <td className="num">{money(item.incomeReceived)}</td>
                      <td className="num">{money(item.expensesPaid)}</td>
                      <td className="num">{money(item.emisDue)}</td>
                      <td className="num">{money(item.projection.closing)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </section>
  )
}

/** Rounds the top of the axis up to a clean number that splits into four even steps. */
function axisTop(largest: number): number {
  const unit = 10 ** Math.floor(Math.log10(largest))
  return ([1, 1.6, 2, 3, 4, 6, 8, 10].find((step) => step * unit >= largest) ?? 10) * unit
}

function MonthChart({ series, money, amountsHidden }: { series: Report[]; money: (value: string) => string; amountsHidden: boolean }) {
  const largest = Math.max(...series.flatMap((item) => [Number(item.incomeReceived), Number(item.expensesPaid)]))
  if (!(largest > 0)) return null
  const top = axisTop(largest)
  return (
    <figure className="panel month-chart">
      <figcaption>
        <h2>Income and expenses by month</h2>
        <span className="legend"><i className="is-income" />Income received</span>
        <span className="legend"><i className="is-expense" />Expenses paid</span>
      </figcaption>
      <div className="chart-body">
        <div className="chart-axis" aria-hidden="true">{[4, 3, 2, 1, 0].map((step) => <span key={step}>{amountsHidden ? '' : compactAmount((top * step) / 4)}</span>)}</div>
        <div className="chart-scroll">
          <ol style={{ minWidth: series.length * 34 }}>
            {series.map((item) => {
              const label = monthLabel(item.start || currentMonthStart())
              return (
                <li key={item.start} tabIndex={0} aria-label={`${label}: income received ${money(item.incomeReceived)}, expenses paid ${money(item.expensesPaid)}`}>
                  <span className="chart-plot">
                    <i className="is-income" style={{ height: `${(Number(item.incomeReceived) / top) * 100}%` }} />
                    <i className="is-expense" style={{ height: `${(Number(item.expensesPaid) / top) * 100}%` }} />
                  </span>
                  <span className="chart-month">{label.slice(0, 3)}</span>
                  <span className="chart-tip" aria-hidden="true">
                    <em>{label}</em>
                    <span><i className="is-income" /><b>{money(item.incomeReceived)}</b> income</span>
                    <span><i className="is-expense" /><b>{money(item.expensesPaid)}</b> expenses</span>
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

function BreakdownPanel({ title, empty, rows, money }: { title: string; empty: string; rows: { name: string; amount: string }[]; money: (value: string) => string }) {
  const largest = Math.max(1, ...rows.map((row) => Number(row.amount)))
  return (
    <div className="panel insights-breakdown">
      <h2>{title}</h2>
      {rows.length === 0 ? <p>{empty}</p> : (
        <ul>
          {rows.map((row) => (
            <li key={row.name}>
              <span>{row.name}</span><b>{money(row.amount)}</b>
              <i aria-hidden="true"><i style={{ width: `${(Number(row.amount) / largest) * 100}%` }} /></i>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
