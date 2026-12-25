import { useEffect, useState } from 'react'
import { calendarQuarterRange, calendarYearRange, financialQuarterRange, formatPaise, indianFinancialYearRange, indianFinancialYearStart, parsePaise } from '../domain/money'
import { Banner, MonthNavigator } from '../components/ui'
import { purchaseDateOf } from '../domain/cardPurchase'
import { currentMonthStart, formatMoney, monthLabel, todayIso } from '../lib/format'
import type { Profile, Report } from '../services/repository'
import * as api from '../services/repository'

type Mode = 'month' | 'calendar' | 'financial' | 'calendar-quarter' | 'financial-quarter' | 'custom'
type Breakdown = { cards: { name: string; amount: string }[]; accounts: { name: string; amount: string }[]; people: { name: string; amount: string }[] }

export function Analytics({ profile }: { profile: Profile }) {
  const today = todayIso()
  const defaultYear = indianFinancialYearStart(today)
  const [mode, setMode] = useState<Mode>('financial')
  const [year, setYear] = useState(String(defaultYear))
  const [quarter, setQuarter] = useState<1 | 2 | 3 | 4>(1)
  const [month, setMonth] = useState(today.slice(0, 7))
  const [start, setStart] = useState(`${defaultYear}-04-01`)
  const [end, setEnd] = useState(`${defaultYear + 1}-03-31`)
  const [report, setReport] = useState<Report | null>(null)
  const [series, setSeries] = useState<Report[]>([])
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const numericYear = Number(year)
    if (mode === 'month') {
      const range = monthRange(month)
      setStart(range.start)
      setEnd(range.end)
    } else if (mode === 'calendar') {
      const range = calendarYearRange(numericYear)
      setStart(range.start)
      setEnd(range.end)
    } else if (mode === 'financial') {
      const range = indianFinancialYearRange(numericYear)
      setStart(range.start)
      setEnd(range.end)
    } else if (mode === 'calendar-quarter') {
      const range = calendarQuarterRange(numericYear, quarter)
      setStart(range.start)
      setEnd(range.end)
    } else if (mode === 'financial-quarter') {
      const range = financialQuarterRange(numericYear, quarter)
      setStart(range.start)
      setEnd(range.end)
    }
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
      .catch((err: Error) => active && setError(err.message))
    return () => { active = false }
  }, [start, end])

  const money = (value: string) => formatMoney(value, profile.preferredCurrency)
  return (
    <section>
      <div className="row">
        <select value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
          <option value="month">Month</option>
          <option value="financial">Indian financial year</option>
          <option value="calendar">Calendar year</option>
          <option value="financial-quarter">Financial quarter</option>
          <option value="calendar-quarter">Calendar quarter</option>
          <option value="custom">Custom range</option>
        </select>
        {mode === 'month' && <MonthNavigator monthStart={`${month}-01`} onMonthChange={(next) => setMonth(next.slice(0, 7))} />}
        {mode !== 'custom' && mode !== 'month' && <input value={year} onChange={(event) => setYear(event.target.value)} aria-label="Year" />}
        {(mode === 'financial-quarter' || mode === 'calendar-quarter') && (
          <select value={quarter} onChange={(event) => setQuarter(Number(event.target.value) as 1 | 2 | 3 | 4)}>
            <option value={1}>Q1</option><option value={2}>Q2</option><option value={3}>Q3</option><option value={4}>Q4</option>
          </select>
        )}
        {mode === 'custom' && (
          <>
            <input type="date" value={start} onChange={(event) => setStart(event.target.value)} />
            <input type="date" value={end} onChange={(event) => setEnd(event.target.value)} />
          </>
        )}
      </div>
      <p>{start} to {end}. {mode === 'month' ? 'Showing the selected month.' : 'January sits in the financial year that began the previous April.'} Figures come from the same database report as the monthly dashboard.</p>
      {error && <Banner tone="error">{error}</Banner>}
      {!report ? <p>Loading analytics…</p> : (
        <>
          <div className="grid">
            <article className="card"><span>Opening</span><p className="money">{money(report.openingBalance)}</p></article>
            <article className="card"><span>Income received</span><p className="money">{money(report.incomeReceived)}</p></article>
            <article className="card"><span>Cash expenses paid</span><p className="money">{money(report.expensesPaid)}</p></article>
            <article className="card"><span>EMI principal paid</span><p className="money">{money(report.emiPrincipal)}</p></article>
            <article className="card"><span>EMI interest paid</span><p className="money">{money(report.emiInterest)}</p></article>
            <article className="card"><span>Card purchases</span><p className="money">{money(report.cardPurchases)}</p></article>
            <article className="card"><span>Actual closing cash</span><p className="money">{money(report.actualAvailableCash)}</p></article>
            <article className="card"><span>Loan principal still owed</span><p className="money">{money(report.loanOutstandingPrincipal)}</p></article>
          </div>
          {breakdown && <div className="insights-breakdowns">
            <BreakdownPanel title="Card purchases" valueLabel="Spent" empty="No card purchases in this range." rows={breakdown.cards} money={money} />
            <BreakdownPanel title="Account spending" valueLabel="Paid" empty="No expense payments in this range." rows={breakdown.accounts} money={money} />
            <BreakdownPanel title="Expense total by person" valueLabel="Amount" empty="No linked-person expenses in this range." rows={breakdown.people} money={money} />
          </div>}
          <div className="panel">
            <h2>Months in this range</h2>
            <table>
              <thead><tr><th>Month</th><th>Income</th><th>Expenses paid</th><th>EMIs due</th><th>Projected close</th></tr></thead>
              <tbody>
                {series.map((item) => (
                  <tr key={item.start}>
                    <td>{monthLabel(item.start || currentMonthStart())}</td>
                    <td>{money(item.incomeReceived)}</td>
                    <td>{money(item.expensesPaid)}</td>
                    <td>{money(item.emisDue)}</td>
                    <td>{money(item.projection.closing)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}

function BreakdownPanel({ title, valueLabel, empty, rows, money }: { title: string; valueLabel: string; empty: string; rows: { name: string; amount: string }[]; money: (value: string) => string }) {
  return <div className="panel insights-breakdown">
    <h2>{title}</h2>
    {rows.length === 0 ? <p>{empty}</p> : <table>
      <thead><tr><th>Name</th><th className="num">{valueLabel}</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.name}><td>{row.name}</td><td className="num">{money(row.amount)}</td></tr>)}</tbody>
    </table>}
  </div>
}

function monthRange(month: string): { start: string; end: string } {
  const [yearText, monthText] = month.split('-')
  const year = Number(yearText)
  const monthNumber = Number(monthText)
  if (!year || monthNumber < 1 || monthNumber > 12) return { start: `${todayIso().slice(0, 7)}-01`, end: todayIso() }
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  return {
    start: `${yearText}-${monthText}-01`,
    end: `${yearText}-${monthText}-${String(lastDay).padStart(2, '0')}`,
  }
}
