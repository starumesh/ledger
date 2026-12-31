import { useEffect, useState } from 'react'
import { Button, Field, FormError } from '../components/ui'
import { Icon } from '../components/icons'
import { leaveRef } from '../components/leaving'
import { EXPENSE_KINDS } from '../domain/ledger'
import { formatDate, parsePositiveAmount } from '../lib/format'
import { AppError, plainError } from '../services/errors'

const INCOME_TYPES = ['Salary', 'Refund', 'Income']

export type SharedDraft = { income: boolean; type: string; note: string; amount: string; on: string }

/** The short form for what goes to the other person's side: an entry in their account or card, or an amount towards something. */
export function SharedSheet({ title, hint, entry, start, first, last, currency, submit = 'Add', onSave, onClose }: {
  title: string
  hint: string
  /** What kind of entry it is. Leave out when only an amount is asked for. */
  entry?: { income: 'choose' | 'no' | 'fixed' }
  start: SharedDraft
  first?: string
  last: string
  currency: string
  submit?: string
  onSave: (draft: SharedDraft) => Promise<void>
  onClose: () => void
}) {
  const [draft, setDraft] = useState(start)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const types = draft.income ? INCOME_TYPES : EXPENSE_KINDS

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const save = async () => {
    const amount = parsePositiveAmount(draft.amount)
    if (!amount) throw new AppError('Enter an amount.')
    if (!draft.on || draft.on > last || (first && draft.on < first)) throw new AppError(first ? `Choose a date from ${formatDate(first)} to ${formatDate(last)}.` : `Choose a date up to ${formatDate(last)}.`)
    await onSave({ ...draft, amount })
  }

  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>{title}</h2><p>{hint}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form className="entry-form" onSubmit={(event) => {
          event.preventDefault()
          if (busy) return
          setBusy(true)
          setError('')
          save().catch((err) => { setError(plainError(err, 'This could not be saved.')); setBusy(false) })
        }}>
          <FormError errors={error ? [error] : []} />
          <div className="entry-primary-grid">
            {entry?.income === 'choose' && <Field label="Money"><select value={draft.income ? 'in' : 'out'} onChange={(event) => { const income = event.target.value === 'in'; setDraft({ ...draft, income, type: income ? INCOME_TYPES[0] : 'Groceries' }) }}><option value="out">Money out</option><option value="in">Money in</option></select></Field>}
            {entry && <Field label="Type"><select value={draft.type} onChange={(event) => setDraft({ ...draft, type: event.target.value })}>{[...new Set([...types, draft.type])].map((kind) => <option key={kind}>{kind}</option>)}</select></Field>}
            <Field label="Amount"><div className="amount-input"><i aria-hidden="true">{currency === 'INR' ? '₹' : currency}</i><input inputMode="decimal" value={draft.amount} autoFocus onChange={(event) => setDraft({ ...draft, amount: event.target.value })} /></div></Field>
            <Field label="Date"><input type="date" min={first} max={last} value={draft.on} onChange={(event) => setDraft({ ...draft, on: event.target.value })} /></Field>
            <Field label="Note (optional)"><input value={draft.note} maxLength={200} onChange={(event) => setDraft({ ...draft, note: event.target.value })} /></Field>
          </div>
          <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : submit}</Button></div>
        </form>
      </div>
    </div>
  )
}
