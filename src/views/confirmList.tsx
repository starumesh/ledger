import { useState } from 'react'
import { Icon } from '../components/icons'
import { KindIcon } from '../components/ui'
import { withDigits } from '../domain/lastFour'
import type { Investment } from '../domain/investments'
import { plannedDate, plannedTwin, type Planned } from '../domain/comingUp'
import type { Tone } from '../domain/familyLedger'
import type { WaitingEntry } from '../domain/recurring'
import { dueHint, formatDate, monthLabel, todayIso } from '../lib/format'
import { PrivateButton, type Privacy } from './ledger/privacy'
import type { Account, CardRow, ExpenseRow } from '../services/repository'

/** The title of a section, which opens or folds it. */
export function FoldTitle({ title, count, open, onToggle }: { title: string; count: number; open: boolean; onToggle: () => void }) {
  return <h2><button type="button" aria-expanded={open} onClick={onToggle}>{title} <span>{count}</span><Icon name="next" size={16} /></button></h2>
}

/** How many entries a section shows at first, and how many each Show more adds. */
export const ROWS_STEP = 5

/** Shows a few more entries of a section at a time, and goes back to the first ones. */
export function ShowMore({ total, shown, onShow }: { total: number; shown: number; onShow: (shown: number) => void }) {
  if (total <= ROWS_STEP) return null
  return (
    <div className="to-do-pages">
      {shown < total && <button type="button" className="text-btn" onClick={() => onShow(shown + ROWS_STEP)}>Show {Math.min(ROWS_STEP, total - shown)} more</button>}
      {shown > ROWS_STEP && <button type="button" className="text-btn" onClick={() => onShow(ROWS_STEP)}>Show fewer</button>}
      <span>{Math.min(shown, total)} of {total}</span>
    </div>
  )
}

/** What to do with an expense from Coming up. `onDelete` takes it off that list. */
type PlanActions = { onAdd: (plan: Planned) => void; onEdit: (plan: Planned) => void; onPutOff: (plan: Planned) => void; onDelete: (plan: Planned) => void }

/** What Family says about an entry: whose it is and where it goes. */
export type InFamily = { tone: Tone; by: string; theirs: boolean; place: string }

/**
 * Recurring entries that added themselves and wait for the person to say that they went through, and expenses from
 * Coming up whose time has come. Those are not entries until the person adds them.
 */
