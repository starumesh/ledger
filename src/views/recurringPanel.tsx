import { useState } from 'react'
import { Button, Field } from '../components/ui'
import { Icon, kindIcon } from '../components/icons'
import { investmentKindOf, type Investment } from '../domain/investments'
import { SUBSCRIPTION, hasEnded, isInvestmentRule, isSubscription, repeatsOn, type RecurringRule } from '../domain/recurring'
import { formatDate, parsePositiveAmount, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import type { Account, CardRow } from '../services/repository'
import * as api from '../services/repository'
import { Pencil, SectionIcon, Trash } from './settings'

type Shared = {
  accounts: Account[]
  cards: CardRow[]
  money: (value: string) => string
  /** Called after a change is saved. */
  onChanged: () => Promise<void>
  onError: (message: string) => void
  onInfo: (message: string) => void
}

/** An account or a card in one choice, such as "card:<id>". */
const sourceOf = (rule: Pick<RecurringRule, 'accountId' | 'cardId'>) => rule.cardId ? `card:${rule.cardId}` : rule.accountId ? `account:${rule.accountId}` : ''
const readSource = (source: string) => ({ cardId: source.startsWith('card:') ? source.slice(5) : null, accountId: source.startsWith('account:') ? source.slice(8) : null })

function SourceSelect({ value, accounts, cards, onChange }: { value: string; accounts: Account[]; cards: CardRow[]; onChange: (value: string) => void }) {
  const open = accounts.filter((account) => account.enabled || value === `account:${account.id}`)
  const usable = cards.filter((card) => card.enabled || value === `card:${card.id}`)
  return (
    <select value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">Choose</option>
      {usable.length > 0 && <optgroup label="Cards">{usable.map((card) => <option key={card.id} value={`card:${card.id}`}>{card.name}</option>)}</optgroup>}
      {open.length > 0 && <optgroup label="Accounts">{open.map((account) => <option key={account.id} value={`account:${account.id}`}>{account.name}</option>)}</optgroup>}
    </select>
  )
}

/** Things that repeat, each with its own form to change, pause or stop it. */
export function RuleCards({ rules, holdings = [], withHolding = false, accounts, cards, money, onChanged, onError, onInfo }: Shared & {
  rules: RecurringRule[]
  holdings?: Investment[]
  /** Lets the person choose the investment the money goes to. */
  withHolding?: boolean
}) {
  const [draft, setDraft] = useState<RecurringRule | null>(null)
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)

  const run = async (change: () => Promise<void>, message: string) => {
    if (busy) return
    setBusy(true)
    onError('')
    try {
      await change()
      setDraft(null)
      setConfirm('')
      onInfo(message)
      await onChanged()
    } catch (err) {
      onError(plainError(err))
    } finally {
      setBusy(false)
    }
  }
  const save = (rule: RecurringRule) => {
    const amount = parsePositiveAmount(rule.amount)
    if (!amount) return onError('Enter an amount greater than zero.')
    if (rule.cadence === 'monthly' && !(Number.isInteger(rule.dayOfMonth) && rule.dayOfMonth! >= 1 && rule.dayOfMonth! <= 31)) return onError('Choose a day from 1 to 31.')
    if (!rule.cardId && !rule.accountId) return onError(rule.kind === 'income' ? 'Choose the account it is paid into.' : 'Choose the card or account it is paid from.')
    void run(() => api.changeRecurring({ ...rule, amount }), 'Changes saved.')
  }

  return (
    <div className="settings-record-grid">
      {rules.map((rule) => {
        const name = rule.notes || (withHolding && holdings.find((holding) => holding.id === rule.investmentId)?.name) || rule.name
        const place = cards.find((card) => card.id === rule.cardId)?.name ?? accounts.find((account) => account.id === rule.accountId)?.name
        const holding = holdings.find((item) => item.id === rule.investmentId)?.name
        const editing = draft?.id === rule.id
        const set = (patch: Partial<RecurringRule>) => setDraft((current) => current && { ...current, ...patch })
        return (
          <article key={rule.id} className={`settings-record${editing ? ' is-editing' : ''}${rule.enabled ? '' : ' is-archived'}`}>
            {editing ? (
              <form className="settings-account-editor" onSubmit={(event) => { event.preventDefault(); save(draft) }}>
                {withHolding && <Field label="Investment"><select value={draft.investmentId ?? ''} onChange={(event) => set({ investmentId: event.target.value || null })}><option value="">Not linked</option>{holdings.filter((holding) => holding.id === rule.investmentId || (holding.enabled && holding.kind === (investmentKindOf(rule.name) ?? holding.kind))).map((holding) => <option key={holding.id} value={holding.id}>{holding.name}</option>)}</select></Field>}
                <Field label="Amount"><input inputMode="decimal" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /></Field>
                {rule.cadence === 'monthly' && <Field label="Day of the month"><input type="number" min={1} max={31} value={draft.dayOfMonth ?? ''} onChange={(event) => set({ dayOfMonth: event.target.value ? Number(event.target.value) : null })} /></Field>}
                <Field label={rule.kind === 'income' ? 'Paid into' : 'Paid from'}><SourceSelect value={sourceOf(draft)} accounts={accounts} cards={rule.kind === 'income' ? [] : cards} onChange={(source) => set(readSource(source))} /></Field>
                <Field label="End date (optional)"><input type="date" value={draft.endDate ?? ''} onChange={(event) => set({ endDate: event.target.value || null })} /></Field>
                <Field label={isSubscription(rule) ? 'Name' : 'What’s this for? (optional)'}><input value={draft.notes ?? ''} onChange={(event) => set({ notes: event.target.value })} /></Field>
                <label className="settings-option settings-account-enabled"><input type="checkbox" checked={draft.enabled} onChange={(event) => set({ enabled: event.target.checked })} /><span>Add this every {rule.cadence === 'weekly' ? 'week' : rule.cadence === 'yearly' ? 'year' : 'month'}. Untick to pause it.</span></label>
                <p className="hint settings-account-enabled">Nothing is added after the end date. Changes apply from today on. Entries you have confirmed stay as they are.</p>
                <div className="settings-account-actions"><Button type="button" tone="ghost" onClick={() => setDraft(null)}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button></div>
              </form>
            ) : <>
              <span className="kind-icon"><Icon name={rule.kind === 'income' ? 'income' : kindIcon(rule.name)} size={18} /></span>
              <div><strong>{name}</strong><span>{[!rule.enabled ? 'Paused' : hasEnded(rule, todayIso()) ? `Ended ${formatDate(rule.endDate!)}` : repeatsOn(rule), holding !== name && holding, place, rule.enabled && !hasEnded(rule, todayIso()) && rule.endDate && `until ${formatDate(rule.endDate)}`].filter(Boolean).join(' · ')}</span></div>
              <b>{rule.kind === 'income' ? '+' : ''}{money(rule.amount)}</b>
              <Pencil label={`Edit ${name}`} onClick={() => setDraft({ ...rule })} />
              <Trash label={`Stop ${name}`} confirm={confirm === rule.id} onAsk={() => setConfirm(rule.id)} onConfirm={() => void run(() => api.removeRecurring(rule.id), `${name} will no longer repeat. Confirmed entries were kept.`)} />
            </>}
          </article>
        )
      })}
    </div>
  )
}

