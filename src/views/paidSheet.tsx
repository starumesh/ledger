import { useEffect, useState } from 'react'
import { Button, Field, FormError } from '../components/ui'
import { Icon } from '../components/icons'
import { leaveRef } from '../components/leaving'
import { withDigits } from '../domain/lastFour'
import type { WaitingEntry } from '../domain/recurring'
import { plainError } from '../services/errors'
import type { Account, CardRow } from '../services/repository'

/** An account or a card that something can be paid from. The id is that of the share when it is the other person's. */
export type Source = { id: string; name: string; isCard: boolean }

/** How an entry was paid or received. A null source is the account or card it was set up with. */
export type Paid = { byMe: boolean; source: Source | null }

export const ownSources = (accounts: Account[], cards: CardRow[]): Source[] => [
  ...accounts.filter((account) => account.enabled).map((account) => ({ id: account.id, name: withDigits(account), isCard: false })),
  ...cards.filter((card) => card.enabled).map((card) => ({ id: card.id, name: withDigits(card), isCard: true })),
]

/** Asks who paid a repeating entry and from what, before it is confirmed. */
export function PaidSheet({ entry, mine, usual, sources, partner, money, onSave, onClose }: {
  entry: WaitingEntry
  /** Whether it is in the person's own ledger. */
  mine: boolean
  /** What it was set up with. Null when that is still to be chosen. */
  usual: string | null
  sources: Source[]
  /** The other person in Family, with what they share. Leave out to ask only for the account or card. */
  partner?: { name: string; sources: Source[] }
  money: (value: string) => string
  onSave: (paid: Paid) => Promise<void>
  onClose: () => void
}) {
  const isIncome = entry.table === 'income'
  const [byMe, setByMe] = useState(mine)
  const [chosen, setChosen] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const name = entry.notes || entry.type
  const isOwner = byMe === mine
  const options = (byMe ? sources : partner?.sources ?? []).filter((source) => !isIncome || !source.isCard)
  const standard = isOwner ? usual : null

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
    const source = options.find((item) => item.id === chosen) ?? null
    if (!source && !standard) return setError(isIncome ? 'Choose the account it reached.' : 'Choose the account or card it was paid from.')
    setBusy(true)
    setError('')
    try {
      await onSave({ byMe, source })
    } catch (err) {
      setError(plainError(err, 'This could not be confirmed.'))
      setBusy(false)
    }
  }

  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={`Confirm ${name}`} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>Confirm {name}</h2><p>{money(entry.amount)}. This is for this time only. The next one is as it was set up.</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form className="entry-form" onSubmit={(event) => { event.preventDefault(); if (!busy) void save() }}>
          <FormError errors={error ? [error] : []} />
          <div className="entry-primary-grid">
            {partner && !isIncome && <Field label="Who paid"><select value={byMe ? 'me' : 'them'} onChange={(event) => { setByMe(event.target.value === 'me'); setChosen('') }}><option value="me">You</option><option value="them">{partner.name}</option></select></Field>}
            <Field label={isIncome ? 'Paid into' : 'Paid from'}><select value={chosen} onChange={(event) => setChosen(event.target.value)}>
              <option value="">{standard ?? 'Choose'}</option>
              {group('Accounts', false)}
              {group('Cards', true)}
            </select></Field>
          </div>
          {!isOwner && partner && <p className="hint">{byMe
            ? `It moves to your ledger for this time, and your account or card is charged. ${partner.name}’s is not.`
            : options.length > 0 ? `It moves to ${partner.name}’s ledger for this time, and their account or card is charged. Yours is not.` : `${partner.name} shares no account or card that you can choose. Ask ${partner.name} to confirm it.`}</p>}
          <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Confirm'}</Button></div>
        </form>
      </div>
    </div>
  )
}
