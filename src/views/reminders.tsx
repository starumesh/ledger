import { useEffect, useState } from 'react'
import { AppError, plainError } from '../services/errors'
import { Button, Field, FormError } from '../components/ui'
import { Icon } from '../components/icons'
import { paymentsByCard } from '../domain/cardPurchase'
import { formatPaise, parsePaise } from '../domain/money'
import { REMINDER_DAYS, addDays, dueReminders, type Reminder, type UnpaidEmi } from '../domain/reminders'
import { withCardStatements } from '../domain/statements'
import { widgetShown } from '../domain/widgets'
import { dueHint, formatDate, parsePositiveAmount, todayIso } from '../lib/format'
import type { Account } from '../services/repository'
import * as api from '../services/repository'

const SHOWN = 4

/** Runs when the app comes back into view on a later day than it was last used, as an app left open overnight does. */
export function useNewDay(onNewDay: () => void) {
  useEffect(() => {
    let day = todayIso()
    const check = () => {
      if (document.visibilityState !== 'visible' || day === todayIso()) return
      day = todayIso()
      onNewDay()
    }
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  })
}

/** Card bills and EMIs that need paying now, at the top of the Ledger. Nothing shows when there are none. */
export function DueSoon({ reminders, money, onPay }: { reminders: Reminder[]; money: (value: string) => string; onPay: (reminder: Reminder) => void }) {
  const [all, setAll] = useState(false)
  if (reminders.length === 0) return null
  const today = todayIso()
  return (
    <section className="reminders" aria-label="Payments due soon">
      <header>
        <h2>{reminders[0].dueDate < today ? 'Overdue and due soon' : 'Due soon'}</h2>
        {reminders.length > SHOWN && <button type="button" className="text-btn" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${reminders.length}`}</button>}
      </header>
      <ul>
        {(all ? reminders : reminders.slice(0, SHOWN)).map((item) => (
          <li key={item.key}>
            <span className="kind-icon"><Icon name={item.kind === 'card' ? 'card' : 'bank'} size={18} /></span>
            <div>
              <strong>{item.name}</strong>
              <span className={item.dueDate < today ? 'is-late' : ''}>{dueHint(item.dueDate, today)} · {formatDate(item.dueDate, today)}</span>
            </div>
            <b>{money(item.amount)}</b>
            <button type="button" className="reminder-pay" aria-label={`Record payment for ${item.name}, due ${formatDate(item.dueDate, today)}`} onClick={() => onPay(item)}>Record payment</button>
          </li>
        ))}
      </ul>
    </section>
  )
}

async function loadReminders(): Promise<Reminder[]> {
  const today = todayIso()
  const [widgets, purchases, uploads, statements, payments, cards, emis] = await Promise.all([
    api.getWidgets(), api.listExpenses(), api.listStatementUploads(), api.listStatementRows(), api.listStatementPayments(), api.listCards(), api.listUnpaidEmis(addDays(today, REMINDER_DAYS)),
  ])
  if (!widgetShown(widgets, 'reminders')) return []
  return dueReminders({ purchases: withCardStatements(purchases, uploads ?? []), cardPayments: paymentsByCard(statements, payments), cards, emis, today })
}

/** One line for people whose app opens on Insights. The Ledger has the full list. */
export function ReminderNotice({ money, onOpen }: { money: (value: string) => string; onOpen: () => void }) {
  const [reminders, setReminders] = useState<Reminder[]>([])
  const load = () => {
    let active = true
    loadReminders().then((next) => active && setReminders(next)).catch((err) => console.error('Loading reminders failed', err))
    return () => { active = false }
  }
  useEffect(load, [])
  useNewDay(load)
  const first = reminders[0]
  if (!first) return null
  const more = reminders.length - 1
  return (
    <div className="reminder-notice" role="status">
      <Icon name="calendar" />
      <p><strong>{first.name}</strong> {money(first.amount)} · <span className={first.dueDate < todayIso() ? 'is-late' : ''}>{dueHint(first.dueDate)}</span>{more > 0 && `, and ${more} more to pay`}</p>
      <button type="button" className="text-btn" onClick={onOpen}>View</button>
    </div>
  )
}

export function EmiPaymentSheet({ emi, name, accounts, currency, onClose, onSaved }: { emi: UnpaidEmi; name: string; accounts: Account[]; currency: string; onClose: () => void; onSaved: (saved: { text: string; undo: () => Promise<void> }) => void }) {
  const active = accounts.filter((account) => account.enabled)
  const left = parsePaise(emi.emiAmount) - parsePaise(emi.amountPaid)
  const [amount, setAmount] = useState(formatPaise(left))
  const [date, setDate] = useState(todayIso())
  const [accountId, setAccountId] = useState(active[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const save = async () => {
    const paid = parsePositiveAmount(amount)
    if (!paid) throw new AppError('Enter an amount.')
    if (parsePaise(paid) > left) throw new AppError('This is more than what is left of this EMI.')
    if (!date) throw new AppError('Choose the date you paid.')
    if (date > todayIso()) throw new AppError('The payment date cannot be in the future.')
    if (!accountId) throw new AppError('Add an account in Settings before recording a payment.')
    const undo = await api.recordEmiPayment(emi, paid, date, accountId)
    const account = active.find((item) => item.id === accountId)?.name ?? 'your account'
    onSaved({ text: `${name} ${parsePaise(paid) < left ? 'part paid' : 'paid'} from ${account}.`, undo })
  }

  return (
    <div className="sheet-back" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Record EMI payment" onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>Record EMI payment</h2><p>{name}, due {formatDate(emi.dueDate)}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form className="entry-form" onSubmit={(event) => {
          event.preventDefault()
          if (busy) return
          setBusy(true)
          setError('')
          save().catch((err) => { setError(plainError(err, 'Could not save the payment.')); setBusy(false) })
        }}>
          <FormError errors={error ? [error] : []} />
          <div className="entry-primary-grid">
            <div className="entry-field entry-field-amount"><Field label="Amount"><div className="amount-input"><i aria-hidden="true">{currency === 'INR' ? '₹' : currency}</i><input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /></div></Field></div>
            <div className="entry-field"><Field label="Paid on"><input type="date" max={todayIso()} value={date} onChange={(event) => setDate(event.target.value)} /></Field></div>
            <div className="entry-field entry-field-account"><Field label="Paid from"><select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
              {active.length === 0 && <option value="">No active accounts</option>}
              {active.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </select></Field></div>
          </div>
          <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save payment'}</Button></div>
        </form>
      </div>
    </div>
  )
}
