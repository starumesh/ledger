import { useEffect, useRef, useState } from 'react'
import { Button, Field, FormError } from '../components/ui'
import { Icon } from '../components/icons'
import { withDigits } from '../domain/lastFour'
import { guideFor, type GuideId } from '../domain/guide'
import { INVESTMENT_KINDS, NAMED_SECTIONS, sameHolding, type HoldingFigures, type Investment, type InvestmentEntry, type InvestmentField, type InvestmentKind } from '../domain/investments'
import { formatPaise } from '../domain/money'
import type { Pot } from '../domain/pots'
import { nextOnDay, type RecurringRule } from '../domain/recurring'
import { formatDate, parseNonNegativeAmount, todayIso } from '../lib/format'
import type { Account, CardRow } from '../services/repository'
import * as api from '../services/repository'
import { PaymentFields, monthlyAmountOf, paymentErrors, savePayments, startPayments } from './investmentPayments'
import { leaveRef } from '../components/leaving'

const FIELD_ORDER: InvestmentField[] = ['institution', 'monthlyAmount', 'units', 'annualRate', 'startedOn', 'maturesOn', 'maturityAmount']
const FIELD_INPUT: Record<InvestmentField, 'text' | 'amount' | 'number' | 'date'> = { institution: 'text', monthlyAmount: 'amount', units: 'number', annualRate: 'number', startedOn: 'date', maturesOn: 'date', maturityAmount: 'amount' }

type Draft = Omit<Investment, 'id' | 'valuedAt' | 'currentValue'> & { currentValue: string }

const tidy = (text: string) => text.replace(/[,\s₹%]/g, '')

function startDraft(kind: InvestmentKind, section: string, editing: { investment: Investment; figures: HoldingFigures } | null): Draft {
  if (!editing) return { kind, section, name: '', institution: '', invested: '', currentValue: '', valuedOn: todayIso(), units: '', annualRate: '', monthlyAmount: '', startedOn: '', maturesOn: '', maturityAmount: '', notes: '', enabled: true }
  const { investment, figures } = editing
  // The form shows what the holding stands at now, with later entries included.
  return { ...investment, invested: formatPaise(figures.invested), currentValue: figures.valued ? formatPaise(figures.value) : '' }
}

/** What to save, or the first things to put right. */
function readDraft(draft: Draft, editing: Investment | null, figuresTouched: boolean): { input: Parameters<typeof api.saveInvestment>[0] } | { errors: string[] } {
  const kind = INVESTMENT_KINDS.find((item) => item.id === draft.kind)!
  const errors: string[] = []
  const amount = (value: string, label: string) => {
    const parsed = parseNonNegativeAmount(tidy(value))
    if (parsed === null) errors.push(`Enter a valid amount for ${label.toLowerCase()}.`)
    return parsed ?? ''
  }
  if (!draft.name.trim()) errors.push(`Enter the ${kind.nameLabel.toLowerCase()}.`)
  if (!tidy(draft.invested)) errors.push(`Enter the ${kind.investedLabel.toLowerCase()}. Use 0 if nothing is paid in yet.`)
  const invested = tidy(draft.invested) ? amount(draft.invested, kind.investedLabel) : ''
  const currentValue = tidy(draft.currentValue) ? amount(draft.currentValue, 'value') : null
  if (!draft.valuedOn) errors.push('Enter the date of these figures.')
  else if (draft.valuedOn > todayIso()) errors.push('The date of these figures cannot be in the future.')
  const details: Record<InvestmentField, string> = { institution: '', units: '', monthlyAmount: '', annualRate: '', startedOn: '', maturesOn: '', maturityAmount: '' }
  for (const field of FIELD_ORDER) {
    const label = kind.fields[field]
    if (!label) continue
    const value = draft[field].trim()
    if (FIELD_INPUT[field] === 'amount') details[field] = tidy(value) ? amount(value, label) : ''
    else if (FIELD_INPUT[field] === 'number') {
      details[field] = tidy(value)
      if (details[field] && !(field === 'units' ? /^\d{1,12}(\.\d{1,8})?$/ : /^\d{1,3}(\.\d{1,4})?$/).test(details[field])) errors.push(`Enter a valid number for ${label.toLowerCase()}.`)
      else if (field === 'annualRate' && Number(details[field]) > 100) errors.push('The interest rate cannot be more than 100%.')
    } else details[field] = value
  }
  if (details.startedOn && details.maturesOn && details.maturesOn < details.startedOn) errors.push('The maturity date is before the start date.')
  if (errors.length) return { errors }
  // Untouched figures go back as they were stored. Saving the sums shown would count later entries twice.
  const figures = editing && !figuresTouched
    ? { invested: editing.invested, currentValue: editing.currentValue, valuedOn: editing.valuedOn }
    : { invested, currentValue, valuedOn: draft.valuedOn }
  return { input: { ...details, ...figures, id: editing?.id, kind: draft.kind, section: draft.section, name: draft.name, notes: draft.notes, enabled: draft.enabled } }
}

