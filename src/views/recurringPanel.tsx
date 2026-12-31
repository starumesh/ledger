import { useEffect, useState } from 'react'
import { Button, Field } from '../components/ui'
import { Icon, kindIcon } from '../components/icons'
import { withDigits } from '../domain/lastFour'
import { investmentKindOf, type Investment } from '../domain/investments'
import { EXPENSE_KINDS } from '../domain/ledger'
import { SUBSCRIPTION, changedSchedule, everyLabel, hasEnded, isInvestmentRule, isSubscription, repeatsOn, scheduleError, startSchedule, type Cadence, type RecurringRule, type ScheduleDraft } from '../domain/recurring'
import { formatDate, parsePositiveAmount, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import type { Account, CardRow } from '../services/repository'
import * as api from '../services/repository'
import { RepeatsField, ScheduleFields } from './scheduleFields'
import { Pencil, SectionIcon, Trash } from './settings'

type Shared = {
  /** Who the person shares with in Family, if anyone. */
  partner?: string
  accounts: Account[]
  cards: CardRow[]
  /** Whether entries can also repeat every 3, 6 or 12 months. */
  canChoose: boolean
  money: (value: string) => string
  /** Called after a change is saved. */
  onChanged: () => Promise<void>
  onError: (message: string) => void
  onInfo: (message: string) => void
}

/** An account or a card in one choice, such as "card:<id>". */
const sourceOf = (rule: Pick<RecurringRule, 'accountId' | 'cardId'>) => rule.cardId ? `card:${rule.cardId}` : rule.accountId ? `account:${rule.accountId}` : ''
export const readSource = (source: string) => ({ cardId: source.startsWith('card:') ? source.slice(5) : null, accountId: source.startsWith('account:') ? source.slice(8) : null })

export function SourceSelect({ value, accounts, cards, label, empty = 'Choose', onChange }: { value: string; /** Shown while nothing is chosen. */ empty?: string; /** Only where no label is beside it. */ label?: string; accounts: Account[]; cards: CardRow[]; onChange: (value: string) => void }) {
  const open = accounts.filter((account) => account.enabled || value === `account:${account.id}`)
  const usable = cards.filter((card) => card.enabled || value === `card:${card.id}`)
  return (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{empty}</option>
      {usable.length > 0 && <optgroup label="Cards">{usable.map((card) => <option key={card.id} value={`card:${card.id}`}>{withDigits(card)}</option>)}</optgroup>}
      {open.length > 0 && <optgroup label="Accounts">{open.map((account) => <option key={account.id} value={`account:${account.id}`}>{withDigits(account)}</option>)}</optgroup>}
    </select>
  )
}

/** For one that is not always paid from the same place, or by the same person. */
const LATER = 'Choose when confirming'

/** Things that repeat, each with its own form to change, pause or stop it. */
export function RuleCards({ rules, holdings = [], withHolding = false, accounts, cards, canChoose, partner, money, onChanged, onError, onInfo }: Shared & {
  rules: RecurringRule[]
  holdings?: Investment[]
  /** Lets the person choose the investment the money goes to. */
  withHolding?: boolean
}) {
  const [draft, setDraft] = useState<(RecurringRule & { schedule: ScheduleDraft }) | null>(null)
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
  const save = (rule: RecurringRule, changed: ScheduleDraft) => {
    const amount = parsePositiveAmount(rule.amount)
    if (!amount) return onError('Enter an amount greater than zero.')
    const problem = scheduleError(changed, todayIso())
    if (problem) return onError(problem)
    const schedule = changedSchedule(rule, changed, todayIso())
    if (rule.endDate && schedule.next && rule.endDate < schedule.next) return onError('Choose an end date after the next payment.')
    const before = rules.find((item) => item.id === rule.id)?.startsPrivate
    void run(async () => {
      // First, because saving the rest adds what waits again.
      if (rule.startsPrivate !== undefined && rule.startsPrivate !== before) await api.startPrivate(rule.id, rule.startsPrivate)
      await api.changeRecurring({ ...rule, ...schedule, amount })
    }, 'Changes saved.')
  }

  return (
    <div className="settings-record-grid">
      {rules.map((rule) => {
        const name = rule.notes || (withHolding && holdings.find((holding) => holding.id === rule.investmentId)?.name) || rule.name
        const source = cards.find((card) => card.id === rule.cardId) ?? accounts.find((account) => account.id === rule.accountId)
        const place = source && withDigits(source)
        const holding = holdings.find((item) => item.id === rule.investmentId)?.name
        const editing = draft?.id === rule.id
        const set = (patch: Partial<RecurringRule & { schedule: ScheduleDraft }>) => setDraft((current) => current && { ...current, ...patch })
        return (
          <article key={rule.id} className={`settings-record${editing ? ' is-editing' : ''}${rule.enabled ? '' : ' is-archived'}`}>
            {editing ? (
              <form className="settings-account-editor" onSubmit={(event) => { event.preventDefault(); save(draft, draft.schedule) }}>
                {withHolding && <Field label="Investment"><select value={draft.investmentId ?? ''} onChange={(event) => set({ investmentId: event.target.value || null })}><option value="">Not linked</option>{holdings.filter((holding) => holding.id === rule.investmentId || (holding.enabled && holding.kind === (investmentKindOf(rule.name) ?? holding.kind))).map((holding) => <option key={holding.id} value={holding.id}>{holding.name}</option>)}</select></Field>}
                <Field label="Amount"><input inputMode="decimal" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /></Field>
                <ScheduleFields draft={draft.schedule} weekly={rule.cadence === 'weekly'} canChoose={canChoose} onChange={(patch) => set({ schedule: { ...draft.schedule, ...patch } })} />
                <Field label={rule.kind === 'income' ? 'Paid into' : 'Paid from'}><SourceSelect value={sourceOf(draft)} empty={LATER} accounts={accounts} cards={rule.kind === 'income' ? [] : cards} onChange={(source) => set(readSource(source))} /></Field>
                <Field label="End date (optional)"><input type="date" value={draft.endDate ?? ''} onChange={(event) => set({ endDate: event.target.value || null })} /></Field>
                <Field label={isSubscription(rule) ? 'Name' : 'What’s this for? (optional)'}><input value={draft.notes ?? ''} onChange={(event) => set({ notes: event.target.value })} /></Field>
                <label className="settings-option settings-account-enabled"><input type="checkbox" checked={draft.enabled} onChange={(event) => set({ enabled: event.target.checked })} /><span>Add this {everyLabel(draft.schedule.cadence).toLowerCase()}. Untick to pause it.</span></label>
                {draft.startsPrivate !== undefined && (partner || rule.startsPrivate) && <label className="settings-option settings-account-enabled"><input type="checkbox" checked={draft.startsPrivate} onChange={(event) => set({ startsPrivate: event.target.checked })} /><span>Keep new ones private {partner ? `from ${partner}` : 'in Family'}. Each entry has its own lock on the Ledger screen.</span></label>}
                <p className="hint settings-account-enabled">Nothing is added after the end date. Changes apply from today on. Entries you have confirmed stay as they are.</p>
                <div className="settings-account-actions"><Button type="button" tone="ghost" onClick={() => setDraft(null)}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button></div>
              </form>
            ) : <>
              <span className="kind-icon"><Icon name={rule.kind === 'income' ? 'income' : kindIcon(rule.name)} size={18} /></span>
              <div><strong>{name}</strong><span>{[!rule.enabled ? 'Paused' : hasEnded(rule, todayIso()) ? `Ended ${formatDate(rule.endDate!)}` : repeatsOn(rule), holding !== name && holding, place ?? 'Account chosen each time', rule.enabled && !hasEnded(rule, todayIso()) && rule.endDate && `until ${formatDate(rule.endDate)}`, rule.startsPrivate && 'New ones are private'].filter(Boolean).join(' · ')}</span></div>
              <b>{rule.kind === 'income' ? '+' : ''}{money(rule.amount)}</b>
              <Pencil label={`Edit ${name}`} onClick={() => setDraft({ ...rule, schedule: startSchedule(rule, todayIso()) })} />
              <Trash label={`Stop ${name}`} confirm={confirm === rule.id} onAsk={() => setConfirm(rule.id)} onConfirm={() => void run(() => api.removeRecurring(rule.id), `${name} will no longer repeat. Confirmed entries were kept.`)} />
            </>}
          </article>
        )
      })}
    </div>
  )
}

type NewPayment = { type: string; name: string; amount: string; source: string; cadence: Cadence; first: string; end: string }

function AddPayment({ rules, accounts, cards, canChoose, onChanged, onError, onInfo }: Omit<Shared, 'money'> & { rules: RecurringRule[] }) {
  const [draft, setDraft] = useState<NewPayment | null>(null)
  const [busy, setBusy] = useState(false)
  if (!draft) return <button type="button" className="add-row" onClick={() => setDraft({ type: SUBSCRIPTION, name: '', amount: '', source: '', cadence: 'monthly', first: todayIso(), end: '' })}><Icon name="plus" size={18} />Add recurring payment</button>
  const set = (patch: Partial<NewPayment>) => setDraft((current) => current && { ...current, ...patch })

  const save = async () => {
    const amount = parsePositiveAmount(draft.amount)
    const name = draft.name.trim()
    const plain = (text: string | null) => (text ?? '').trim().toLowerCase()
    if (!name && draft.type === SUBSCRIPTION) return onError('Enter the name of the subscription.')
    if (rules.some((rule) => plain(rule.name) === plain(draft.type) && !hasEnded(rule, todayIso()) && plain(rule.notes) === plain(name))) return onError(`${name || draft.type} already repeats. Edit it above, or use a different name.`)
    if (!amount) return onError('Enter an amount greater than zero.')
    if (!draft.first) return onError('Enter the next payment date.')
    if (draft.end && draft.end < draft.first) return onError('Choose an end date after the next payment.')
    setBusy(true)
    onError('')
    try {
      await api.addRepeating({ type: draft.type, notes: name, amount, cadence: draft.cadence, firstPayment: draft.first, endDate: draft.end, ...readSource(draft.source) })
      setDraft(null)
      onInfo(`${name || draft.type} added. Each payment will wait for you to confirm it on the Ledger screen.`)
      await onChanged()
    } catch (err) {
      onError(plainError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="settings-loan-form" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <Field label="Type"><select value={draft.type} onChange={(event) => set({ type: event.target.value })}>{EXPENSE_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}</select></Field>
      <Field label={draft.type === SUBSCRIPTION ? 'Name' : 'Name (optional)'}><input placeholder={draft.type === 'Insurance' ? 'e.g. Term insurance' : draft.type === SUBSCRIPTION ? 'e.g. Netflix' : ''} value={draft.name} onChange={(event) => set({ name: event.target.value })} /></Field>
      <Field label="Amount"><input inputMode="decimal" placeholder="e.g. 649" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /></Field>
      <Field label="Paid from"><SourceSelect value={draft.source} empty={LATER} accounts={accounts} cards={cards} onChange={(source) => set({ source })} /></Field>
      {canChoose && <RepeatsField value={draft.cadence} onChange={(cadence) => set({ cadence })} />}
      <Field label="Next payment"><input type="date" value={draft.first} onChange={(event) => set({ first: event.target.value })} /></Field>
      <Field label="End date (optional)"><input type="date" value={draft.end} onChange={(event) => set({ end: event.target.value })} /></Field>
      <p className="hint">Nothing is added after the end date.</p>
      <div className="row-actions">
        <Button type="button" tone="ghost" onClick={() => setDraft(null)}>Cancel</Button>
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save payment'}</Button>
      </div>
    </form>
  )
}

/** Rent, salary, subscriptions and whatever else repeats. Investments and loans are set up with their own kind. */
export function RecurringPanel({ rules: all, ...shared }: Omit<Shared, 'canChoose'> & { rules: RecurringRule[] }) {
  const [canChoose, setCanChoose] = useState(false)
  useEffect(() => { void api.canChooseFrequency().then(setCanChoose) }, [])
  const rules = all.filter((rule) => !isInvestmentRule(rule) && !rule.emi)
  const active = rules.filter((rule) => rule.enabled && !hasEnded(rule, todayIso())).length
  return (
    <details className="panel settings-card settings-disclosure" id="settings-recurring">
      <summary><SectionIcon name="repeat" /><span><strong>Recurring entries</strong><small>{rules.length === 0 ? 'Rent, salary, insurance, subscriptions and more' : `${active} active${rules.length > active ? ` · ${rules.length - active} paused or ended` : ''}`}</small></span></summary>
      <div className="settings-disclosure-content">
        <p>Add insurance, subscriptions and other payments here. For salary, or an entry you already have, open it on the Ledger screen and tick “Repeat this entry”. SIPs and other investment payments are set in each investment, on the <a href="#/investments">Investments</a> screen.</p>
        <RuleCards rules={rules} canChoose={canChoose} {...shared} />
        <AddPayment rules={rules} canChoose={canChoose} {...shared} />
      </div>
    </details>
  )
}
