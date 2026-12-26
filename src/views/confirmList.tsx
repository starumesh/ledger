import { Button, KindIcon } from '../components/ui'
import type { Investment } from '../domain/investments'
import type { WaitingEntry } from '../domain/recurring'
import { dueHint, formatDate, todayIso } from '../lib/format'
import type { Account, CardRow } from '../services/repository'

/** Recurring entries that added themselves and wait for the person to say that they went through. */
export function ConfirmList({ entries, accounts, cards, investments, busy, money, onConfirm, onEdit, onSkip }: {
  entries: WaitingEntry[]
  accounts: Account[]
  cards: CardRow[]
  investments: Investment[]
  busy: boolean
  money: (value: string) => string
  onConfirm: (entry: WaitingEntry) => void
  onEdit: (entry: WaitingEntry) => void
  onSkip: (entry: WaitingEntry) => void
}) {
  if (entries.length === 0) return null
  const place = (entry: WaitingEntry) => cards.find((card) => card.id === entry.cardId)?.name ?? accounts.find((account) => account.id === entry.accountId)?.name ?? ''
  return (
    <section className="bills confirm-list" aria-label="Recurring entries to confirm">
      <header>
        <h2>To confirm</h2>
        <a className="text-btn" href="#/settings/recurring">Manage recurring</a>
      </header>
      <p>These were added by themselves. Confirm each one once it has gone through.</p>
      <ul>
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
