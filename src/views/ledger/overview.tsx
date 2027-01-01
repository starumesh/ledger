import { useState } from 'react'
import { plainError } from '../../services/errors'
import { Button, Field, KindIcon } from '../../components/ui'
import { Icon } from '../../components/icons'
import { dueHint, monthLabel, todayIso } from '../../lib/format'
import { formatPaise, parsePaise } from '../../domain/money'
import type { Report } from '../../services/repository'
import * as api from '../../services/repository'
import { canPayPart, leftAfterPart, pendingDues, stillToPay, type Line } from './lines'
import { FoldTitle, ROWS_STEP, ShowMore } from '../confirmList'
import { EnteredBy, statusStep } from './activity'
import { PrivateButton, privateKey, type Privacy } from './privacy'
import { Counting } from '../../components/counting'

/** `closed` is true when the projected closing can be shown. Otherwise there is a button to work it out. */
export function BalanceCard({ report, manualOpening, lines, month, closed, shows, money, onCalculate, onEditOpening }: {
  report: Report
  manualOpening: string | null
  lines: Line[]
  month: string
  closed: boolean
  shows: (widget: string) => boolean
  money: (value: string) => string
  onCalculate: () => Promise<void>
  onEditOpening: () => void
}) {
  const [calculating, setCalculating] = useState(false)
  const calculate = async () => {
    setCalculating(true)
    await onCalculate()
    setCalculating(false)
  }
  const toConfirm = report.projection.cardToConfirm
  const amount = (value: string) => <Counting paise={parsePaise(value)} show={(paise) => money(formatPaise(paise))} />
  return (
    <article className="balance">
      <span className="balance-label">Projected closing</span>
      <div className="balance-figure" role="status">
        {closed
          ? <strong>{amount(report.projection.closing)}</strong>
          : <button type="button" className="calculate" disabled={calculating} onClick={() => void calculate()}><Icon name="calculate" size={22} />{calculating ? 'Calculating…' : 'Calculate'}</button>}
      </div>
      <p>{closed
        ? `Expected at the end of ${monthLabel(month)}, once expected income arrives and this month’s dues are paid.${toConfirm && Number(toConfirm) > 0 ? ` It plans for ${money(toConfirm)} of card purchases that you have not confirmed, which are not in the card bills yet.` : ''}`
        : `Not calculated yet with the latest entries for ${monthLabel(month)}. Tap Calculate to see it.`}</p>
      <dl className="balance-parts">
        <div>
          <dt>Opening{manualOpening !== null ? ' · Manual' : ''} <button type="button" aria-label={manualOpening !== null ? 'Edit opening balance' : 'Set opening balance'} onClick={onEditOpening}>{manualOpening !== null ? 'Edit' : 'Set'}</button></dt>
          <dd>{amount(report.openingBalance)}</dd>
        </div>
        {shows('expectedIncome') && <div><dt>Expected in</dt><dd>{amount(report.expectedIncome)}</dd></div>}
        {shows('expenses') && <div><dt>Outgoing</dt><dd>{amount(report.expensesPaid)}</dd></div>}
        {shows('upcomingDues') && <div><dt>Pending dues</dt><dd>{amount(pendingDues(lines).toFixed(2))}</dd></div>}
      </dl>
    </article>
  )
}

/** Sets or removes the balance a month starts from. */
export function OpeningBalanceForm({ month, opening, suggested, onError, onSaved, onClose }: {
  month: string
  /** Null when the month carries on from the one before. */
  opening: string | null
  suggested: string
  onError: (message: string) => void
  onSaved: () => void
  onClose: () => void
}) {
  const [enabled, setEnabled] = useState(opening !== null)
  const [amount, setAmount] = useState(opening ?? suggested)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const typed = amount.trim()
    if (enabled && !/^-?\d+(\.\d{1,2})?$/.test(typed)) {
      onError('Enter a valid opening balance with up to two decimal places.')
      return
    }
    setBusy(true)
    onError('')
    try {
      await api.saveMonthOpeningBalance(month, enabled ? typed : null)
      onSaved()
    } catch (err) {
      onError(plainError(err, 'Could not save the opening balance.'))
      setBusy(false)
    }
  }
  return (
    <div className="manual-opening-panel">
      <div><strong>Opening balance for {monthLabel(month)}</strong><p>This month can start from a manual balance. Actual cash movements after this month starts continue into later months.</p></div>
      <label className="manual-opening-toggle"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />Use a manual opening balance</label>
      {enabled && <Field label="Opening balance"><input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>}
      <div className="row"><Button tone="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button></div>
    </div>
  )
}

export function OtherBills({ bills, privacy, hasDueCards, busy, money, onPaid, onPart, onHelp }: { bills: Line[]; privacy?: Privacy; hasDueCards: boolean; busy: boolean; money: (value: string) => string; onPaid: (line: Line) => void; /** Asks how much of it was paid. */ onPart: (line: Line) => void; /** Pays the other person's bill from one's own account. Only in Family. */ onHelp?: (line: Line) => void }) {
  const [open, setOpen] = useState(true)
  const [shown, setShown] = useState(ROWS_STEP)
  const title = hasDueCards ? 'Other bills to pay' : 'Still to pay'
  const late = bills.filter((line) => line.due && line.due < todayIso()).length
  return (
    <section className={`bills to-do${open || bills.length === 0 ? '' : ' is-folded'}`} aria-label={title}>
      <header>
        {bills.length === 0 ? <h2>{title}</h2> : <>
          <FoldTitle title={title} count={bills.length} open={open} onToggle={() => setOpen(!open)} />
          {late > 0 && <span className="to-do-late">{late} overdue</span>}
        </>}
      </header>
      {bills.length === 0 ? <p>Nothing left to pay for this month.</p> : open && <>
        <ul>
          {bills.slice(0, shown).map((line) => {
            const name = line.description || line.type
            return (
              <li key={line.key} className={line.tone && `tone-${line.tone}`}>
                <KindIcon type={line.type} />
                <div className="to-do-text"><strong>{name}</strong><EnteredBy line={line} /><span>{line.description && !leftAfterPart(line) && `${line.type} · `}<i className={line.due && line.due < todayIso() ? 'is-late' : ''}>{line.due ? dueHint(line.due) : 'No due date'}</i>{leftAfterPart(line) && ` · part paid of ${money(line.amount)}`}</span></div>
                <b>{money(stillToPay(line).toFixed(2))}</b>
                {onHelp && line.family?.payable && <div className="to-do-act"><button type="button" className="to-do-main" aria-label={`I paid ${name}`} disabled={busy} onClick={() => onHelp(line)}>I paid this</button></div>}
                {(statusStep(line)?.forward || (privacy && privateKey(line))) && <div className="to-do-act">
                  {canPayPart(line) && <button type="button" className="text-btn" aria-label={`Pay part: ${name}`} disabled={busy} onClick={() => onPart(line)}>Pay part</button>}
                  {statusStep(line)?.forward && <button type="button" className="to-do-main" aria-label={`Mark as paid: ${name}`} disabled={busy} onClick={() => onPaid(line)}>Mark paid</button>}
                  <PrivateButton privacy={privacy} id={privateKey(line)} name={name} busy={busy} />
                </div>}
              </li>
            )
          })}
        </ul>
        <ShowMore total={bills.length} shown={shown} onShow={setShown} />
      </>}
    </section>
  )
}

export function LedgerSkeleton() {
  return (
    <div className="skeleton" role="status">
      <span className="sr-only">Loading the month…</span>
      <div className="overview"><i /><i /></div>
      <i />
    </div>
  )
}
