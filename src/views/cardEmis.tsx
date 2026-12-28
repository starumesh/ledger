import { useState } from 'react'
import { Button, Field } from '../components/ui'
import { emisAfter, emiSpan, leftAfter, suggestedLeft, type CardEmi } from '../domain/cardEmi'
import { withDigits } from '../domain/lastFour'
import { closesIn, readMonths, shortMonth } from '../domain/loanMonths'
import { formatPaise } from '../domain/money'
import { parsePositiveAmount, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import * as api from '../services/repository'
import type { CardRow } from '../services/repository'
import { Pencil, Trash } from './settings'

type Shared = { cards: CardRow[]; onChanged: (message: string) => Promise<void>; onError: (message: string) => void }

const plain = (text: string) => parsePositiveAmount(text.replace(/[,\s]/g, ''))

/** The fields of a card EMI. `emi` is left out for a new one. */
export function CardEmiForm({ emi, cards, onChanged, onError, onClose }: Shared & { emi?: CardEmi; onClose: () => void }) {
  const today = todayIso()
  const usable = cards.filter((card) => card.enabled)
  const saved = emi && { amount: emi.amount, months: emisAfter(emi, today), left: leftAfter(emi, today) }
  const [cardId, setCardId] = useState(emi?.cardId ?? (usable.length === 1 ? usable[0].id : ''))
  const [name, setName] = useState(emi?.notes ?? '')
  const [amount, setAmount] = useState(emi?.amount ?? '')
  const [months, setMonths] = useState(saved?.months ? String(saved.months) : '')
  /** Null until it is typed. Until then it follows the EMI and the months. */
  const [left, setLeft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const card = cards.find((item) => item.id === cardId)
  const count = readMonths(months)
  const monthly = plain(amount)
  const suggested = monthly && count ? suggestedLeft(monthly, count, saved) : ''

  const save = async () => {
    const outstanding = left?.trim() ? plain(left) : suggested
    if (!emi && !card) return onError('Choose the card.')
    if (!name.trim()) return onError('Enter a name, such as what you bought.')
    if (!monthly) return onError('Enter a valid monthly EMI greater than zero.')
    if (!count) return onError('Enter the months left as a whole number from 1 to 600.')
    if (!outstanding) return onError('Enter a valid outstanding amount greater than zero, or leave it blank.')
    onError('')
    setBusy(true)
    try {
      const input = { name, amount: monthly, months: count, left: outstanding }
      if (emi) await api.changeCardEmi(emi, input)
      else await api.addCardEmi({ card: card!, ...input })
      onClose()
      await onChanged(emi ? 'Card EMI updated.' : 'Card EMI added. Each one joins the card’s bill and waits for you to confirm it.')
    } catch (err) {
      onError(plainError(err))
      setBusy(false)
    }
  }

  return (
    <>
      <Field label="Card">{emi
        ? <input value={card ? withDigits(card) : ''} readOnly />
        : <select value={cardId} onChange={(event) => setCardId(event.target.value)}><option value="">{usable.length ? 'Choose a card' : 'No cards yet'}</option>{usable.map((item) => <option key={item.id} value={item.id}>{withDigits(item)}</option>)}</select>}</Field>
      <Field label="Name"><input placeholder="e.g. Phone" value={name} onChange={(event) => setName(event.target.value)} /></Field>
      <Field label="Monthly EMI"><input inputMode="decimal" placeholder="e.g. 5000" value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
      <Field label="Months left"><input inputMode="numeric" placeholder="e.g. 6" value={months} onChange={(event) => setMonths(event.target.value)} />{(emi || card) && count && <small className="loan-closes" role="status">{closesIn(months, 1, `${emiSpan(emi?.dayOfMonth ?? card?.billingDay ?? 1, 1, today).first.slice(0, 7)}-01`)}</small>}</Field>
      <Field label="Outstanding amount (optional)"><input inputMode="decimal" value={left ?? suggested} onChange={(event) => setLeft(event.target.value)} /></Field>
      <p className="hint">Months left counts the card’s bills after today. The outstanding amount comes off the card’s available limit and falls with each EMI. Left blank, it is the EMI times the months left. If you already entered the full purchase, delete that entry, or both will count.</p>
      <div className="row-actions">
        <Button type="button" tone="ghost" onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save card EMI'}</Button>
      </div>
    </>
  )
}

/** The saved card EMIs, below the loans. */
export function CardEmiTable({ emis, cards, money, confirm, onConfirm, onChanged, onError }: Shared & { emis: CardEmi[]; money: (value: string) => string; confirm: string; onConfirm: (key: string) => void }) {
  const [editing, setEditing] = useState('')
  if (!emis.length) return null
  const today = todayIso()
  const remove = (emi: CardEmi) => {
    onError('')
    api.removeRecurring(emi.id).then(() => { onConfirm(''); return onChanged('Card EMI deleted. EMIs already billed stay in your ledger.') }).catch((err) => onError(plainError(err)))
  }
  return (
    <>
      <h3>Card EMIs <span>{emis.length}</span></h3>
      <div className="ledger-table">
        <table>
          <thead><tr><th>Name</th><th>Card</th><th>EMI</th><th>Months left</th><th>Outstanding</th><th className="actions-head"></th></tr></thead>
          <tbody>
            {emis.map((emi) => {
              const card = cards.find((item) => item.id === emi.cardId)
              const months = emisAfter(emi, today)
              if (editing === emi.id) return <tr key={emi.id}><td colSpan={6}><div className="settings-loan-form"><CardEmiForm emi={emi} cards={cards} onChanged={onChanged} onError={onError} onClose={() => setEditing('')} /></div></td></tr>
              return (
                <tr key={emi.id}>
                  <td>{emi.notes}</td>
                  <td>{card ? withDigits(card) : '—'}</td>
                  <td>{money(emi.amount)}</td>
                  <td>{months || 'None'}<small className="loan-closes">{months ? 'Closes' : 'Closed'} {shortMonth(`${emi.endDate.slice(0, 7)}-01`)}</small></td>
                  <td>{money(formatPaise(leftAfter(emi, today)))}</td>
                  <td>
                    <div className="row-actions">
                      <Pencil label={`Edit ${emi.notes}`} onClick={() => setEditing(emi.id)} />
                      <Trash label={`Delete ${emi.notes}`} confirm={confirm === emi.id} onAsk={() => onConfirm(emi.id)} onConfirm={() => remove(emi)} />
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}