/** Where the money for a new investment stands in the ledger. The investment's own figures always include it. */
type Source = 'held' | 'entered' | 'pay'

/** Ties ledger entries to an investment that was just added, or adds the payment for it. Either way its value stays as typed. */
async function saveSource(id: string, input: { kind: InvestmentKind; name: string }, source: Source, picked: string[], pay: { amount: string; date: string; account: string }): Promise<void> {
  if (source === 'entered') for (const entry of picked) await api.linkEntry('expense', entry, id, true)
  if (source !== 'pay') return
  const type = INVESTMENT_KINDS.find((item) => item.id === input.kind)!.entry
  const category = (await api.listCategories()).find((item) => item.kind === 'expense' && item.name.trim().toLowerCase() === type.toLowerCase())
  await api.saveExpense({ name: type, categoryId: category?.id ?? null, accountId: pay.account, cardId: null, amount: pay.amount, paymentMethod: 'bank', billingDate: pay.date, dueDate: pay.date, notes: input.name.trim(), investmentId: id, investmentIncluded: true, paid: { on: pay.date, accountId: pay.account } })
}

export function InvestmentSheet({ kind, section, pot, covered, onGuide, editing, linkedCount, rules, entries, holdings, accounts, cards, canChoose, money, onClose, onSaved }: {
  kind: InvestmentKind
  /** The section name to start with, for kind 'other'. */
  section: string
  /** The pot that a new investment will count towards. */
  pot: Pot | null
  /** True while the guide lies over the form, which then leaves the keyboard to it. */
  covered: boolean
  onGuide: (id: GuideId) => void
  editing: { investment: Investment; figures: HoldingFigures } | null
  linkedCount: number
  /** What repeats for this investment. Null when repeating payments are not available. */
  rules: RecurringRule[] | null
  /** Paid ledger entries that are not linked to an investment yet. */
  entries: InvestmentEntry[]
  holdings: Investment[]
  accounts: Account[]
  cards: CardRow[]
  /** Whether payments can also repeat every 3, 6 or 12 months. */
  canChoose: boolean
  money: (value: string) => string
  onClose: () => void
  /** `problem` is true when the investment was saved but its ledger entry or monthly payment was not. */
  onSaved: (message: string, problem?: boolean) => void
}) {
  const [draft, setDraft] = useState(() => startDraft(kind, section, editing))
  /** True when the section name is the person's own, so that typing a ready-made name does not hide the box. */
  const [ownSection, setOwnSection] = useState(() => !NAMED_SECTIONS.includes(draft.section))
  const [payments, setPayments] = useState(() => startPayments(rules ?? [], editing?.investment.monthlyAmount ?? '', accounts))
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const [touched, setTouched] = useState({ figures: false, date: false })
  const [answer, setAnswer] = useState<Source | ''>('')
  const [ticked, setTicked] = useState<string[] | null>(null)
  const [pay, setPay] = useState({ amount: '', date: todayIso(), account: accounts[0]?.id ?? '' })
  const form = useRef<HTMLFormElement>(null)
  const chosen = INVESTMENT_KINDS.find((item) => item.id === draft.kind)!
  const about = guideFor(draft)
  const matching = editing ? [] : entries.filter((entry) => entry.section === draft.kind)
  const invested = Number(tidy(draft.invested)) || 0
  // One entry for the whole amount is almost certainly this investment, so it is suggested until the person answers.
  const exact = invested > 0 ? matching.filter((entry) => Number(entry.amount) === invested) : []
  const source: Source = answer === 'entered' && !matching.length ? 'held' : answer || (exact.length === 1 ? 'entered' : 'held')
  const picked = (ticked ?? (exact.length === 1 ? [exact[0].id] : [])).filter((id) => matching.some((entry) => entry.id === id))
  // A payment recorded with a new investment is this month's, so the monthly one starts after it.
  const paidOn = source === 'pay' ? pay.date : source === 'entered' ? matching.filter((entry) => picked.includes(entry.id)).map((entry) => entry.date).sort().at(-1) ?? '' : ''
  const thisMonth = todayIso().slice(0, 7)
  const payFrom = [todayIso(), draft.startedOn, paidOn.slice(0, 7) === thisMonth ? nextOnDay(1, `${thisMonth}-02`) : ''].sort().at(-1)!
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }))
  const setFigure = (patch: Partial<Draft>) => {
    // A figure typed now is as on today, unless a date has been chosen for it.
    set({ ...patch, ...(touched.date ? {} : { valuedOn: todayIso() }) })
    setTouched((current) => ({ ...current, figures: true }))
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !covered) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, covered])
  useEffect(() => { if (errors.length) form.current?.scrollTo({ top: 0 }) }, [errors])

  const run = async (action: () => Promise<unknown>, message: string, failure: string) => {
    setBusy(true)
    setErrors([])
    try {
      await action()
      onSaved(message)
    } catch (err) {
      console.error(failure, err)
      setErrors([failure])
      setBusy(false)
    }
  }

  const update = async (input: Parameters<typeof api.saveInvestment>[0], failure: string) => {
    setBusy(true)
    setErrors([])
    const name = draft.name.trim()
    let id: string
    try {
      id = await api.saveInvestment(input)
    } catch (err) {
      console.error(failure, err)
      setErrors([failure])
      return setBusy(false)
    }
    try {
      if (rules) await savePayments({ ...input, id }, payments, payFrom)
      onSaved(`${name} updated.`)
    } catch (err) {
      console.error('Saving the payments of an investment failed', err)
      onSaved(`${name} was updated, but its repeating payment was not fully saved. Open it again to check.`, true)
    }
  }

  /** Its payments stop first, so that nothing keeps being added for an investment that is gone. */
  const remove = async (id: string) => {
    for (const rule of rules ?? []) await api.removeRecurring(rule.id)
    await api.deleteInvestment(id)
  }

  const add = async (input: Parameters<typeof api.saveInvestment>[0], payment: typeof pay, failure: string) => {
    setBusy(true)
    setErrors([])
    const name = draft.name.trim()
    let id: string
    try {
      id = await api.saveInvestment(input)
    } catch (err) {
      console.error(failure, err)
      setErrors([failure])
      return setBusy(false)
    }
    // The investment is saved by now, so trying the whole form again would add it twice.
    try {
      await saveSource(id, input, source, picked, payment)
    } catch (err) {
      console.error('Saving the ledger side of an investment failed', err)
      return onSaved(source === 'pay' ? `${name} was added, but its payment was not fully saved. Check it in the Ledger.` : `${name} was added, but its ledger entries were not all linked. Link them under From your ledger.`, true)
    }
    try {
      if (pot) await api.linkInvestmentsToPot([id], pot.id)
    } catch (err) {
      console.error('Linking a new investment to its pot failed', err)
      return onSaved(`${name} was added, but it is not linked to ${pot?.name} yet. Use Link investments on the pot${rules ? ', and check its repeating payment' : ''}.`, true)
    }
    try {
      if (rules) await savePayments({ ...input, id }, payments, payFrom)
      onSaved(source === 'pay' ? `${name} added, and its payment is in your ledger.` : `${name} added.`)
    } catch (err) {
      console.error('Saving the payments of an investment failed', err)
      onSaved(`${name} was added, but its repeating payment was not fully saved. Open it again to check.`, true)
    }
  }

  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={editing ? 'Edit investment' : 'Add investment'} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>{editing ? 'Edit investment' : 'Add investment'}</h2><p>{editing ? 'Update its value, or any of its details.' : pot ? `It will count towards your ${pot.name} pot.` : 'Something you already hold, or are starting now.'}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form ref={form} className="entry-form" onSubmit={(event) => {
          event.preventDefault()
          if (busy) return
          const read = readDraft(draft, editing?.investment ?? null, touched.figures)
          const paymentProblems = rules && draft.enabled ? paymentErrors(payments, draft.maturesOn, payFrom) : []
          if ('errors' in read) return setErrors([...read.errors, ...paymentProblems])
          if (paymentProblems.length) return setErrors(paymentProblems)
          if (rules) read.input.monthlyAmount = monthlyAmountOf(payments)
          const failure = 'This investment could not be saved. Check your connection and try again.'
          if (editing) return void update(read.input, failure)
          const paid = parseNonNegativeAmount(tidy(pay.amount || draft.invested))
          const problems = [
            sameHolding(holdings, draft.kind, draft.name) && `You already have ${draft.name.trim()} in this section. Edit that one, or use a different name.`,
            source === 'entered' && !picked.length && 'Tick the ledger entries that paid for this, or choose another answer.',
            source === 'pay' && !(Number(paid) > 0) && 'Enter the amount paid.',
            source === 'pay' && (!pay.date || pay.date > todayIso()) && 'Enter the date it was paid. It cannot be in the future.',
            source === 'pay' && !pay.account && 'Add an account in Settings first, or choose another answer.',
          ].filter((item): item is string => Boolean(item))
          if (problems.length) return setErrors(problems)
          void add(read.input, { ...pay, amount: paid ?? '' }, failure)
        }}>
          <FormError errors={errors} />
          <Field label="Section"><select value={draft.kind === 'other' && !ownSection ? draft.section : draft.kind} onChange={(event) => {
            const named = NAMED_SECTIONS.includes(event.target.value)
            setOwnSection(!named)
            set(named ? { kind: 'other', section: event.target.value } : { kind: event.target.value as InvestmentKind, section: '' })
          }}>{INVESTMENT_KINDS.filter((item) => item.id !== 'other').map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}{NAMED_SECTIONS.map((name) => <option key={name}>{name}</option>)}<option value="other">Other investments</option></select></Field>
          {about && <button type="button" className="text-btn guide-about" onClick={() => onGuide(about)}><Icon name="info" size={18} />About this type</button>}
          {draft.kind === 'other' && ownSection && <Field label="Your own section name (optional)"><input placeholder="e.g. Property" value={draft.section} onChange={(event) => set({ section: event.target.value })} /></Field>}
          <Field label={chosen.nameLabel}><input placeholder={draft.kind === 'other' && !ownSection && draft.section !== 'Gold' ? 'e.g. My account' : chosen.example} value={draft.name} onChange={(event) => set({ name: event.target.value })} /></Field>
          <fieldset className="invest-figures">
            <legend>What it stands at</legend>
            <Field label={chosen.investedLabel}><input inputMode="decimal" placeholder="0.00" value={draft.invested} onChange={(event) => setFigure({ invested: event.target.value })} /></Field>
            <Field label="Value now (optional)"><input inputMode="decimal" placeholder="Same as invested" value={draft.currentValue} onChange={(event) => setFigure({ currentValue: event.target.value })} /></Field>
            <Field label="Both as on"><input type="date" max={todayIso()} value={draft.valuedOn} onChange={(event) => { set({ valuedOn: event.target.value }); setTouched({ figures: true, date: true }) }} /></Field>
            <p className="hint">{editing && editing.figures.since !== 0n && !touched.figures
              ? `Includes ${money(formatPaise(editing.figures.since))} from ledger entries since ${formatDate(editing.investment.valuedOn)}.`
              : 'Include everything up to this date. For a later payment, add it in the Ledger and it is added here for you.'}</p>
          </fieldset>
          {!editing && <fieldset className="invest-figures invest-source">
            <legend>Is this money in your ledger?</legend>
            <Field label="Ledger entry"><select value={source} onChange={(event) => setAnswer(event.target.value as Source)}>
              <option value="held">No, I already held this</option>
              <option value="pay">No, add the payment to my ledger now</option>
              {matching.length > 0 && <option value="entered">Yes, I have already entered it</option>}
            </select></Field>
            {source === 'pay' && <>
              <Field label="Amount paid"><input inputMode="decimal" placeholder={draft.invested || '0.00'} value={pay.amount} onChange={(event) => setPay({ ...pay, amount: event.target.value })} /></Field>
              <Field label="Paid on"><input type="date" max={todayIso()} value={pay.date} onChange={(event) => setPay({ ...pay, date: event.target.value })} /></Field>
              <Field label="Paid from"><select value={pay.account} onChange={(event) => setPay({ ...pay, account: event.target.value })}>{!accounts.length && <option value="">No accounts yet</option>}{accounts.map((account) => <option key={account.id} value={account.id}>{withDigits(account)}</option>)}</select></Field>
            </>}
            {source === 'entered' && <ul className="invest-picks">{matching.map((entry) => (
              <li key={entry.id}><label><input type="checkbox" checked={picked.includes(entry.id)} onChange={(event) => setTicked(event.target.checked ? [...picked, entry.id] : picked.filter((id) => id !== entry.id))} /><span>{entry.type}<small>{[formatDate(entry.date), entry.notes].filter(Boolean).join(' · ')}</small></span><b>{money(entry.amount)}</b></label></li>
            ))}</ul>}
            <p className="hint">{source === 'held' ? 'Only your Wealth changes. Your accounts and Projected closing stay as they are.'
              : source === 'pay' ? 'The payment is added to your ledger as paid, so it leaves your account. Your Wealth counts it once.'
              : 'The entries you tick are linked to this investment and are not added to its value again.'}</p>
          </fieldset>}
          {rules && draft.enabled && <PaymentFields drafts={payments} maturesOn={draft.maturesOn} from={payFrom} accounts={accounts} cards={cards} canChoose={canChoose} onChange={setPayments} />}
          <h3 className="invest-details-title">Details <span>All optional</span></h3>
          <div className="entry-secondary-grid invest-details">
            {FIELD_ORDER.map((field) => chosen.fields[field] && !(rules && field === 'monthlyAmount') && (
              <Field key={field} label={chosen.fields[field]!}>
                <input type={FIELD_INPUT[field] === 'date' ? 'date' : 'text'} inputMode={['amount', 'number'].includes(FIELD_INPUT[field]) ? 'decimal' : undefined} value={draft[field]} onChange={(event) => set({ [field]: event.target.value })} />
              </Field>
            ))}
          </div>
          <Field label="Notes"><input value={draft.notes} onChange={(event) => set({ notes: event.target.value })} /></Field>
          {editing && <label className="invest-held"><input type="checkbox" checked={draft.enabled} onChange={(event) => set({ enabled: event.target.checked })} /><span>I still hold this<small>Turn off once it has matured or been sold. It then leaves your Wealth and stays listed under Closed.{rules?.length ? ' Its payments stop being added too.' : ''}</small></span></label>}
          {asking && <p className="invest-delete-note" role="status">Delete {editing?.investment.name}? This cannot be undone.{linkedCount > 0 ? ` Its ${linkedCount} linked ${linkedCount === 1 ? 'entry stays' : 'entries stay'} in the ledger.` : ''}{rules?.length ? ' Its payments stop repeating.' : ''}</p>}
          <div className="entry-sheet-actions">
            {editing && <div className="invest-delete">{asking
              ? <button type="button" className="delete-confirm" disabled={busy} onClick={() => void run(() => remove(editing.investment.id), `${editing.investment.name} deleted.`, 'This investment could not be deleted. Check your connection and try again.')}>Yes, delete</button>
              : <button type="button" className="edit-icon" aria-label="Delete investment" title="Delete" onClick={() => setAsking(true)}><Icon name="trash" size={18} /></button>}</div>}
            <Button type="button" tone="ghost" onClick={asking ? () => setAsking(false) : onClose}>{asking ? 'Keep it' : 'Cancel'}</Button>
            <Button type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Add investment'}</Button>
          </div>
        </form>
      </div>
    </div>
  )
}
