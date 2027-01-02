import { helpedWith, ownedName, sharedCardBills, toneOf, type FamilyLedger, type SharedEntry } from '../../domain/familyLedger'
import { paysBill, type JointCard } from '../../domain/joint'
import { emptyDraft } from '../../domain/ledger'
import { formatPaise, parsePaise } from '../../domain/money'
import { formatDate, todayIso } from '../../lib/format'
import type { Line } from './lines'

/** Where an entry of one's own is in one's own ledger, by the start of its key there. */
const OWN_KEYS: Partial<Record<SharedEntry['kind'], string>> = { expense: 'expense', income: 'income', 'card-pay': 'card-pay', transfer: 'transfer', receivable: 'receivable' }

function statusOf(entry: SharedEntry, paid: bigint, today: string): string {
  if (entry.income) return entry.kind === 'income' && paid === 0n ? 'expected' : 'received'
  if (entry.onCard) return 'pending'
  if (entry.kind === 'transfer' || entry.kind === 'receivable') return 'recorded'
  if (paid >= parsePaise(entry.amount)) return 'paid'
  return entry.due && entry.due < today ? 'overdue' : paid > 0n ? 'partial' : 'pending'
}

/**
 * The entries of both as lines of the Ledger. Something the caller entered in their own ledger keeps what can be done with it
 * there. `own` are the lines of that ledger. Everything else can only be looked at, apart from what the caller added.
 */
export function familyLines(ledger: FamilyLedger, own: Line[], { partner, first, monthKey, cards = [] }: { partner: string; first: boolean; monthKey: string; /** The caller's cards, which say who pays the bill of a shared one. */ cards?: { id: string; joint?: JointCard | null }[] }): Line[] {
  const today = todayIso()
  const byKey = new Map(own.map((line) => [line.key, line]))
  const items = new Map([...ledger.accounts, ...ledger.cards, ...ledger.loans].map((item) => [item.share, ownedName(item, partner)]))
  const who = (byMe: boolean) => ({ tone: toneOf(byMe, first), by: byMe ? 'You' : partner })
  const lines = ledger.entries.map((entry): Line => {
    const paid = parsePaise(entry.paid) + helpedWith(entry, ledger.helped)
    const prefix = OWN_KEYS[entry.kind]
    const mine = entry.mine && entry.byMe && !entry.private && prefix ? byKey.get(`${prefix}-${entry.id}`) : undefined
    const type = entry.onCard ? 'Card expense' : entry.type
    const note = entry.note || (entry.onCard && entry.type !== type ? entry.type : '')
    const line: Line = mine ?? {
      key: `family-${entry.kind}-${entry.id}`,
      type,
      description: entry.kind === 'transfer' ? [note, `Moved on ${formatDate(entry.on)}`].filter(Boolean).join(' · ') : note,
      person: '',
      who: '',
      amount: entry.amount,
      bill: entry.bill ?? '',
      due: entry.due ?? '',
      status: '',
      sortAt: '',
      positive: entry.income,
      moved: entry.kind === 'transfer' || undefined,
      edit: null,
      locked: null,
      recurring: entry.waiting && (entry.onCard || paid < parsePaise(entry.amount)) ? 'waiting' : entry.repeats ? 'repeats' : undefined,
      draft: emptyDraft(type, entry.on),
    }
    return {
      ...line,
      ...who(entry.byMe),
      who: (entry.item && items.get(entry.item)) || (entry.mine ? line.who : ''),
      status: mine && paid === parsePaise(entry.paid) ? line.status : statusOf(entry, paid, today),
      sortAt: entry.on,
      loanId: entry.kind === 'emi' && entry.mine ? byKey.get(`emi-${entry.id}`)?.loanId : undefined,
      settled: formatPaise(paid),
      family: { id: entry.id, type: entry.type, changeable: entry.changeable, taken: ledger.taken?.includes(entry.id) || undefined, payable: !entry.mine && !entry.private && !entry.income && !entry.onCard && (entry.kind === 'expense' || entry.kind === 'emi') && paid < parsePaise(entry.amount), note: entry.note, on: entry.on, income: entry.income },
    }
  })
  for (const card of ledger.cards) {
    const joint = cards.find((item) => item.id === card.own)?.joint
    const payer = (due: string) => !joint ? who(card.mine) : joint.pays === 'account' && due >= joint.since ? { by: 'Both of you' } : who(paysBill(joint, due))
    for (const bill of sharedCardBills(card, monthKey)) {
      lines.push({
        key: `family-bill-${card.share}-${bill.dueDate}`, type: 'Card bill due', description: `Bill dated ${formatDate(bill.billDate)}`, person: '', who: ownedName(card, partner), amount: bill.amount,
        bill: bill.billDate, due: bill.dueDate, status: bill.dueDate < today ? 'overdue' : bill.partial ? 'partial' : 'pending', sortAt: bill.dueDate, positive: false, edit: null, locked: null,
        draft: emptyDraft('Card bill payment', bill.dueDate), ...payer(bill.dueDate),
      })
    }
  }
  // What someone paid towards the other's bill is a payment of its own, so it has a row under their name.
  for (const note of ledger.helped) {
    if (!note.on.startsWith(monthKey)) continue
    lines.push({
      key: `family-helped-${note.id}`, type: note.type, description: note.note ? `${note.note} · Paid for ${note.byMe ? partner : 'you'}` : `Paid for ${note.byMe ? partner : 'you'}`, person: '', who: note.loan ? items.get(note.loan) ?? '' : '', amount: note.amount,
      bill: '', due: '', status: 'paid', sortAt: note.on, positive: false, edit: null, locked: null, draft: emptyDraft('Expense', note.on), ...who(note.byMe),
      family: { id: note.id, type: note.type, helped: true, changeable: false, payable: false, note: note.note, on: note.on, income: false },
    })
  }
  // Those of one day stay in the order they came in, which is the same for both people.
  return lines.sort((left, right) => right.sortAt.localeCompare(left.sortAt))
}
