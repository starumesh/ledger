import { useEffect, useState } from 'react'
import { plainError } from '../services/errors'
import { Banner, Empty } from '../components/ui'
import { formatMoney, monthLabel, shiftMonth } from '../lib/format'
import type { Profile, Report, Widgets } from '../services/repository'
import * as api from '../services/repository'

const widgetMap: { key: string; label: string; field: keyof Report }[] = [
  { key: 'expectedIncome', label: 'Expected income', field: 'expectedIncome' },
  { key: 'expenses', label: 'Expenses paid', field: 'expensesPaid' },
  { key: 'upcomingDues', label: 'Upcoming expenses', field: 'expensesUpcoming' },
  { key: 'outstandingDebt', label: 'Loan principal', field: 'loanOutstandingPrincipal' },
  { key: 'receivables', label: 'Receivables', field: 'receivablesOutstanding' },
  { key: 'projected', label: 'Projected closing', field: 'actualNet' },
  { key: 'available', label: 'Available cash', field: 'actualAvailableCash' },
]

export function Dashboard({ month, profile }: { month: string; profile: Profile }) {
  const [report, setReport] = useState<Report | null>(null)
  const [series, setSeries] = useState<Report[] | null>(null)
  const [widgets, setWidgets] = useState<Widgets | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    setReport(null)
    setError('')
    const start = shiftMonth(month, -5)
    Promise.all([api.monthReport(month), api.periodSeries(start, month), api.getWidgets()])
      .then(([nextReport, nextSeries, nextWidgets]) => {
        if (!active) return
        setReport(nextReport)
        setSeries(nextSeries)
        setWidgets(nextWidgets)
      })
      .catch((err) => active && setError(plainError(err)))
    return () => { active = false }
  }, [month])

  if (error) return <Banner tone="error">{error}</Banner>
  if (!report || !widgets || !series) return <p>Loading the month…</p>

  const money = (value: string) => formatMoney(value, profile.preferredCurrency)
  const show = (key: string) => widgets[key] !== false
  const max = Math.max(...series.flatMap((item) => [Number(item.incomeReceived), Number(item.expensesPaid)]), 1)

  return (
    <div>
      <div className="grid">
        {widgetMap.filter((item) => show(item.key)).map((item) => (
          <article className="card" key={item.key}>
            <span>{item.label}</span>
            <p className="money">{item.key === 'projected' ? money(report.projection.closing) : money(String(report[item.field]))}</p>
          </article>
        ))}
        {show('upcomingDues') && (
          <article className="card">
            <span>Overdue expenses</span>
            <p className="money">{money(report.expensesOverdue)}</p>
          </article>
        )}
      </div>
      {show('projected') && (
        <section className="panel">
          <h2>Projected closing for {monthLabel(month)}</h2>
          <p>Opening cash, plus income expected this period, minus cash obligations. Loan principal is not subtracted again. Card purchases are not treated as cash.</p>
          <div className="equation">
            <span>Opening <b>{money(report.projection.opening)}</b></span>
            <span>+ Income <b>{money(report.projection.income)}</b></span>
            <span>− Bills due <b>{money(report.projection.cashExpenses)}</b></span>
            <span>− Late bills <b>{money(report.projection.lateExpenses)}</b></span>
            <span>− EMIs due <b>{money(report.projection.emis)}</b></span>
            <span>− Other loan cash <b>{money(report.projection.lateEmis)}</b></span>
            <span>− Card bills <b>{money(report.projection.cardDues)}</b></span>
            <span>− Late card payments <b>{money(report.projection.lateCard)}</b></span>
            <span>− Lent <b>{money(report.projection.lending)}</b></span>
            <span>+ Expected back <b>{money(report.projection.repayments)}</b></span>
            <span>= <b>{money(report.projection.closing)}</b></span>
          </div>
        </section>
      )}
      <div className="split">
        {show('emi') && (
          <section className="panel">
            <h2>EMIs this month</h2>
            <p>{report.emiSummary.countDue} due · {report.emiSummary.countPaid} fully paid · {report.emiSummary.overdueCount} overdue</p>
            <p>Payable {money(report.emiSummary.amountDue)} · Pending {money(report.emiSummary.amountPending)} · Paid toward them {money(report.emiSummary.amountPaid)}</p>
            <p>{report.emiSummary.activeLoans} active loans · Principal {money(report.emiSummary.outstandingPrincipal)} · {report.emiSummary.remainingInstallments} installments left</p>
          </section>
        )}
        {show('chart') && (
          <section className="panel">
            <h2>Income and cash expenses</h2>
            <div className="bars">
              {series.map((item) => (
                <div key={item.start}>
                  <strong>{monthLabel(item.start)}</strong>
                  <div className="bar-row"><span>In {money(item.incomeReceived)}</span><div className="bar"><i style={{ width: `${(Number(item.incomeReceived) / max) * 100}%` }} /></div></div>
                  <div className="bar-row"><span>Out {money(item.expensesPaid)}</span><div className="bar"><i className="out" style={{ width: `${(Number(item.expensesPaid) / max) * 100}%` }} /></div></div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
      {show('upcoming') && (
        <section className="panel">
          <h2>Due in view</h2>
          {report.upcoming.length === 0 ? <Empty title="Nothing due" body="Bills, EMIs, card statements, and expected repayments for this view will show up here." /> : (
            <table>
              <thead><tr><th>Item</th><th>Kind</th><th>Due</th><th>Status</th><th>Amount</th></tr></thead>
              <tbody>
                {report.upcoming.map((item, index) => (
                  <tr key={`${item.kind}-${item.dueDate}-${index}`}>
                    <td>{item.label}</td><td>{item.kind}</td><td>{item.dueDate}</td><td>{item.status}</td><td>{money(item.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  )
}
