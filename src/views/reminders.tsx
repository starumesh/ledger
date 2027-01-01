import { useEffect, useRef, useState } from 'react'
import { AppError, plainError } from '../services/errors'
import { Button, Field, FormError } from '../components/ui'
import { Icon } from '../components/icons'
import { withDigits } from '../domain/lastFour'
import { formatPaise, parsePaise } from '../domain/money'
import type { LimitStatus } from '../domain/categories'
import type { FamilyInvite } from '../domain/family'
import { InviteList } from './familyPanel'
import { REMINDER_DAYS, dueReminders, type Reminder, type UnpaidEmi } from '../domain/reminders'
import { withCardStatements } from '../domain/statements'
import { widgetShown } from '../domain/widgets'
import { dueHint, formatDate, parsePositiveAmount, todayIso } from '../lib/format'
import type { Account, PeopleWaiting } from '../services/repository'
import * as api from '../services/repository'
import { loadReminderData } from '../services/screens'
import { waitingText } from './people'
import { leaveRef } from '../components/leaving'

/** What the bell lists, or 'off' when it is turned off in Settings. */
export type Reminders = Reminder[] | 'off'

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

/**
 * The bell in the top bar. Its number is how many payments and invites need attention, and its list opens on a tap.
 * An invite, or someone waiting for whoever runs this ledger, still shows when payment reminders are off.
 */
export function ReminderBell({ reminders: listed, invites, people, limits, onLimit, onAnswered, money, onPay }: { reminders: Reminders | null; /** The categories that are close to this month's limit or over it. */ limits: LimitStatus[]; onLimit: (categoryId: string) => void; invites: FamilyInvite[]; /** Null for everyone who does not run this ledger. */ people: PeopleWaiting | null; onAnswered: (accepted: boolean) => Promise<void>; money: (value: string) => string; onPay: (reminder: Reminder) => void }) {
  const [open, setOpen] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  const bell = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent) => { if (!area.current?.contains(event.target as Node)) setOpen(false) }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      bell.current?.focus()
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey) }
  }, [open])

  const today = todayIso()
  const off = listed === 'off'
  const reminders = off ? [] : listed
  const due = reminders?.length ?? 0
  const shownLimits = off ? [] : limits
  const waiting = people ? waitingText(people) : ''
  const count = due + shownLimits.length + invites.length + (people ? people.accounts + people.help : 0)
  const label = ['Reminders', due > 0 && `${due} ${due === 1 ? 'payment' : 'payments'} due`, shownLimits.length > 0 && `${shownLimits.length} ${shownLimits.length === 1 ? 'category' : 'categories'} near or over the limit`, invites.length > 0 && `${invites.length} ${invites.length === 1 ? 'invite' : 'invites'}`, waiting].filter(Boolean).join(', ')
  if (off && invites.length === 0 && !waiting) return null
  return (
    <div className="reminder-bell" ref={area}>
      <button ref={bell} type="button" className="tool-btn" aria-label={label} title="Reminders" aria-expanded={open} aria-controls="reminder-list" onClick={() => setOpen(!open)}>
        <Icon name="bell" />
        {count > 0 && <span className="reminder-count" aria-hidden="true">{count > 9 ? '9+' : count}</span>}
      </button>
      {open && (
        <section className="reminders" id="reminder-list" aria-label="Reminders">
          {invites.length > 0 && <><h2>{invites.length === 1 ? 'Invite' : 'Invites'}</h2><InviteList invites={invites} onAnswered={onAnswered} /></>}
          {waiting && <><h2>People</h2><p>{waiting}. <a className="text-btn" href="#/people" onClick={() => setOpen(false)}>Open People</a></p></>}
          {!off && <h2>Reminders</h2>}
          {off ? null : !reminders ? <p>Checking what is due…</p> : due === 0 ? <p>No card bills or EMIs are due in the next {REMINDER_DAYS} days.</p> : (
            <ul className="reminder-list">
              {reminders.map((item) => (
                <li key={item.key}>
                  <span className="kind-icon"><Icon name={item.kind === 'card' ? 'card' : 'bank'} size={18} /></span>
                  <div>
                    <strong>{item.name}</strong>
                    <span className={item.dueDate < today ? 'is-late' : ''}>{dueHint(item.dueDate, today)} · {formatDate(item.dueDate, today)}</span>
                  </div>
                  <b>{money(item.amount)}</b>
                  <button type="button" className="reminder-pay" aria-label={`Record payment for ${item.name}, due ${formatDate(item.dueDate, today)}`} onClick={() => { setOpen(false); onPay(item) }}>Record payment</button>
                </li>
              ))}
            </ul>
          )}
          {shownLimits.length > 0 && <>
            <h2>Limits this month</h2>
            <ul className="reminder-list is-limits">
              {shownLimits.map((item) => {
                const over = item.spent > item.limit
                return (
                  <li key={item.id}>
                    <span className="kind-icon"><Icon name="tag" size={18} /></span>
                    <div><strong>{item.name}</strong><span className={over ? 'is-late' : ''}>{over ? `${money(formatPaise(item.spent - item.limit))} over the limit` : `${money(formatPaise(item.limit - item.spent))} left`} of {money(formatPaise(item.limit))}</span></div>
                    <button type="button" className="reminder-pay" aria-label={`See ${item.name}`} onClick={() => { setOpen(false); onLimit(item.id) }}>See entries</button>
                  </li>
                )
              })}
            </ul>
          </>}
        </section>
      )}
    </div>
  )
}

/** What the bell shows on screens other than the Ledger, which works it out from its own figures. */
export async function loadReminders(): Promise<Reminders> {
  const { widgets, purchases, cardPayments, uploads, cards, unpaidEmis } = await loadReminderData()
  if (!widgetShown(widgets, 'reminders')) return 'off'
  return dueReminders({ purchases: withCardStatements(purchases, uploads ?? []), cardPayments, cards, emis: unpaidEmis, today: todayIso() })
}

export function EmiPaymentSheet({ emi, name, from, accounts, currency, onClose, onSaved }: { emi: UnpaidEmi; name: string; /** The account the loan is paid from, if it has one. */ from?: string | null; accounts: Account[]; currency: string; onClose: () => void; onSaved: (saved: { text: string; undo: () => Promise<void> }) => void }) {
  const active = accounts.filter((account) => account.enabled)
  const left = parsePaise(emi.emiAmount) - parsePaise(emi.amountPaid)
  const [amount, setAmount] = useState(formatPaise(left))
  const [date, setDate] = useState(todayIso())
  const [accountId, setAccountId] = useState((active.find((account) => account.id === from) ?? active[0])?.id ?? '')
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
    const account = withDigits(active.find((item) => item.id === accountId) ?? { name: 'your account' })
    onSaved({ text: `${name} ${parsePaise(paid) < left ? 'part paid' : 'paid'} from ${account}.`, undo })
  }

  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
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
              {active.map((account) => <option key={account.id} value={account.id}>{withDigits(account)}</option>)}
            </select></Field></div>
          </div>
          <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save payment'}</Button></div>
        </form>
      </div>
    </div>
  )
}
