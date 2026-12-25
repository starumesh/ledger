import { useEffect, useRef, useState } from 'react'
import { Button, Field, FormError } from '../components/ui'
import { Icon } from '../components/icons'
import { INVESTMENT_KINDS, type HoldingFigures, type Investment, type InvestmentField, type InvestmentKind } from '../domain/investments'
import { formatPaise } from '../domain/money'
import { formatDate, parseNonNegativeAmount, todayIso } from '../lib/format'
import * as api from '../services/repository'

const FIELD_ORDER: InvestmentField[] = ['institution', 'monthlyAmount', 'units', 'annualRate', 'startedOn', 'maturesOn', 'maturityAmount']
const FIELD_INPUT: Record<InvestmentField, 'text' | 'amount' | 'number' | 'date'> = { institution: 'text', monthlyAmount: 'amount', units: 'number', annualRate: 'number', startedOn: 'date', maturesOn: 'date', maturityAmount: 'amount' }

type Draft = Omit<Investment, 'id' | 'valuedAt' | 'currentValue'> & { currentValue: string }

const tidy = (text: string) => text.replace(/[,\s₹%]/g, '')

function startDraft(kind: InvestmentKind, editing: { investment: Investment; figures: HoldingFigures } | null): Draft {
  if (!editing) return { kind, section: '', name: '', institution: '', invested: '', currentValue: '', valuedOn: todayIso(), units: '', annualRate: '', monthlyAmount: '', startedOn: '', maturesOn: '', maturityAmount: '', notes: '', enabled: true }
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

export function InvestmentSheet({ kind, editing, linkedCount, money, onClose, onSaved }: {
  kind: InvestmentKind
  editing: { investment: Investment; figures: HoldingFigures } | null
  linkedCount: number
  money: (value: string) => string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [draft, setDraft] = useState(() => startDraft(kind, editing))
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const [touched, setTouched] = useState({ figures: false, date: false })
  const form = useRef<HTMLFormElement>(null)
  const chosen = INVESTMENT_KINDS.find((item) => item.id === draft.kind)!
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }))
  const setFigure = (patch: Partial<Draft>) => {
    // A figure typed now is as on today, unless a date has been chosen for it.
    set({ ...patch, ...(touched.date ? {} : { valuedOn: todayIso() }) })
    setTouched((current) => ({ ...current, figures: true }))
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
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

  return (
    <div className="sheet-back" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={editing ? 'Edit investment' : 'Add investment'} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>{editing ? 'Edit investment' : 'Add investment'}</h2><p>{editing ? 'Update its value, or any of its details.' : 'Something you already hold, or are starting now.'}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form ref={form} className="entry-form" onSubmit={(event) => {
          event.preventDefault()
          if (busy) return
          const read = readDraft(draft, editing?.investment ?? null, touched.figures)
          if ('errors' in read) return setErrors(read.errors)
          void run(() => api.saveInvestment(read.input), editing ? `${draft.name.trim()} updated.` : `${draft.name.trim()} added.`, 'This investment could not be saved. Check your connection and try again.')
        }}>
          <FormError errors={errors} />
          <Field label="Section"><select value={draft.kind} onChange={(event) => set({ kind: event.target.value as InvestmentKind })}>{INVESTMENT_KINDS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>
          {draft.kind === 'other' && <Field label="Your own section name (optional)"><input placeholder="e.g. Gold, Property, NPS" value={draft.section} onChange={(event) => set({ section: event.target.value })} /></Field>}
          <Field label={chosen.nameLabel}><input placeholder={chosen.example} value={draft.name} onChange={(event) => set({ name: event.target.value })} /></Field>
          <fieldset className="invest-figures">
            <legend>What it stands at</legend>
            <Field label={chosen.investedLabel}><input inputMode="decimal" placeholder="0.00" value={draft.invested} onChange={(event) => setFigure({ invested: event.target.value })} /></Field>
            <Field label="Value now (optional)"><input inputMode="decimal" placeholder="Same as invested" value={draft.currentValue} onChange={(event) => setFigure({ currentValue: event.target.value })} /></Field>
            <Field label="Both as on"><input type="date" max={todayIso()} value={draft.valuedOn} onChange={(event) => { set({ valuedOn: event.target.value }); setTouched({ figures: true, date: true }) }} /></Field>
            <p className="hint">{editing && editing.figures.since !== 0n && !touched.figures
              ? `Includes ${money(formatPaise(editing.figures.since))} from ledger entries since ${formatDate(editing.investment.valuedOn)}.`
              : 'Include everything up to this date. Ledger entries you link later are added for you.'}</p>
          </fieldset>
          <h3 className="invest-details-title">Details <span>All optional</span></h3>
          <div className="entry-secondary-grid invest-details">
            {FIELD_ORDER.map((field) => chosen.fields[field] && (
              <Field key={field} label={chosen.fields[field]!}>
                <input type={FIELD_INPUT[field] === 'date' ? 'date' : 'text'} inputMode={['amount', 'number'].includes(FIELD_INPUT[field]) ? 'decimal' : undefined} value={draft[field]} onChange={(event) => set({ [field]: event.target.value })} />
              </Field>
            ))}
          </div>
          <Field label="Notes"><input value={draft.notes} onChange={(event) => set({ notes: event.target.value })} /></Field>
          {editing && <label className="invest-held"><input type="checkbox" checked={draft.enabled} onChange={(event) => set({ enabled: event.target.checked })} /><span>I still hold this<small>Turn off once it has matured or been sold. It then leaves your Wealth and stays listed under Closed.</small></span></label>}
          {asking && <p className="invest-delete-note" role="status">Delete {editing?.investment.name}? This cannot be undone.{linkedCount > 0 ? ` Its ${linkedCount} linked ${linkedCount === 1 ? 'entry stays' : 'entries stay'} in the ledger.` : ''}</p>}
          <div className="entry-sheet-actions">
            {editing && <div className="invest-delete">{asking
              ? <button type="button" className="delete-confirm" disabled={busy} onClick={() => void run(() => api.deleteInvestment(editing.investment.id), `${editing.investment.name} deleted.`, 'This investment could not be deleted. Check your connection and try again.')}>Yes, delete</button>
              : <button type="button" className="edit-icon" aria-label="Delete investment" title="Delete" onClick={() => setAsking(true)}><Icon name="trash" size={18} /></button>}</div>}
            <Button type="button" tone="ghost" onClick={asking ? () => setAsking(false) : onClose}>{asking ? 'Keep it' : 'Cancel'}</Button>
            <Button type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Add investment'}</Button>
          </div>
        </form>
      </div>
    </div>
  )
}