export function ConfirmList({ entries, plans, expenses, planActions, accounts, cards, investments, busy, money, family, privacy, onConfirm, onOther, onPart, onEdit, onSkip }: {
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
  /** By the id of the entry. Only in Family. */
  family?: Map<string, InFamily>
  privacy?: Privacy
  onConfirm: (entry: WaitingEntry) => void
  /** Confirms it from another account or card. Leave out where onConfirm asks for that. */
  onOther?: (entry: WaitingEntry) => void
  /** Asks how much of it was paid. */
  onPart: (entry: WaitingEntry) => void
  onEdit: (entry: WaitingEntry) => void
  onSkip: (entry: WaitingEntry) => void
}) {
  const [open, setOpen] = useState(true)
  const [explained, setExplained] = useState(false)
  const [shown, setShown] = useState(ROWS_STEP)
  /** The row whose other actions are open. */
  const [openRow, setOpenRow] = useState('')
  const count = entries.length + plans.length
  if (count === 0) return null
  const place = (entry: WaitingEntry) => withDigits(cards.find((card) => card.id === entry.cardId) ?? accounts.find((account) => account.id === entry.accountId) ?? { name: '' })
  const shownPlans = plans.slice(0, shown)
  const shownEntries = entries.slice(0, shown - shownPlans.length)
  const more = (id: string, name: string) => <button type="button" className="edit-icon" aria-label={`More for ${name}`} aria-expanded={openRow === id} title="More" onClick={() => setOpenRow(openRow === id ? '' : id)}><Icon name="more" size={18} /></button>
  return (
    <section className={`bills to-do${open ? '' : ' is-folded'}`} aria-label="To confirm">
      <header>
        <FoldTitle title="To confirm" count={count} open={open} onToggle={() => setOpen(!open)} />
        {open && <button type="button" className="edit-icon" aria-label="About To confirm" aria-expanded={explained} title="What is this?" onClick={() => setExplained(!explained)}><Icon name="info" size={17} /></button>}
        {open && entries.some((entry) => !family?.get(entry.id)?.theirs) && <a className="text-btn" href="#/settings/recurring">Manage recurring</a>}
      </header>
      {open && explained && <p>{entries.length === 0 ? `${family ? 'These are from Coming up.' : 'You wrote these down in Coming up.'} Add each one to your ledger if it is happening.` : `Recurring entries wait here. Confirm each one once it has gone through, and it moves to Activity.${family ? ' Either of you can confirm, from your own account. It is then in the ledger of whoever did.' : ''}${plans.length ? ' Those from Coming up are not in your ledger until you add them.' : ''}`}</p>}
      {open && <ul>
        {shownPlans.map((plan) => {
          const twin = plan.theirs ? null : plannedTwin(plan, expenses)
          const shared = family?.get(plan.id)
          return (
            <li key={plan.id} className={shared && `tone-${shared.tone}`}>
              <KindIcon type={plan.category} />
              <div className="to-do-text">
                <strong>{plan.note}</strong>
                {shared && <span className="entered-by">{shared.by}</span>}
                <span><i>From Coming up</i>{[plan.category, plan.day === null ? monthLabel(plan.month) : formatDate(plannedDate(plan))].filter(Boolean).map((text) => ` · ${text}`)}</span>
              </div>
              <b>{plan.amount ? money(plan.amount) : 'No amount yet'}</b>
              {openRow === plan.id && <div className="to-do-more">
                <button type="button" className="text-btn" aria-label={`Not now, ${plan.note}`} disabled={busy} onClick={() => planActions.onPutOff(plan)}>Not now</button>
                <button type="button" className="text-btn" aria-label={`Edit ${plan.note}`} disabled={busy} onClick={() => planActions.onEdit(plan)}>Edit</button>
              </div>}
              <div className="to-do-act">
                <button type="button" className="to-do-main" disabled={busy} onClick={() => planActions.onAdd(plan)}>Add<span className="sr-only"> to ledger {plan.note}</span></button>
                {!plan.theirs && <PrivateButton privacy={privacy} id={`plan-${plan.id}`} name={plan.note} busy={busy} />}
                {!plan.theirs && more(plan.id, plan.note)}
              </div>
              {twin && <p className="to-do-twin">You already have a similar entry of {money(twin.amount)} on {formatDate(twin.date)}. If it is the same one, <button type="button" className="text-btn" aria-label={`Delete ${plan.note} from Coming up`} disabled={busy} onClick={() => planActions.onDelete(plan)}>delete this</button>.</p>}
            </li>
          )
        })}
        {shownEntries.map((entry) => {
          const name = entry.notes || entry.type
          const shared = family?.get(entry.id)
          const holding = investments.find((investment) => investment.id === entry.investmentId)?.name ?? ''
          const hint = dueHint(entry.date)
          const when = entry.date < todayIso() || hint.endsWith(formatDate(entry.date)) ? formatDate(entry.date) : `${formatDate(entry.date)}, ${hint.replace('Due', 'due')}`
          const skip = (label: string) => <button type="button" className="text-btn" aria-label={`Skip ${name} this month`} disabled={busy} onClick={() => onSkip(entry)}>{label}</button>
          return (
            <li key={entry.id} className={shared && `tone-${shared.tone}`}>
              <KindIcon type={entry.type} />
              <div className="to-do-text">
                <strong>{name}</strong>
                {shared && <span className="entered-by">{shared.by}</span>}
                <span>{[entry.notes ? entry.type : '', holding, shared?.place || place(entry), when].filter(Boolean).join(' · ')}</span>
              </div>
              <b className={entry.table === 'income' ? 'amount-pos' : ''}>{entry.table === 'income' ? '+' : ''}{money(entry.amount)}</b>
              {openRow === entry.id && <div className="to-do-more">
                {onOther && <button type="button" className="text-btn" aria-label={`Confirm ${name} from another account`} disabled={busy} onClick={() => onOther(entry)}>{entry.table === 'income' ? 'Other account' : 'Paid another way'}</button>}
                {entry.table === 'expense' && !entry.cardId && <button type="button" className="text-btn" aria-label={`Pay part: ${name}`} disabled={busy} onClick={() => onPart(entry)}>Pay part</button>}
                {!entry.twin && skip('Skip')}
                <button type="button" className="text-btn" aria-label={`Edit ${name}`} disabled={busy} onClick={() => onEdit(entry)}>Edit</button>
              </div>}
              <div className="to-do-act">
                <button type="button" className="to-do-main" disabled={busy} onClick={() => onConfirm(entry)}>Confirm<span className="sr-only"> {name}</span></button>
                {!shared?.theirs && <PrivateButton privacy={privacy} id={`${entry.table}-${entry.id}`} name={name} busy={busy} />}
                {!shared?.theirs && more(entry.id, name)}
              </div>
              {entry.twin && <p className="to-do-twin">You already have a similar entry of {money(entry.twin.amount)} on {formatDate(entry.twin.date)}. If it is the same one, {skip('skip this')}.</p>}
            </li>
          )
        })}
      </ul>}
      {open && <ShowMore total={count} shown={shown} onShow={setShown} />}
    </section>
  )
}
