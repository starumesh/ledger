import { useEffect, useState } from 'react'
import { AppError, plainError } from '../services/errors'
import { Button, Field, FormError } from '../components/ui'
import { Icon } from '../components/icons'
import { leaveRef } from '../components/leaving'
import { usualAccount } from '../domain/accounts'
import { withDigits } from '../domain/lastFour'
import { planAfterExtra, type ExtraKeeps } from '../domain/loanExtra'
import { shortMonth } from '../domain/loanMonths'
import { formatPaise, parsePaise } from '../domain/money'
import type { UnpaidEmi } from '../domain/reminders'
import { formatDate, parsePositiveAmount, todayIso } from '../lib/format'
import type { Account, LoanRow } from '../services/repository'
import * as api from '../services/repository'

const KINDS = [{ id: 'extra', label: 'Pay extra', icon: 'plus' }, { id: 'close', label: 'Close the loan', icon: 'check' }] as const
const KEEPS: { id: ExtraKeeps; label: string }[] = [{ id: 'emi', label: 'Same EMI, fewer months' }, { id: 'months', label: 'Lower EMI, same months' }]

const emis = (count: number) => `${count} ${count === 1 ? 'EMI' : 'EMIs'}`

/** Records an extra payment on a loan, or the last one that closes it. */
export function LoanPaymentSheet({ loan, accounts, currency, money, onClose, onSaved }: { loan: LoanRow; accounts: Account[]; currency: string; money: (value: string) => string; onClose: () => void; onSaved: (saved: { text: string; undo: () => Promise<void> }) => void }) {
  const active = accounts.filter((account) => account.enabled)
  /** Null when none is left by the figures here, or when the loan was saved without its amount. */
  const owed = parsePaise(loan.outstandingPrincipal) || null
  const [kind, setKind] = useState<'extra' | 'close'>('extra')
  const [keeps, setKeeps] = useState<ExtraKeeps>('emi')
  const [extra, setExtra] = useState('')
  const [payoff, setPayoff] = useState(owed ? formatPaise(owed) : '')
  const [date, setDate] = useState(todayIso())
  const [accountId, setAccountId] = useState((active.find((account) => account.id === loan.accountId) ?? usualAccount(accounts))?.id ?? '')
  /** Null until they have loaded. */
  const [unpaid, setUnpaid] = useState<UnpaidEmi[] | null>(null)
  /** One for each opening, so that trying again after a failure does not pay twice. */
  const [paymentId] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => {
    let open = true
    api.listUnpaidEmis('9999-12-31', loan.id).then((data) => { if (open) setUnpaid(data) }).catch((err) => { if (open) setError(plainError(err)) })
    return () => { open = false }
  }, [loan.id])

  const closing = kind === 'close'
  const typed = parsePositiveAmount((closing ? payoff : extra).replace(/[,\s]/g, ''))
  const paying = typed ? parsePaise(typed) : 0n
  const partPaid = unpaid?.find((emi) => parsePaise(emi.amountPaid) > 0n)
  const plan = !closing && owed !== null && unpaid?.length && !partPaid && paying > 0n && paying < owed
    ? planAfterExtra({ owed, extra: paying, emi: parsePaise(loan.emiAmount), rate: loan.annualInterestRate ?? '0', unpaid: unpaid.map((emi) => emi.dueDate), today: todayIso(), keeps })
    : null

  /** What stops an extra payment whatever is typed, or nothing. */
  const blocked = closing ? '' : owed === null ? 'No principal is left on this loan here, so there is nothing to pay extra on. You can still close it.'
    : unpaid?.length === 0 ? 'This loan has no EMI left to pay. Close it instead.'
    : partPaid ? `Finish paying the EMI due ${formatDate(partPaid.dueDate)} first. It is part paid.` : ''

  const effect = () => {
    if (closing) {
      if (!typed) return []
      const rest = owed === null ? 0n : paying - owed
      return [
        unpaid?.length ? `The ${emis(unpaid.length)} left will no longer be due.` : 'Nothing more will be due on this loan.',
        ...rest > 0n ? [`${money(formatPaise(rest))} of this counts as interest and charges.`] : rest < 0n ? [`This is ${money(formatPaise(-rest))} less than what is left here. The loan still closes.`] : [],
      ]
    }
    if (owed !== null && paying >= owed) return ['This pays off the whole loan. Choose “Close the loan” to record it.']
    if (!plan || !unpaid) return []
    const last = (count: number) => {
      const due = unpaid[count - 1]?.dueDate
      return due ? `, the last in ${shortMonth(`${due.slice(0, 7)}-01`)}` : ''
    }
    const same = plan.emi === parsePaise(loan.emiAmount)
    return [
      `Left to repay: ${money(formatPaise(owed! - paying))}, down from ${money(formatPaise(owed!))}.`,
      `${same ? 'The EMI stays' : `The EMI goes from ${money(loan.emiAmount)} to`} ${money(formatPaise(plan.emi))}. ${emis(plan.months)} left${plan.months === unpaid.length ? '' : ` instead of ${unpaid.length}`}${last(plan.months)}.`,
      plan.estimated ? 'This is an estimate from the EMI and months left. If your lender says otherwise, change them in Settings.' : 'If your lender gives a different EMI or end month, change it in Settings.',
    ]
  }

  const save = async () => {
    if (blocked) throw new AppError(blocked)
    if (!typed) throw new AppError('Enter an amount above zero.')
    if (!date) throw new AppError('Choose the date you paid.')
    if (date > todayIso()) throw new AppError('The payment date cannot be in the future.')
    if (!accountId) throw new AppError('Add an account in Settings before recording a payment.')
    const account = withDigits(active.find((item) => item.id === accountId) ?? { name: 'your account' })
    if (closing) await api.closeLoan({ id: paymentId, loanId: loan.id, amount: typed, date, accountId })
    else {
      if (!unpaid) throw new AppError('The EMIs left are still loading. Try again in a moment.')
      if (!plan) throw new AppError('This pays off the whole loan. Choose “Close the loan” instead.')
      await api.payLoanExtra({ id: paymentId, loanId: loan.id, amount: typed, date, accountId, emi: formatPaise(plan.emi), endDate: plan.endDate })
    }
    onSaved({ text: closing ? `${withDigits(loan)} closed with ${money(typed)} from ${account}.` : `${money(typed)} extra paid on ${withDigits(loan)} from ${account}.`, undo: () => api.removeLoanPayment(paymentId) })
  }

  const notes = effect()
  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Pay extra or close loan" onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>Pay extra or close loan</h2><p>{withDigits(loan)}{owed !== null && `, ${money(formatPaise(owed))} left to repay`}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form className="entry-form" onSubmit={(event) => {
          event.preventDefault()
          if (busy) return
          setBusy(true)
          setError('')
          save().catch((err) => { setError(plainError(err, 'Could not save the payment.')); setBusy(false) })
        }}>
          <FormError errors={error ? [error] : []} />
          <fieldset className="statement-kinds is-pair" aria-label="What to record">
            {KINDS.map((item) => <label key={item.id}><input type="radio" name="loan-payment" checked={kind === item.id} onChange={() => { setKind(item.id); setError('') }} /><Icon name={item.icon} size={18} />{item.label}</label>)}
          </fieldset>
          {blocked ? <p className="hint" role="status">{blocked}</p> : <>
            <div className="entry-primary-grid">
              <div className="entry-field entry-field-amount"><Field label={closing ? 'Amount paid to close it' : 'Extra amount'}><div className="amount-input"><i aria-hidden="true">{currency === 'INR' ? '₹' : currency}</i><input inputMode="decimal" value={closing ? payoff : extra} onChange={(event) => (closing ? setPayoff : setExtra)(event.target.value)} /></div></Field></div>
              <div className="entry-field"><Field label="Paid on"><input type="date" min={loan.startDate} max={todayIso()} value={date} onChange={(event) => setDate(event.target.value)} /></Field></div>
              <div className="entry-field entry-field-account"><Field label="Paid from"><select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
                {active.length === 0 && <option value="">No active accounts</option>}
                {active.map((account) => <option key={account.id} value={account.id}>{withDigits(account)}</option>)}
              </select></Field></div>
            </div>
            {closing
              ? <p className="hint">Use the figure your lender gave you. It can include interest up to the day and a closing charge.</p>
              : <fieldset className="statement-kinds is-pair" aria-label="After this payment">
                  {KEEPS.map((item) => <label key={item.id}><input type="radio" name="loan-keeps" checked={keeps === item.id} onChange={() => setKeeps(item.id)} />{item.label}</label>)}
                </fieldset>}
            {notes.length > 0 && <div className="statement-effect" role="status">{notes.map((note) => <p key={note}>{note}</p>)}</div>}
          </>}
          <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || blocked !== ''}>{busy ? 'Saving…' : closing ? 'Close loan' : 'Save payment'}</Button></div>
        </form>
      </div>
    </div>
  )
}
