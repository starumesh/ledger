import { useEffect, useState } from 'react'
import { Button, Field, FormError } from '../components/ui'
import { Icon } from '../components/icons'
import { leaveRef } from '../components/leaving'
import { withDigits } from '../domain/lastFour'
import type { CardPayment, CardPurchase } from '../domain/cardPurchase'
import { monthEnd } from '../domain/monthCards'
import { cardBillNotes, cardBillProblems, type BillStage, type StatementUpload } from '../domain/statements'
import { monthLabel } from '../lib/format'
import { plainError } from '../services/errors'
import type { CardRow } from '../services/repository'
import { amountOf, saveCardBill, type SavedStatement } from './statementSheet'

/** The amount of one card's bill in the month on screen, typed in, or what is outstanding on it before the bill date. `saved` is the one already kept for that month. */
export function CardBillSheet({ card, month, stage, dueDate: usualDueDate, saved, purchases, cardPayments, currency, money, onClose, onSaved }: {
  card: CardRow
  month: string
  stage: BillStage
  dueDate: string
  saved: Extract<StatementUpload, { kind: 'card' }> | undefined
  purchases: CardPurchase[]
  cardPayments: CardPayment[]
  currency: string
  money: (value: string) => string
  onClose: () => void
  onSaved: (saved: SavedStatement) => void
}) {
  const [total, setTotal] = useState(saved?.amountDue ?? '')
  const [dueDate, setDueDate] = useState(saved?.dueDate ?? usualDueDate)
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const amount = amountOf(total)
  const notes = amount ? cardBillNotes({ cardId: card.id, month, amountDue: amount, purchases, cardPayments, money }) : []
  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={`${withDigits(card)} bill`} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>{`${saved ? 'Edit' : 'Enter'} ${stage}`}</h2><p>{withDigits(card)}, due in {monthLabel(month)}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form className="entry-form" noValidate onSubmit={async (event) => {
          event.preventDefault()
          if (busy) return
          const problems = cardBillProblems({ amount, dueDate, month, stage })
          setErrors(problems)
          if (problems.length || !amount) return
          setBusy(true)
          try {
            const done = await saveCardBill(card, { amountDue: amount, dueDate, statementDate: saved?.statementDate ?? '', outstanding: saved?.outstanding ?? null }, saved)
            onSaved(stage === 'bill' ? done : { ...done, text: `Outstanding ${saved ? 'updated' : 'added'} for ${withDigits(card)}.` })
          } catch (err) {
            setErrors([plainError(err, `Could not save the ${stage}.`)])
            setBusy(false)
          }
        }}>
          <FormError errors={errors} />
          <div className="entry-primary-grid">
            <Field label={stage === 'bill' ? 'Total due' : 'Outstanding amount'}><input inputMode="decimal" autoFocus placeholder={currency === 'INR' ? '₹ 0.00' : `${currency} 0.00`} value={total} onChange={(event) => setTotal(event.target.value)} /></Field>
            <Field label="Due date"><input type="date" min={month} max={monthEnd(month.slice(0, 7))} value={dueDate} onChange={(event) => setDueDate(event.target.value)} /></Field>
          </div>
          {notes.length > 0 && <div className="statement-effect" role="status">{notes.map((note) => <p key={note}>{note}</p>)}{stage === 'outstanding' && <p>Card expenses you add before the bill date will raise it.</p>}</div>}
          <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : `Save ${stage}`}</Button></div>
        </form>
      </div>
    </div>
  )
}
