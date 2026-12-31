import { useEffect, useState } from 'react'
import { Button, Field, FormError } from '../components/ui'
import { Icon } from '../components/icons'
import { leaveRef } from '../components/leaving'
import { withDigits } from '../domain/lastFour'
import type { WaitingEntry } from '../domain/recurring'
import { plainError } from '../services/errors'
import type { Account, CardRow } from '../services/repository'

/** An account or a card of the person. */
export type Source = { id: string; name: string; isCard: boolean }

/** What is to be paid or confirmed. `mine` is false for one of the other person in Family. */
export type Payable = { entry: WaitingEntry; mine: boolean }

export const ownSources = (accounts: Account[], cards: CardRow[]): Source[] => [
  ...accounts.filter((account) => account.enabled).map((account) => ({ id: account.id, name: withDigits(account), isCard: false })),
  ...cards.filter((card) => card.enabled).map((card) => ({ id: card.id, name: withDigits(card), isCard: true })),
]

/** Asks which account or card of the person something was paid from. Nobody can use one of the other person. */
export function PaidSheet({ item: { entry, mine }, usual, sources, partner, waiting, money, onSave, onClose }: {
  item: Payable
  /** The name of what it was set up with. Null when that is still to be chosen, and for the other person's. */
  usual: string | null
  sources: Source[]
  /** The name of the other person in Family. */
  partner?: string
  /** True for something under To confirm, and false for a bill that is still to pay. */
  waiting: boolean
  money: (value: string) => string
  /** Null for what it was set up with. */
  onSave: (source: Source | null) => Promise<void>
  onClose: () => void
}) {
  const isIncome = entry.table === 'income'
  const [chosen, setChosen] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const title = `${waiting ? 'Confirm' : 'Pay'} ${entry.notes || entry.type}`
  const options = sources.filter((source) => !isIncome || !source.isCard)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const group = (label: string, isCard: boolean) => {
    const inGroup = options.filter((source) => source.isCard === isCard)
    return inGroup.length > 0 && <optgroup label={label}>{inGroup.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}</optgroup>
  }
  const save = async () => {
    const source = options.find((option) => option.id === chosen) ?? null
    if (!source && !usual) return setError(isIncome ? 'Choose the account it reached.' : 'Choose the account or card it was paid from.')
    setBusy(true)
    setError('')
    try {
      await onSave(source)
    } catch (err) {
      setError(plainError(err, 'This could not be saved.'))
      setBusy(false)
    }
  }

  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>{title}</h2><p>{money(entry.amount)}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form className="entry-form" onSubmit={(event) => { event.preventDefault(); if (!busy) void save() }}>
          <FormError errors={error ? [error] : []} />
          <Field label={isIncome ? 'Paid into your account' : 'Paid from your account or card'}><select value={chosen} autoFocus onChange={(event) => setChosen(event.target.value)}>
            <option value="">{usual ?? 'Choose'}</option>
            {group('Accounts', false)}
            {group('Cards', true)}
          </select></Field>
          <p className="hint">{mine ? 'This is for this time only. The next one is as it was set up.' : `It moves to your ledger${waiting ? ' for this time' : ''}, and nothing of ${partner}’s is charged. Deleting it there gives it back.`}</p>
          <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : waiting ? 'Confirm' : 'Mark as paid'}</Button></div>
        </form>
      </div>
    </div>
  )
}
