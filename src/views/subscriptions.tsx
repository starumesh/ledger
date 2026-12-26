import { useState } from 'react'
import { Button, Field } from '../components/ui'
import { Icon } from '../components/icons'
import { repeatsOn, type RecurringRule } from '../domain/recurring'
import { formatDate, parsePositiveAmount, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import type { Account, CardRow } from '../services/repository'
import * as api from '../services/repository'
import { ended } from './recurringPanel'
import { Pencil, Trash } from './settings'

type Draft = { name: string; amount: string; source: string; cadence: 'monthly' | 'yearly'; first: string; day: string; end: string }

/** An account or a card in one choice, such as "card:<id>". */
const sourceOf = (rule: RecurringRule) => rule.cardId ? `card:${rule.cardId}` : rule.accountId ? `account:${rule.accountId}` : ''
const readSource = (source: string) => ({ cardId: source.startsWith('card:') ? source.slice(5) : null, accountId: source.startsWith('account:') ? source.slice(8) : null })

function SourceSelect({ value, accounts, cards, label, onChange }: { value: string; accounts: Account[]; cards: CardRow[]; label?: string; onChange: (value: string) => void }) {
  const open = accounts.filter((account) => account.enabled || value === `account:${account.id}`)
  const usable = cards.filter((card) => card.enabled || value === `card:${card.id}`)
  return (
    <select className={label ? 'inline-input' : undefined} aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">Choose</option>
      {usable.length > 0 && <optgroup label="Cards">{usable.map((card) => <option key={card.id} value={`card:${card.id}`}>{card.name}</option>)}</optgroup>}
      {open.length > 0 && <optgroup label="Accounts">{open.map((account) => <option key={account.id} value={`account:${account.id}`}>{account.name}</option>)}</optgroup>}
    </select>
  )
}

/** Subscriptions, listed like cards and loans. Each one adds its own entry to confirm, until its end date. */
export function Subscriptions({ rules, accounts, cards, money, onRules, onError, onInfo }: {
  rules: RecurringRule[]
  accounts: Account[]
  cards: CardRow[]
  money: (value: string) => string
  onRules: (rules: RecurringRule[]) => void
  onError: (message: string) => void
  onInfo: (message: string) => void
}) {
  /** The id being edited, or 'new'. */
  const [open, setOpen] = useState('')
  const [draft, setDraft] = useState<Draft>({ name: '', amount: '', source: '', cadence: 'monthly', first: '', day: '', end: '' })
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }))
  const place = (rule: RecurringRule) => cards.find((card) => card.id === rule.cardId)?.name ?? accounts.find((account) => account.id === rule.accountId)?.name ?? '—'

  const run = async (change: () => Promise<void>, message: string) => {
    if (busy) return
    setBusy(true)
    onError('')
    try {
      await change()
      setOpen('')
      setConfirm('')
      onInfo(message)
      onRules(await api.listRecurring() ?? [])
    } catch (err) {
      onError(plainError(err))
    } finally {
      setBusy(false)
    }
  }

  const save = (rule?: RecurringRule) => {
    const amount = parsePositiveAmount(draft.amount)
    const name = draft.name.trim()
    const day = Number(draft.day)
    if (!name) return onError('Enter the name of the subscription.')
    if (rules.some((item) => item.id !== rule?.id && !ended(item) && (item.notes ?? '').trim().toLowerCase() === name.toLowerCase())) return onError(`You already have ${name} in your subscriptions.`)
    if (!amount) return onError('Enter an amount greater than zero.')
    if (!draft.source) return onError('Choose the card or account it is paid from.')
    if (!rule && !draft.first) return onError('Enter the next payment date.')
    if (rule?.cadence === 'monthly' && !(Number.isInteger(day) && day >= 1 && day <= 31)) return onError('Choose a day from 1 to 31.')
    if (draft.end && draft.end < (rule?.startDate ?? draft.first)) return onError('Choose an end date after the first payment.')
    void run(
      () => rule
        ? api.changeRecurring({ id: rule.id, amount, dayOfMonth: rule.cadence === 'monthly' ? day : rule.dayOfMonth, notes: name, endDate: draft.end || null, enabled: rule.enabled, ...readSource(draft.source) })
        : api.addSubscription({ name, amount, cadence: draft.cadence, firstPayment: draft.first, endDate: draft.end, ...readSource(draft.source) }),
      rule ? 'Subscription updated.' : 'Subscription added. Each payment will wait for you to confirm it on the Ledger screen.',
    )
  }

  return (
    <div className="settings-directory settings-subscriptions">
      <h3>Subscriptions <span>{rules.length}</span></h3>
      <div className="ledger-table">
        <table>
          <thead><tr><th>Name</th><th>Amount</th><th>Paid from</th><th>Repeats</th><th>End date</th><th className="actions-head"></th></tr></thead>
          <tbody>
            {rules.map((rule) => {
              const name = rule.notes || rule.name
              const editing = open === rule.id
              return (
                <tr key={rule.id}>
                  <td>{editing ? <input className="inline-input" aria-label="Subscription name" value={draft.name} onChange={(event) => set({ name: event.target.value })} /> : name}</td>
                  <td>{editing ? <input className="inline-input" aria-label="Subscription amount" inputMode="decimal" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /> : money(rule.amount)}</td>
                  <td>{editing ? <SourceSelect label="Paid from" value={draft.source} accounts={accounts} cards={cards} onChange={(source) => set({ source })} /> : place(rule)}</td>
                  <td>{editing && rule.cadence === 'monthly' ? <input className="inline-input" aria-label="Day of the month" inputMode="numeric" value={draft.day} onChange={(event) => set({ day: event.target.value })} /> : rule.enabled ? repeatsOn(rule) : 'Paused'}</td>
                  <td>{editing ? <input className="inline-input" type="date" aria-label="Subscription end date" value={draft.end} onChange={(event) => set({ end: event.target.value })} /> : !rule.endDate ? '—' : `${ended(rule) ? 'Ended ' : ''}${formatDate(rule.endDate)}`}</td>
                  <td>
                    <div className="row-actions">
                      {editing
                        ? <><button type="button" className="edit-icon" aria-label="Save subscription" disabled={busy} onClick={() => save(rule)}><Icon name="check" size={18} /></button><button type="button" className="edit-icon" aria-label="Cancel" onClick={() => setOpen('')}><Icon name="close" size={18} /></button></>
                        : <Pencil label={`Edit ${name}`} onClick={() => { setOpen(rule.id); setDraft({ name, amount: rule.amount, source: sourceOf(rule), cadence: 'monthly', first: '', day: String(rule.dayOfMonth ?? Number(rule.startDate.slice(8, 10))), end: rule.endDate ?? '' }) }} />}
                      <Trash label={`Delete ${name}`} confirm={confirm === rule.id} onAsk={() => setConfirm(rule.id)} onConfirm={() => void run(() => api.removeRecurring(rule.id), `${name} deleted. Confirmed entries were kept.`)} />
                    </div>
                  </td>
                </tr>
              )
            })}
            {open === 'new' && (
              <tr><td colSpan={6}>
                <form className="settings-loan-form" onSubmit={(event) => { event.preventDefault(); save() }}>
                  <Field label="Name"><input placeholder="e.g. Netflix" value={draft.name} onChange={(event) => set({ name: event.target.value })} /></Field>
                  <Field label="Amount"><input inputMode="decimal" placeholder="e.g. 649" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /></Field>
                  <Field label="Paid from"><SourceSelect value={draft.source} accounts={accounts} cards={cards} onChange={(source) => set({ source })} /></Field>
                  <Field label="Repeats"><select value={draft.cadence} onChange={(event) => set({ cadence: event.target.value as Draft['cadence'] })}><option value="monthly">Every month</option><option value="yearly">Every year</option></select></Field>
                  <Field label="Next payment"><input type="date" value={draft.first} onChange={(event) => set({ first: event.target.value })} /></Field>
                  <Field label="End date (optional)"><input type="date" value={draft.end} onChange={(event) => set({ end: event.target.value })} /></Field>
                  <p className="hint">Each payment is added by itself for you to confirm. Nothing is added after the end date.</p>
                  <div className="row-actions">
                    <Button type="button" tone="ghost" onClick={() => setOpen('')}>Cancel</Button>
                    <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save subscription'}</Button>
                  </div>
                </form>
              </td></tr>
            )}
            <tr><td colSpan={6}><button type="button" className="add-row" onClick={() => { setOpen('new'); setDraft({ name: '', amount: '', source: '', cadence: 'monthly', first: todayIso(), day: '', end: '' }) }}><Icon name="plus" size={18} />Add subscription</button></td></tr>
          </tbody>
        </table>
      </div>
    </div>
  )
}