type NewSubscription = { name: string; amount: string; source: string; cadence: 'monthly' | 'yearly'; first: string; end: string }

function AddSubscription({ rules, accounts, cards, onChanged, onError, onInfo }: Omit<Shared, 'money'> & { rules: RecurringRule[] }) {
  const [draft, setDraft] = useState<NewSubscription | null>(null)
  const [busy, setBusy] = useState(false)
  if (!draft) return <button type="button" className="add-row" onClick={() => setDraft({ name: '', amount: '', source: '', cadence: 'monthly', first: todayIso(), end: '' })}><Icon name="plus" size={18} />Add subscription</button>
  const set = (patch: Partial<NewSubscription>) => setDraft((current) => current && { ...current, ...patch })

  const save = async () => {
    const amount = parsePositiveAmount(draft.amount)
    const name = draft.name.trim()
    if (!name) return onError('Enter the name of the subscription.')
    if (rules.some((rule) => isSubscription(rule) && !hasEnded(rule, todayIso()) && (rule.notes ?? '').trim().toLowerCase() === name.toLowerCase())) return onError(`You already have ${name} in your subscriptions.`)
    if (!amount) return onError('Enter an amount greater than zero.')
    if (!draft.source) return onError('Choose the card or account it is paid from.')
    if (!draft.first) return onError('Enter the next payment date.')
    if (draft.end && draft.end < draft.first) return onError('Choose an end date after the next payment.')
    setBusy(true)
    onError('')
    try {
      await api.addRepeating({ type: SUBSCRIPTION, notes: name, amount, cadence: draft.cadence, firstPayment: draft.first, endDate: draft.end, ...readSource(draft.source) })
      setDraft(null)
      onInfo('Subscription added. Each payment will wait for you to confirm it on the Ledger screen.')
      await onChanged()
    } catch (err) {
      onError(plainError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="settings-loan-form" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <Field label="Name"><input placeholder="e.g. Netflix" value={draft.name} onChange={(event) => set({ name: event.target.value })} /></Field>
      <Field label="Amount"><input inputMode="decimal" placeholder="e.g. 649" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /></Field>
      <Field label="Paid from"><SourceSelect value={draft.source} accounts={accounts} cards={cards} onChange={(source) => set({ source })} /></Field>
      <Field label="Repeats"><select value={draft.cadence} onChange={(event) => set({ cadence: event.target.value as NewSubscription['cadence'] })}><option value="monthly">Every month</option><option value="yearly">Every year</option></select></Field>
      <Field label="Next payment"><input type="date" value={draft.first} onChange={(event) => set({ first: event.target.value })} /></Field>
      <Field label="End date (optional)"><input type="date" value={draft.end} onChange={(event) => set({ end: event.target.value })} /></Field>
      <p className="hint">Nothing is added after the end date.</p>
      <div className="row-actions">
        <Button type="button" tone="ghost" onClick={() => setDraft(null)}>Cancel</Button>
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save subscription'}</Button>
      </div>
    </form>
  )
}

/** Rent, salary, subscriptions and whatever else repeats. Investments and loans are set up with their own kind. */
export function RecurringPanel({ rules: all, ...shared }: Shared & { rules: RecurringRule[] }) {
  const rules = all.filter((rule) => !isInvestmentRule(rule))
  const active = rules.filter((rule) => rule.enabled && !hasEnded(rule, todayIso())).length
  return (
    <details className="panel settings-card settings-disclosure" id="settings-recurring">
      <summary><SectionIcon name="repeat" /><span><strong>Recurring entries</strong><small>{rules.length === 0 ? 'Rent, salary, subscriptions and other monthly entries' : `${active} active${rules.length > active ? ` · ${rules.length - active} paused or ended` : ''}`}</small></span></summary>
      <div className="settings-disclosure-content">
        <p>Add subscriptions here. For rent, salary or anything else, make an entry on the Ledger screen and tick “Repeat every month”. SIPs and other investment payments are set in each investment, on the <a href="#/investments">Investments</a> screen.</p>
        <RuleCards rules={rules} {...shared} />
        <AddSubscription rules={rules} {...shared} />
      </div>
    </details>
  )
}
