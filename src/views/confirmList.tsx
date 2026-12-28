import { Button, KindIcon } from '../components/ui'
import { withDigits } from '../domain/lastFour'
import type { Investment } from '../domain/investments'
import { plannedDate, plannedTwin, type Planned } from '../domain/comingUp'
import type { WaitingEntry } from '../domain/recurring'
import { dueHint, formatDate, monthLabel, todayIso } from '../lib/format'
import type { Account, CardRow, ExpenseRow } from '../services/repository'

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
  if (entries.length === 0 && plans.length === 0) return null
  const place = (entry: WaitingEntry) => withDigits(cards.find((card) => card.id === entry.cardId) ?? accounts.find((account) => account.id === entry.accountId) ?? { name: '' })
  return (
    <section className="bills confirm-list" aria-label="To confirm">
      <header>
        <h2>To confirm</h2>
        {entries.length > 0 && <a className="text-btn" href="#/settings/recurring">Manage recurring</a>}
      </header>
      <p>{entries.length === 0 ? 'You wrote these down in Coming up. Add each one to your ledger if it is happening.' : `Recurring entries were added by themselves. Confirm each one once it has gone through.${plans.length ? ' Those from Coming up are not in your ledger until you add them.' : ''}`}</p>
      <ul>
        {plans.map((plan) => {
          const twin = plannedTwin(plan, expenses)
          return (
            <li key={plan.id}>
              <KindIcon type={plan.category} />
              <div>
                <strong>{plan.note}</strong>
                <b>{plan.amount ? money(plan.amount) : 'No amount yet'}</b>
                <span>{[plan.category, plan.day === null ? monthLabel(plan.month) : formatDate(plannedDate(plan))].filter(Boolean).join(' · ')}</span>
                <span className="confirm-source">From Coming up</span>
                {twin && <span className="confirm-twin">You already have a similar entry of {money(twin.amount)} on {formatDate(twin.date)}. If it is the same one, choose Delete.</span>}
              </div>
              <div className="confirm-actions">
                {twin && <button type="button" className="text-btn" aria-label={`Delete ${plan.note} from Coming up`} disabled={busy} onClick={() => planActions.onDelete(plan)}>Delete</button>}
                <button type="button" className="text-btn" aria-label={`Not now, ${plan.note}`} disabled={busy} onClick={() => planActions.onPutOff(plan)}>Not now</button>
                <button type="button" className="text-btn" aria-label={`Edit ${plan.note}`} disabled={busy} onClick={() => planActions.onEdit(plan)}>Edit</button>
                <Button disabled={busy} onClick={() => planActions.onAdd(plan)}>Add to ledger<span className="sr-only"> {plan.note}</span></Button>
              </div>
            </li>
          )
        })}
        {entries.map((entry) => {
          const name = entry.notes || entry.type
          const holding = investments.find((investment) => investment.id === entry.investmentId)?.name ?? ''
          const hint = dueHint(entry.date)
          const when = entry.date < todayIso() || hint.endsWith(formatDate(entry.date)) ? formatDate(entry.date) : `${formatDate(entry.date)}, ${hint.replace('Due', 'due')}`
          return (
            <li key={entry.id}>
              <KindIcon type={entry.type} />
              <div>
                <strong>{name}</strong>
                <b className={entry.table === 'income' ? 'amount-pos' : ''}>{entry.table === 'income' ? '+' : ''}{money(entry.amount)}</b>
                <span>{[entry.notes ? entry.type : '', holding, place(entry), when].filter(Boolean).join(' · ')}</span>
                {entry.twin && <span className="confirm-twin">You already have a similar entry of {money(entry.twin.amount)} on {formatDate(entry.twin.date)}. If it is the same one, choose Skip.</span>}
              </div>
              <div className="confirm-actions">
                <button type="button" className="text-btn" aria-label={`Skip ${name} this month`} disabled={busy} onClick={() => onSkip(entry)}>Skip</button>
                <button type="button" className="text-btn" aria-label={`Edit ${name}`} disabled={busy} onClick={() => onEdit(entry)}>Edit</button>
                <Button disabled={busy} onClick={() => onConfirm(entry)}>Confirm<span className="sr-only"> {name}</span></Button>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
