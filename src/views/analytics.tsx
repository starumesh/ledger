import { useEffect, useState } from 'react'
import { plainError } from '../services/errors'
import { PERIODS, currentPeriod, periodName, periodRange, type PeriodMode, type Quarter } from '../domain/launch'
import { splitInvested, type InvestedPayment } from '../domain/investments'
import { PeriodFields } from '../components/periodFields'
import { Banner } from '../components/ui'
import { currentMonthStart, formatDate, monthLabel, todayIso } from '../lib/format'
import { widgetShown } from '../domain/widgets'
import type { Report, Widgets } from '../services/repository'
import * as api from '../services/repository'
import { loadInsights, type InsightsData } from '../services/screens'
import { Counting } from '../components/counting'
import { MonthChart, type ChartBar } from '../components/monthChart'
import type { ItemKind } from '../domain/itemInsights'
import { CategoryInsights } from './categoryInsights'
import { ITEM_KINDS, ItemInsights } from './itemInsights'
import { formatPaise, parsePaise } from '../domain/money'

type Mode = PeriodMode | 'custom'
type Month = Report & { invested: string; spent: string }

const INCOME: ChartBar = { colour: 'income', label: 'Income received', tip: 'income' }
const EXPENSES: ChartBar = { colour: 'expense', label: 'Expenses paid', tip: 'expenses' }
const INVESTED: ChartBar = { colour: 'invested', label: 'Invested', tip: 'invested' }

