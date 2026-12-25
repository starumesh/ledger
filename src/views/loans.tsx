import { useEffect, useState } from 'react'
import { AppError, plainError } from '../services/errors'
import { Banner, Button, Empty, Field, Modal, Status, onSubmit } from '../components/ui'
import { formatMoney, parsePositiveAmount } from '../lib/format'
import type { Account, EmiTrackerRow, InstallmentRow, LoanRow } from '../services/repository'
import * as api from '../services/repository'
import { PayButton } from './records'

export function Loans({ currency, month }: { currency: string; month: string }) {
  const [loans, setLoans] = useState<LoanRow[] | null>(null)
  const [tracker, setTracker] = useState<EmiTrackerRow[] | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [schedule, setSchedule] = useState<InstallmentRow[]>([])
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let active = true
    Promise.all([api.listLoans(), api.emiTracker(month), api.listAccounts()])
      .then(([nextLoans, nextTracker, nextAccounts]) => {
        if (!active) return
        setLoans(nextLoans)
        setTracker(nextTracker)
        setAccounts(nextAccounts)
      })
      .catch((err) => active && setError(plainError(err)))
    return () => { active = false }
  }, [month, refresh])

  useEffect(() => {
    if (!selected) return
    api.listInstallments(selected).then(setSchedule).catch((err) => setError(plainError(err)))
  }, [selected, refresh])

  if (error) return <Banner tone="error">{error}</Banner>
  if (!loans || !tracker) return <p>Loading loans…</p>
  const money = (value: string) => formatMoney(value, currency)
  return (
    <section>
      <p>EMIs are scheduled here. Marking one paid is the cash outflow. Do not also add the EMI as an expense. Outstanding principal is the unpaid principal, not the sum of future EMIs.</p>
      {loans.length === 0 ? <Empty title="No loans" body="Add loans in Settings. Informal debts can use the Other type with a 0% rate." /> : (
        <div className="grid">
          {loans.map((loan) => (
            <article className="card" key={loan.id}>
              <strong>{loan.name}</strong>
              <div className="muted">{loan.lender} · {loan.loanType} · {loan.status}</div>
              <p className="money">{money(loan.outstandingPrincipal)}</p>
              <div className="muted">EMI {money(loan.emiAmount)} · {loan.emisPaid} paid · {loan.emisRemaining} left</div>
              <div className="muted">Unpaid EMI total {money(loan.unpaidEmiSum)} · ends {loan.endDate}</div>
              <div className="row">
                <Button tone="ghost" onClick={() => setSelected(loan.id)}>Schedule</Button>
                {loan.status === 'active' && <LoanActions loan={loan} accounts={accounts} onDone={() => setRefresh((value) => value + 1)} />}
              </div>
            </article>
          ))}
        </div>
      )}
      <div className="panel">
        <h2>EMI tracker</h2>
        {tracker.length === 0 ? <Empty title="No EMIs this month" body="Installments due in the selected month appear here." /> : (
          <table>
            <thead><tr><th>Loan</th><th>EMI</th><th>#</th><th>Due</th><th>Principal left</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {tracker.map((row) => (
                <tr key={row.id}>
                  <td>{row.loanName}<div className="muted">{row.lender}</div></td>
                  <td>{money(row.emiAmount)}<div className="muted">Paid {money(row.amountPaid)}</div></td>
                  <td>{row.installmentNumber}/{row.totalEmis}<div className="muted">{row.emisPaid} paid · {row.emisRemaining} left</div></td>
                  <td>{row.dueDate}</td>
                  <td>{money(row.outstandingPrincipal)}</td>
                  <td><Status value={row.status} /></td>
                  <td>{row.status !== 'paid' && row.status !== 'foreclosed' && <PayButton label="Pay EMI" accounts={accounts} onPay={(amount, date, accountId) => api.payInstallment(row.id, amount, date, accountId).then(() => setRefresh((value) => value + 1))} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {selected && (
        <div className="panel">
          <h2>Repayment schedule</h2>
          <table>
            <thead><tr><th>#</th><th>Due</th><th>EMI</th><th>Principal</th><th>Interest</th><th>Closing principal</th><th>Status</th></tr></thead>
            <tbody>
              {schedule.map((row) => (
                <tr key={row.id}>
                  <td>{row.installmentNumber}</td>
                  <td>{row.dueDate}</td>
                  <td>{money(row.emiAmount)}</td>
                  <td>{money(row.principalComponent)}</td>
                  <td>{money(row.interestComponent)}</td>
                  <td>{money(row.closingPrincipal)}</td>
                  <td><Status value={row.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function LoanActions({ loan, accounts, onDone }: { loan: LoanRow; accounts: Account[]; onDone: () => void }) {
  const [mode, setMode] = useState<'prepay' | 'close' | 'terms' | null>(null)
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState('')
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '')
  const [emi, setEmi] = useState(loan.emiAmount)
  const [rate, setRate] = useState(loan.annualInterestRate)
  const [months, setMonths] = useState(String(loan.emisRemaining || 1))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <>
      <Button tone="ghost" onClick={() => setMode('prepay')}>Prepay</Button>
      <Button tone="ghost" onClick={() => setMode('terms')}>Change terms</Button>
      <Button tone="danger" onClick={() => setMode('close')}>Foreclose</Button>
      {mode && (
        <Modal title={mode === 'prepay' ? 'Prepay principal' : mode === 'close' ? 'Foreclose loan' : 'Change future terms'} onClose={() => setMode(null)}>
          <form onSubmit={onSubmit(async () => {
            if (mode === 'terms') {
              const parsedEmi = parsePositiveAmount(emi)
              if (!parsedEmi || Number(rate) < 0 || Number(months) < 1) throw new AppError('Enter the new EMI, rate, and remaining months.')
              await api.updateLoanTerms(loan.id, parsedEmi, rate, Number(months))
            } else {
              const parsed = parsePositiveAmount(amount)
              if (!parsed || !date || !accountId) throw new AppError('Amount, date, and account are required.')
              if (mode === 'prepay') await api.prepayLoan(loan.id, parsed, date, accountId)
              else await api.forecloseLoan(loan.id, parsed, date, accountId)
            }
            setMode(null)
            onDone()
          }, setBusy, setError)}>
            {error && <Banner tone="error">{error}</Banner>}
            {mode === 'terms' ? (
              <div className="form-grid">
                <Field label="New EMI"><input value={emi} onChange={(event) => setEmi(event.target.value)} /></Field>
                <Field label="Annual rate %"><input value={rate} onChange={(event) => setRate(event.target.value)} /></Field>
                <Field label="Remaining months"><input value={months} onChange={(event) => setMonths(event.target.value)} /></Field>
              </div>
            ) : (
              <div className="form-grid">
                <Field label="Amount"><input value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
                <Field label="Date"><input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></Field>
                <Field label="Account"><select value={accountId} onChange={(event) => setAccountId(event.target.value)}>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></Field>
              </div>
            )}
            <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
          </form>
        </Modal>
      )}
    </>
  )
}

