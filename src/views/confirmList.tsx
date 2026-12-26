import { Icon } from '../components/icons'
import { Button, KindIcon } from '../components/ui'
import type { Investment } from '../domain/investments'
import type { PotMonth } from '../domain/pots'
import type { WaitingEntry } from '../domain/recurring'
import { dueHint, formatDate, todayIso } from '../lib/format'
import type { Account, CardRow } from '../services/repository'

/** Recurring entries that added themselves, and monthly amounts for pots. Both wait for the person's word. */
export function ConfirmList({ entries, pots, accounts, cards, investments, busy, money, onConfirm, onEdit, onSkip, onConfirmPot, onEditPot, onSkipPot }: {
  entries: WaitingEntry[]
  pots: PotMonth[]
  accounts: Account[]
  cards: CardRow[]
  investments: Investment[]
  busy: boolean
  money: (value: string) => string
  onConfirm: (entry: WaitingEntry) => void
  onEdit: (entry: WaitingEntry) => void
  onSkip: (entry: WaitingEntry) => void
  onConfirmPot: (month: PotMonth) => void
  onEditPot: (month: PotMonth) => void
  onSkipPot: (month: PotMonth) => void
}) {
  if (entries.length + pots.length === 0) return null
  const dated = (date: string) => {
    const hint = dueHint(date)
    return date < todayIso() || hint.endsWith(formatDate(date)) ? formatDate(date) : `${formatDate(date)}, ${hint.replace('Due', 'due')}`
  }
  const place = (entry: WaitingEntry) => cards.find((card) => card.id === entry.cardId)?.name ?? accounts.find((account) => account.id === entry.accountId)?.name ?? ''
  return (
    <section className="bills confirm-list" aria-label="To confirm">
      <header>
        <h2>To confirm</h2>
        {entries.length > 0 && <a className="text-btn" href="#/settings/recurring">Manage recurring</a>}
      </header>
      <p>{[entries.length > 0 && 'These were added by themselves. Confirm each one once it has gone through.', pots.length > 0 && 'Money for a pot is set aside only when you confirm it.'].filter(Boolean).join(' ')}</p>
      <ul>
        {entries.map((entry) => {
          const name = entry.notes || entry.type
          const holding = investments.find((investment) => investment.id === entry.investmentId)?.name ?? ''
          return (
            <li key={entry.id}>
              <KindIcon type={entry.type} />
              <div>
                <strong>{name}</strong>
                <b className={entry.table === 'income' ? 'amount-pos' : ''}>{entry.table === 'income' ? '+' : ''}{money(entry.amount)}</b>
                <span>{[entry.notes ? entry.type : '', holding, place(entry), dated(entry.date)].filter(Boolean).join(' · ')}</span>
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
        {pots.map((item) => (
          <li key={`${item.pot.id}-${item.month}`}>
            <span className="kind-icon"><Icon name={item.pot.icon} size={18} /></span>
            <div>
              <strong>Set aside for {item.pot.name}</strong>
              <b>{money(item.amount)}</b>
              <span>{['Savings pot', accounts.find((account) => account.id === item.accountId)?.name, dated(item.date)].filter(Boolean).join(' · ')}</span>
            </div>
            <div className="confirm-actions">
              <button type="button" className="text-btn" aria-label={`Skip ${item.pot.name} this month`} disabled={busy} onClick={() => onSkipPot(item)}>Skip</button>
              <button type="button" className="text-btn" aria-label={`Edit the amount for ${item.pot.name}`} disabled={busy} onClick={() => onEditPot(item)}>Edit</button>
              <Button disabled={busy} onClick={() => onConfirmPot(item)}>Confirm<span className="sr-only"> {item.pot.name}</span></Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