export function Analytics({ name, period, category, onCategory, onLimits, money, amountsHidden }: { name: string; /** The category to open, when one was tapped under the bell. */ category: string | null; onCategory: () => void; onLimits: () => void; period: PeriodMode; money: (value: string) => string; amountsHidden: boolean }) {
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
  const [invested, setInvested] = useState<InvestedPayment[]>([])
  const [breakdown, setBreakdown] = useState<InsightsData['breakdown'] | null>(null)
  const [widgets, setWidgets] = useState<Widgets | null>(null)
  const [error, setError] = useState('')
  /** The page that shows: everything together, or by category, account, card, person or loan. */
  const [page, setPage] = useState<ItemKind | 'overall' | 'categories'>('overall')
  const [opened, setOpened] = useState({ id: '', times: 0 })
  const [picked, setPicked] = useState<Record<ItemKind, string[]>>({ accounts: [], cards: [], people: [], loans: [] })

  // The bell warns about this month, so that is the period that opens.
  useEffect(() => {
    if (!category) return
    setPage('categories')
    setMode('month')
    setMonth(todayIso().slice(0, 7))
    setOpened((before) => ({ id: category, times: before.times + 1 }))
    onCategory()
  }, [category])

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
    Promise.all([api.periodReport(start, end), api.periodSeries(start, end), loadInsights(start, end)])
      .then(([nextReport, nextSeries, insights]) => {
        if (!active) return
        setReport(nextReport)
        setSeries(nextSeries)
        setInvested(insights.invested)
        setBreakdown(insights.breakdown)
      })
      .catch((err) => active && setError(plainError(err)))
    return () => { active = false }
  }, [start, end])

  const months: Month[] = series.map((item) => ({ ...item, ...splitInvested(item, invested) }))
  const hasInvested = months.some((item) => Number(item.invested) > 0)
  const chart = widgets !== null && widgetShown(widgets, 'chart')
  const totals = report && splitInvested(report, invested)
  const dates = `${formatDate(start, '')} to ${formatDate(end, '')}`
  const summary = mode === 'custom' || (mode !== 'month' && !/^\d{4}$/.test(year))
    ? `Your insights from ${dates}.`
    : mode === 'month' ? `Your insights for ${monthLabel(start)}.` : `Your insights for ${periodName(mode, Number(year), quarter)}, ${dates}.`

  const amount = (value: string) => <Counting paise={parsePaise(value)} show={(paise) => money(formatPaise(paise))} />
  return (
    <section className="insights">
      <header className="page-head">
        <div>
          <h1>Your money at a glance, {name}</h1>
          <p>{summary}</p>
        </div>
        <div className="page-head-actions">
          <select className="control" aria-label="Period" value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
            {PERIODS.map((item) => <option key={item.mode} value={item.mode}>{item.label}</option>)}
            <option value="custom">Custom range</option>
          </select>
          {mode !== 'custom' && <PeriodFields mode={mode} month={month} year={year} quarter={quarter} onMonth={setMonth} onYear={setYear} onQuarter={setQuarter} />}
          {mode === 'custom' && (
            <>
              <input className="control" type="date" aria-label="From" value={start} onChange={(event) => setStart(event.target.value)} />
              <input className="control" type="date" aria-label="To" value={end} onChange={(event) => setEnd(event.target.value)} />
            </>
          )}
        </div>
      </header>
      <div className="insight-pages" role="group" aria-label="Insights by">
        {[{ kind: 'overall' as const, label: 'Overall' }, { kind: 'categories' as const, label: 'Categories' }, ...ITEM_KINDS].map((item) => <button key={item.kind} type="button" aria-pressed={page === item.kind} onClick={() => setPage(item.kind)}>{item.label}</button>)}
      </div>
      {page === 'categories' ? <CategoryInsights key={opened.times} start={start} end={end} first={opened.id} chart={chart} money={money} amountsHidden={amountsHidden} onLimits={onLimits} /> : page !== 'overall' ? <ItemInsights kind={page} start={start} end={end} picked={picked[page]} onPicked={(next) => setPicked({ ...picked, [page]: next })} chart={chart} money={money} amountsHidden={amountsHidden} /> : <>
      {error && <Banner tone="error">{error}</Banner>}
      {!report || !totals ? (!error && <div className="skeleton" role="status"><span className="sr-only">Loading insights…</span><i /><i /></div>) : (
        <>
          <dl className="stat-row is-five">
            <div><dt>Opening</dt><dd>{amount(report.openingBalance)}</dd></div>
            <div><dt>Income received</dt><dd>{amount(report.incomeReceived)}</dd></div>
            <div><dt>Cash expenses paid</dt><dd>{amount(totals.spent)}</dd></div>
            <div><dt>Invested</dt><dd>{amount(totals.invested)}</dd></div>
            <div><dt>Actual closing cash</dt><dd>{amount(report.actualAvailableCash)}</dd></div>
          </dl>
          <dl className="stat-row is-minor" aria-label="Cards and loans">
            <div><dt>Card purchases</dt><dd>{amount(report.cardPurchases)}</dd></div>
            <div><dt>EMI principal paid</dt><dd>{amount(report.emiPrincipal)}</dd></div>
            <div><dt>EMI interest paid</dt><dd>{amount(report.emiInterest)}</dd></div>
            <div><dt>Loan principal still owed</dt><dd>{amount(report.loanOutstandingPrincipal)}</dd></div>
          </dl>
          {series.length > 1 && chart && <MonthChart
            title={hasInvested ? 'Income, expenses and investments by month' : 'Income and expenses by month'}
            bars={hasInvested ? [INCOME, EXPENSES, INVESTED] : [INCOME, EXPENSES]}
            months={months.map((item) => ({ start: item.start, amounts: [item.incomeReceived, item.spent, item.invested].slice(0, hasInvested ? 3 : 2) }))}
            money={money} amountsHidden={amountsHidden} />}
          {breakdown && <div className="insights-breakdowns">
            <BreakdownPanel title="Invested by type" empty="No money invested from your accounts in this range." rows={breakdown.invested} money={money} />
            <BreakdownPanel title="Card purchases" empty="No card purchases in this range." rows={breakdown.cards} money={money} />
            <BreakdownPanel title="Account spending" empty="No expense payments in this range." rows={breakdown.accounts} money={money} />
            <BreakdownPanel title="Expenses by person / vendor" empty="No expenses linked to a person or vendor in this range." rows={breakdown.people} money={money} />
          </div>}
          <div className="panel">
            <h2>Months in this range</h2>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Month</th><th className="num">Income</th><th className="num">Expenses paid</th><th className="num">Invested</th><th className="num">EMIs due</th><th className="num">Projected close</th></tr></thead>
                <tbody>
                  {months.map((item) => (
                    <tr key={item.start}>
                      <td>{monthLabel(item.start || currentMonthStart())}</td>
                      <td className="num">{money(item.incomeReceived)}</td>
                      <td className="num">{money(item.spent)}</td>
                      <td className="num">{money(item.invested)}</td>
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
      </>}
    </section>
  )
}

export function BreakdownPanel({ title, empty, rows, money }: { title: string; empty: string; rows: { name: string; amount: string }[]; money: (value: string) => string }) {
  const largest = Math.max(1, ...rows.map((row) => Number(row.amount)))
  return (
    <div className="panel insights-breakdown">
      <h2>{title}</h2>
      {rows.length === 0 ? <p>{empty}</p> : (
        <ul>
          {rows.map((row, i) => (
            // Two cards can have the same name.
            <li key={`${row.name} ${i}`}>
              <span>{row.name}</span><b>{money(row.amount)}</b>
              <i aria-hidden="true"><i style={{ width: `${(Number(row.amount) / largest) * 100}%` }} /></i>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
