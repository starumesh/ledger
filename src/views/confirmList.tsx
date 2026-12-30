import { useState } from 'react'
import { Icon } from '../components/icons'
import { KindIcon } from '../components/ui'
import { withDigits } from '../domain/lastFour'
import { formatPaise, parsePaise } from '../domain/money'
import type { Investment } from '../domain/investments'
import { plannedDate, plannedTwin, type Planned } from '../domain/comingUp'
import type { WaitingEntry } from '../domain/recurring'
import { dueHint, formatDate, monthLabel, todayIso } from '../lib/format'
import type { Account, CardRow, ExpenseRow } from '../services/repository'

/** How many entries show at first, here and in the bills to pay. */
export const ROWS_SHOWN = 5

/** What to do with an expense from Coming up. `onDelete` takes it off that list. */
type PlanActions = { onAdd: (plan: Planned) => void; onEdit: (plan: Planned) => void; onPutOff: (plan: Planned) => void; onDelete: (plan: Planned) => void }

/**
 * Recurring entries that added themselves and wait for the person to say that they went through, and expenses from
 * Coming up whose time has come. Those are not entries until the person adds them.
 */
export function ConfirmList({ entries, plans, expenses, planActions, accounts, cards, investments, busy, money, onConfirm, onEdit, onSkip }: {
  entries: WaitingEntry[]
  plans: Planned[]
  /** The entries to look for the same expense in. */
  expenses: ExpenseRow[]
  planActions: PlanActions
  accounts: Account[]
  cards: CardRow[]
  investments: Investment[]
  busy: boolean
  money: (value: string) => string
  onConfirm: (entry: WaitingEntry) => void
  onEdit: (entry: WaitingEntry) => void
  onSkip: (entry: WaitingEntry) => void
}) {
  const [explained, setExplained] = useState(false)
  const [all, setAll] = useState(false)
  /** The row whose other actions are open. */
  const [openRow, setOpenRow] = useState('')
  const count = entries.length + plans.length
  if (count === 0) return null
  const place = (entry: WaitingEntry) => withDigits(cards.find((card) => card.id === entry.cardId) ?? accounts.find((account) => account.id === entry.accountId) ?? { name: '' })
  const sum = (amounts: string[]) => amounts.reduce((total, amount) => total + parsePaise(amount), 0n)
  const out = sum([...plans.flatMap((plan) => plan.amount || []), ...entries.filter((entry) => entry.table === 'expense').map((entry) => entry.amount)])
  const incoming = sum(entries.filter((entry) => entry.table === 'income').map((entry) => entry.amount))
  const totals = [out > 0n && `${money(formatPaise(out))} out`, incoming > 0n && `${money(formatPaise(incoming))} in`].filter(Boolean).join(', ')
  const shownPlans = all ? plans : plans.slice(0, ROWS_SHOWN)
  const shownEntries = all ? entries : entries.slice(0, ROWS_SHOWN - shownPlans.length)
  const more = (id: string, name: string) => <button type="button" className="edit-icon" aria-label={`More for ${name}`} aria-expanded={openRow === id} title="More" onClick={() => setOpenRow(openRow === id ? '' : id)}><Icon name="more" size={18} /></button>
  return (
    <section className="bills to-do" aria-label="To confirm">
      <header>
        <h2>To confirm <span>{count}</span></h2>
        <button type="button" className="edit-icon" aria-label="About To confirm" aria-expanded={explained} title="What is this?" onClick={() => setExplained(!explained)}><Icon name="info" size={17} /></button>
        <span className="to-do-total">{totals}</span>
        {entries.length > 0 && <a className="text-btn" href="#/settings/recurring">Manage recurring</a>}
      </header>
      {explained && <p>{entries.length === 0 ? 'You wrote these down in Coming up. Add each one to your ledger if it is happening.' : `Recurring entries were added by themselves. Confirm each one once it has gone through.${plans.length ? ' Those from Coming up are not in your ledger until you add them.' : ''}`}</p>}
      <ul>
        {shownPlans.map((plan) => {
          const twin = plannedTwin(plan, expenses)
          return (
            <li key={plan.id}>
              <KindIcon type={plan.category} />
              <div className="to-do-text">
                <strong>{plan.note}</strong>
                <span><i>From Coming up</i>{[plan.category, plan.day === null ? monthLabel(plan.month) : formatDate(plannedDate(plan))].filter(Boolean).map((text) => ` · ${text}`)}</span>
              </div>
              <b>{plan.amount ? money(plan.amount) : 'No amount yet'}</b>
              {openRow === plan.id && <div className="to-do-more">
                <button type="button" className="text-btn" aria-label={`Not now, ${plan.note}`} disabled={busy} onClick={() => planActions.onPutOff(plan)}>Not now</button>
                <button type="button" className="text-btn" aria-label={`Edit ${plan.note}`} disabled={busy} onClick={() => planActions.onEdit(plan)}>Edit</button>
              </div>}
              <div className="to-do-act">
                <button type="button" className="to-do-main" disabled={busy} onClick={() => planActions.onAdd(plan)}>Add<span className="sr-only"> to ledger {plan.note}</span></button>
                {more(plan.id, plan.note)}
              </div>
              {twin && <p className="to-do-twin">You already have a similar entry of {money(twin.amount)} on {formatDate(twin.date)}. If it is the same one, <button type="button" className="text-btn" aria-label={`Delete ${plan.note} from Coming up`} disabled={busy} onClick={() => planActions.onDelete(plan)}>delete this</button>.</p>}
            </li>
          )
        })}
        {shownEntries.map((entry) => {
          const name = entry.notes || entry.type
          const holding = investments.find((investment) => investment.id === entry.investmentId)?.name ?? ''
          const hint = dueHint(entry.date)
          const when = entry.date < todayIso() || hint.endsWith(formatDate(entry.date)) ? formatDate(entry.date) : `${formatDate(entry.date)}, ${hint.replace('Due', 'due')}`
          const skip = (label: string) => <button type="button" className="text-btn" aria-label={`Skip ${name} this month`} disabled={busy} onClick={() => onSkip(entry)}>{label}</button>
          return (
            <li key={entry.id}>
              <KindIcon type={entry.type} />
              <div className="to-do-text">
                <strong>{name}</strong>
                <span>{[entry.notes ? entry.type : '', holding, place(entry), when].filter(Boolean).join(' · ')}</span>
              </div>
              <b className={entry.table === 'income' ? 'amount-pos' : ''}>{entry.table === 'income' ? '+' : ''}{money(entry.amount)}</b>
              {openRow === entry.id && <div className="to-do-more">
                {!entry.twin && skip('Skip')}
                <button type="button" className="text-btn" aria-label={`Edit ${name}`} disabled={busy} onClick={() => onEdit(entry)}>Edit</button>
              </div>}
              <div className="to-do-act">
                <button type="button" className="to-do-main" disabled={busy} onClick={() => onConfirm(entry)}>Confirm<span className="sr-only"> {name}</span></button>
                {more(entry.id, name)}
              </div>
              {entry.twin && <p className="to-do-twin">You already have a similar entry of {money(entry.twin.amount)} on {formatDate(entry.twin.date)}. If it is the same one, {skip('skip this')}.</p>}
            </li>
          )
        })}
      </ul>
      {count > ROWS_SHOWN && <button type="button" className="text-btn" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${count - ROWS_SHOWN} more`}</button>}
    </section>
  )
}
