import { useEffect, useState } from 'react'
import { Button, Field, FormError } from '../components/ui'
import { Icon } from '../components/icons'
import { leaveRef } from '../components/leaving'
import { usualAccount } from '../domain/accounts'
import { withDigits } from '../domain/lastFour'
import { formatPaise, parsePaise } from '../domain/money'
import { formatDate, parsePositiveAmount, todayIso } from '../lib/format'
import { AppError, plainError } from '../services/errors'
import { listRecordedPayments, type Account, type RecordedPayment } from '../services/repository'
import { leftOn, type Line } from './ledger/lines'

export type PartPayment = { amount: string; paymentDate: string; accountId: string }

/** What is wrong with a part payment, in words for the person, or its amount once it can be saved. `left` is in paise. */
export function checkPart(draft: PartPayment, left: bigint, today: string): { amount: string } | { error: string } {
  const amount = parsePositiveAmount(draft.amount)
  if (!amount) return { error: 'Enter the amount you paid.' }
  if (parsePaise(amount) > left) return { error: 'This is more than what is left to pay.' }
  if (!draft.paymentDate) return { error: 'Choose the date you paid.' }
  if (draft.paymentDate > today) return { error: 'The payment date cannot be in the future.' }
  if (!draft.accountId) return { error: 'Add an account in Settings before recording a payment.' }
  return { amount }
}

/** Records part of a bill as paid, and lists what was paid on it before. */
export function PartPaySheet({ line, accounts, currency, money, onSave, onRemove, onClose }: {
  line: Line
  accounts: Account[]
  currency: string
  money: (value: string) => string
  onSave: (payment: PartPayment) => Promise<void>
  /** Takes back one of the earlier payments. */
  onRemove: (payment: RecordedPayment) => void
  onClose: () => void
}) {
  const active = accounts.filter((account) => account.enabled)
  const left = leftOn(line)
  const [draft, setDraft] = useState<PartPayment>({ amount: '', paymentDate: todayIso(), accountId: (active.find((account) => account.id === line.draft.account) ?? usualAccount(accounts))?.id ?? '' })
  const [paid, setPaid] = useState<RecordedPayment[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const id = line.edit?.id ?? ''
  const name = line.description || line.type
  const title = `Pay part of ${name}`

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => {
    let current = true
    listRecordedPayments('expense', id)
      .then((payments) => { if (current) setPaid(payments.sort((one, other) => one.paymentDate.localeCompare(other.paymentDate))) })
      .catch((err) => { if (current) setError(plainError(err, 'What you paid before could not be loaded.')) })
    return () => { current = false }
  }, [id])

  const save = async () => {
    const checked = checkPart(draft, left, todayIso())
    if ('error' in checked) throw new AppError(checked.error)
    await onSave({ ...draft, amount: checked.amount })
  }

  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>{title}</h2><p>{money(formatPaise(left))} left of {money(line.amount)}{line.due && `, due ${formatDate(line.due)}`}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form className="entry-form" onSubmit={(event) => {
          event.preventDefault()
          if (busy) return
          setBusy(true)
          setError('')
          save().catch((err) => { setError(plainError(err, 'Could not save the payment.')); setBusy(false) })
        }}>
          <FormError errors={error ? [error] : []} />
          {paid.length > 0 && (
            <section className="part-paid" aria-label="Paid so far">
              <h3>Paid so far</h3>
              <ul>
                {paid.map((payment) => (
                  <li key={payment.id}>
                    <span>{formatDate(payment.paymentDate)} · {withDigits(accounts.find((account) => account.id === payment.accountId) ?? { name: 'Your account' })}</span>
                    <b>{money(payment.amount)}</b>
                    <button type="button" className="text-btn" aria-label={`Remove the payment of ${formatDate(payment.paymentDate)}`} disabled={busy} onClick={() => onRemove(payment)}>Remove</button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="entry-primary-grid">
            <div className="entry-field entry-field-amount"><Field label="Amount paid"><div className="amount-input"><i aria-hidden="true">{currency === 'INR' ? '₹' : currency}</i><input inputMode="decimal" placeholder="0.00" autoFocus value={draft.amount} onChange={(event) => setDraft({ ...draft, amount: event.target.value })} /></div></Field></div>
            <div className="entry-field"><Field label="Paid on"><input type="date" max={todayIso()} value={draft.paymentDate} onChange={(event) => setDraft({ ...draft, paymentDate: event.target.value })} /></Field></div>
            <div className="entry-field entry-field-account"><Field label="Paid from"><select value={draft.accountId} onChange={(event) => setDraft({ ...draft, accountId: event.target.value })}>
              {active.length === 0 && <option value="">No active accounts</option>}
              {active.map((account) => <option key={account.id} value={account.id}>{withDigits(account)}</option>)}
            </select></Field></div>
          </div>
          <p className="hint">The rest stays in your bills to pay.</p>
          <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save payment'}</Button></div>
        </form>
      </div>
    </div>
  )
}
