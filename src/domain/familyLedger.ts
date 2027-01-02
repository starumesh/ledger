import { cardBillsDue, type CardPayment, type CardPurchase } from './cardPurchase'
import type { AccountKind } from './accounts'
import { cardMonth, type CardMonth } from './monthCards'
import { formatPaise, parsePaise } from './money'
import type { WaitingEntry } from './recurring'
import { withCardStatements, type StatementUpload } from './statements'

/** One entry that both people see. `mine` is whose ledger it is in, and `byMe` who entered it. `item` is the share it is on. */
export type SharedEntry = {
  id: string
  kind: 'expense' | 'income' | 'emi' | 'emi-pay' | 'card-pay' | 'receivable' | 'repayment' | 'transfer'
    /** Money to or from something that its owner does not share. */
    | 'other'
  mine: boolean
  byMe: boolean
  type: string
  note: string
  amount: string
  paid: string
  on: string
  bill: string | null
  due: string | null
  income: boolean
  onCard: boolean
  item: string | null
  /** A repeating entry that nobody has confirmed yet. */
  waiting: boolean
  repeats: boolean
  /** Its owner keeps it private, so only the amount is known. */
  private: boolean
  /** The caller added it to the other person's account or card, and can change it or take it back. */
  changeable: boolean
}

/** What one of the two noted as paid towards the other's bill or EMI. */
export type Helped = { id: string; byMe: boolean; expense: string | null; loan: string | null; type: string; note: string; amount: string; on: string }

type Shared = { share: string; mine: boolean; /** The id of the caller's own. Missing until the database gives it. */ own?: string | null; name: string }
export type SharedAccount = Shared & { /** Both people use it, so it is listed once and is nobody's alone. */ joint?: boolean; kind: AccountKind; open: boolean; /** Null when it is not shared. */ balance: string | null; spent: string; received: string }
export type SharedCard = Shared & {
  /** Both people use it, and it has one bill. */
  joint?: boolean
  bank: string
  open: boolean
  billingDay: number
  dueDay: number
  /** Null when it is not shared. */
  owed: string | null
  purchases: { id: string; amount: string; purchaseDate: string; billingDate: string; dueDate: string }[]
  payments: { amount: string; on: string }[]
  statements: { id: string; month: string; statementDate: string; dueDate: string; amountDue: string }[]
}
export type SharedLoan = Shared

export type FamilyLedger = {
  balanceOn: string
  /** The entries of the other person that paid something of the caller's. Missing until the database gives them. */
  taken?: string[]
  entries: SharedEntry[]
  helped: Helped[]
  /** By whose money it was. */
  spent: { mine: boolean; type: string; amount: string }[]
  accounts: SharedAccount[]
  cards: SharedCard[]
  loans: SharedLoan[]
}

/** `first` is true for the one who sent the invite. Each keeps one color on both phones by it. `ledger` is null until both agree. */
export type FamilyMonth = { first: boolean; agreed: boolean; partnerAgreed: boolean; ledger: FamilyLedger | null }

/** The two colors, by who came first. */
export type Tone = 'one' | 'two'
export const toneOf = (byMe: boolean, first: boolean): Tone => byMe === first ? 'one' : 'two'

/** What one of the two spent, in paise. */
export const spentBy = (ledger: Pick<FamilyLedger, 'spent'>, mine: boolean): bigint => ledger.spent.reduce((sum, row) => row.mine === mine ? sum + parsePaise(row.amount) : sum, 0n)

/** What one of the two spent over some months, by type, largest first. */
export function spentByType(ledgers: Pick<FamilyLedger, 'spent'>[], mine: boolean): { name: string; amount: string }[] {
  const types = new Map<string, bigint>()
  for (const { spent } of ledgers) for (const row of spent) if (row.mine === mine) types.set(row.type, (types.get(row.type) ?? 0n) + parsePaise(row.amount))
  return [...types].map(([name, amount]) => ({ name, amount })).sort((left, right) => left.amount === right.amount ? left.name.localeCompare(right.name) : left.amount > right.amount ? -1 : 1).map((row) => ({ name: row.name, amount: formatPaise(row.amount) }))
}

/** What was put towards one bill or EMI by the other person, in paise. An EMI is found by its loan, and its month is the one loaded. */
export function helpedWith(entry: Pick<SharedEntry, 'id' | 'kind' | 'item'>, helped: Helped[]): bigint {
  return helped.reduce((sum, note) => (entry.kind === 'emi' ? note.loan !== null && note.loan === entry.item : note.expense === entry.id) ? sum + parsePaise(note.amount) : sum, 0n)
}

/** What something is called, with whose it is when that is the other person alone. */
export const ownedName = (item: Shared & { joint?: boolean }, partner: string): string => item.mine || item.joint ? item.name : `${partner}’s ${item.name}`

function cardParts(card: SharedCard): { purchases: CardPurchase[]; payments: CardPayment[] } {
  const purchases = card.purchases.map((purchase): CardPurchase => ({ ...purchase, cardId: card.share, paymentMethod: 'credit_card', status: '' }))
  const statements = card.statements.map((statement): StatementUpload => ({ ...statement, kind: 'card', cardId: card.share, outstanding: null, updatedAt: '' }))
  return { purchases: withCardStatements(purchases, statements), payments: card.payments.map((payment) => ({ cardId: card.share, amount: payment.amount, paymentDate: payment.on })) }
}

export function sharedCardMonth(card: SharedCard, monthKey: string, today: string): CardMonth {
  const { purchases, payments } = cardParts(card)
  return cardMonth({ id: card.share, billingDay: card.billingDay, dueDay: card.dueDay }, purchases, payments, monthKey, today)
}

export function sharedCardBills(card: SharedCard, monthKey: string) {
  const { purchases, payments } = cardParts(card)
  return cardBillsDue(purchases, payments, monthKey)
}

/** Without what still waits from earlier months, which the database adds to the current one. It stays in its own month. */
export function ofMonth(ledger: FamilyLedger, month: string): FamilyLedger {
  return { ...ledger, entries: ledger.entries.filter((entry) => !entry.waiting || (entry.onCard ? [entry.on] : [entry.on, entry.bill, entry.due]).some((day) => day && day >= month)) }
}

/** The other person's repeating entries that either of the two can confirm. One that is part paid is only a bill. */
export function theirWaiting(ledger: Pick<FamilyLedger, 'entries' | 'helped'>): WaitingEntry[] {
  return ledger.entries
    .filter((entry) => !entry.mine && entry.waiting && !entry.private && parsePaise(entry.paid) === 0n && helpedWith(entry, ledger.helped) < parsePaise(entry.amount))
    .map((entry) => ({
      id: entry.id, table: entry.income ? 'income' : 'expense', type: entry.type, notes: entry.note.trim().toLowerCase() === entry.type.trim().toLowerCase() ? '' : entry.note.trim(), amount: entry.amount,
      date: entry.onCard ? entry.on : entry.due ?? entry.bill ?? entry.on, accountId: null, cardId: null, investmentId: null, twin: null,
    }))
}
