import type { IconName } from '../components/icons'
import { cardBillsDue, type CardPurchase } from './cardPurchase'
import { formatPaise, parsePaise } from './money'
import { monthEnd } from './monthCards'
import { withCardStatements, type StatementUpload } from './statements'

export type FamilyPerson = { name: string; username: string }
export type FamilyInvite = FamilyPerson & { id: string }

export type FamilyStatus = {
  partner: FamilyPerson | null
  /** An invite that is still open. It looks the same whether or not the username exists. */
  sent: { id: string; username: string } | null
  received: FamilyInvite[]
}

export type ShareKind = 'account' | 'card' | 'loan' | 'pot' | 'bill'

/** How one item is shared. Months are first days, such as 2027-01-01. Null from shares everything, and null to has no end. */
export type Share = { id: string; kind: ShareKind; itemId: string; access: 'view' | 'add'; from: string | null; to: string | null; showBalance: boolean }

type PartnerPayment = { id: string; amount: string; on: string; note: string }
type Due = { id: string; dueDate: string; amount: string; paid: string; settled: boolean }
type Payment = { id: string; amount: string; on: string }

/** Something one of the two shares, as both of them see it for a month. */
export type FamilyItem = {
  share: string
  name: string
  mine: boolean
  open: boolean
  /** What it holds, or what is owed or left. Null when that is not shared. */
  balance: string | null
  balanceOn: string
  canAdd: boolean
  addFrom: string | null
  addTo: string
  /** What the person who does not own it put towards it this month. Only on loans, pots and bills. */
  fromPartner: PartnerPayment[]
} & (
  | { kind: 'account'; entries: { id: string; type: string; note: string; amount: string; on: string; income: boolean; covered: boolean; addedBy: string; removable: boolean; removeId: string | null }[] }
  | {
    kind: 'card'
    dueDate: string
    billHidden: boolean
    purchases: { id: string; type: string; note: string; amount: string; purchaseDate: string; billingDate: string; dueDate: string; waiting: boolean; addedBy: string; removable: boolean }[]
    payments: { amount: string; on: string }[]
    statements: { id: string; month: string; statementDate: string; dueDate: string; amountDue: string }[]
  }
  | { kind: 'loan'; dues: Due[]; payments: Payment[] }
  | { kind: 'pot'; icon: IconName; target: string; targetDate: string | null }
  | { kind: 'bill'; type: string; dues: Due[]; payments: Payment[] }
)

const total = (amounts: string[]) => amounts.reduce((sum, amount) => sum + parsePaise(amount), 0n)

/** `amount` is null when the bill can include purchases from before the shared months. */
export type FamilyBill = { key: string; name: string; kind: ShareKind; mine: boolean; dueDate: string; amount: string | null }

/** Shared bills that are still to be paid in a month, soonest first. What the other person paid towards one is taken off. */
export function familyBills(items: FamilyItem[], monthKey: string): FamilyBill[] {
  return items.flatMap((item): FamilyBill[] => {
    const shared = { key: item.share, kind: item.kind, mine: item.mine }
    if (item.kind === 'card') {
      if (item.billHidden) return [{ ...shared, name: `${item.name} bill`, dueDate: item.dueDate, amount: null }]
      const purchases = item.purchases.map((purchase): CardPurchase => ({ ...purchase, cardId: item.share, paymentMethod: 'credit_card', status: 'pending' }))
      const statements = item.statements.map((statement): StatementUpload => ({ ...statement, kind: 'card', cardId: item.share, outstanding: null, updatedAt: '' }))
      const payments = item.payments.map((payment) => ({ cardId: item.share, amount: payment.amount, paymentDate: payment.on }))
      return cardBillsDue(withCardStatements(purchases, statements), payments, monthKey)
        .map((bill) => ({ ...shared, key: `${item.share}-${bill.dueDate}`, name: `${item.name} bill`, dueDate: bill.dueDate, amount: bill.amount }))
    }
    if (item.kind !== 'loan' && item.kind !== 'bill') return []
    let helped = total(item.fromPartner.map((payment) => payment.amount))
    return item.dues.flatMap((due): FamilyBill[] => {
      const owed = due.settled ? 0n : parsePaise(due.amount) - parsePaise(due.paid)
      if (owed <= 0n) return []
      const left = helped < owed ? owed - helped : 0n
      helped = helped < owed ? 0n : helped - owed
      return left > 0n ? [{ ...shared, key: due.id, name: item.kind === 'loan' ? `${item.name} EMI` : item.name, dueDate: due.dueDate, amount: formatPaise(left) }] : []
    })
  }).sort((left, right) => left.dueDate.localeCompare(right.dueDate) || left.name.localeCompare(right.name))
}

/** `on` is what it was for, `where` the account, card or loan, and `mine` whether the caller's money paid it. */
export type FamilyEntry = { key: string; type: string; note: string; where: string; amount: string; on: string; income: boolean; mine: boolean; addedBy: string; removeId: string | null }

/** Everything that happened on the shared items in a month, newest first. A payment seen through two shared items is listed once. */
export function familyEntries(items: FamilyItem[], monthKey: string): FamilyEntry[] {
  const entries = new Map<string, FamilyEntry>()
  const add = (entry: FamilyEntry) => { if (!entries.has(entry.key)) entries.set(entry.key, entry) }
  const rank = { account: 0, card: 0, bill: 1, loan: 1, pot: 1 }
  for (const item of [...items].sort((left, right) => rank[left.kind] - rank[right.kind])) {
    const shared = { where: item.name, mine: item.mine, income: false, addedBy: '', removeId: null }
    if (item.kind === 'account') for (const entry of item.entries) add({ ...shared, ...entry, key: entry.id, removeId: entry.removable ? entry.removeId : null })
    if (item.kind === 'card') {
      for (const purchase of item.purchases) {
        if (!purchase.waiting && purchase.purchaseDate.startsWith(monthKey)) add({ ...shared, key: purchase.id, type: purchase.type, note: purchase.note, amount: purchase.amount, on: purchase.purchaseDate, addedBy: purchase.addedBy, removeId: purchase.removable ? purchase.id : null })
      }
    }
    if (item.kind === 'loan' || item.kind === 'bill') {
      const type = item.kind === 'loan' ? `${item.name} EMI` : item.type
      const where = item.kind === 'bill' && item.type === item.name ? '' : item.name
      for (const payment of item.payments) add({ ...shared, where, key: payment.id, type, note: '', amount: payment.amount, on: payment.on })
      // Either person can take back a note, whoever wrote it.
      for (const payment of item.fromPartner) add({ ...shared, where, key: payment.id, type, note: payment.note, amount: payment.amount, on: payment.on, mine: !item.mine, removeId: item.mine || item.canAdd ? payment.id : null })
    }
  }
  return [...entries.values()].sort((left, right) => right.on.localeCompare(left.on))
}

/**
 * The entries that count as paid. Paying the bill of a shared card is left out, because its purchases are counted already.
 * Goals are left out too, because money put towards one has not been spent.
 */
function paidEntries(items: FamilyItem[], monthKey: string): FamilyEntry[] {
  const covered = new Set(items.flatMap((item) => item.kind === 'account' ? item.entries.filter((entry) => entry.covered).map((entry) => entry.id) : []))
  return familyEntries(items, monthKey).filter((entry) => !entry.income && !covered.has(entry.key))
}

/** Who paid what, by whose money it was. */
export function familyPaid(items: FamilyItem[], monthKey: string): { mine: bigint; theirs: bigint } {
  const paid = paidEntries(items, monthKey)
  return { mine: total(paid.filter((entry) => entry.mine).map((entry) => entry.amount)), theirs: total(paid.filter((entry) => !entry.mine).map((entry) => entry.amount)) }
}

/** What one of the two paid over some months, by type, largest first. */
export function familyPaidByType(months: { monthKey: string; items: FamilyItem[] }[], mine: boolean): { name: string; amount: string }[] {
  const types = new Map<string, bigint>()
  for (const { monthKey, items } of months) {
    for (const entry of paidEntries(items, monthKey)) if (entry.mine === mine) types.set(entry.type, (types.get(entry.type) ?? 0n) + parsePaise(entry.amount))
  }
  return [...types].sort(([leftName, left], [rightName, right]) => left === right ? leftName.localeCompare(rightName) : left > right ? -1 : 1).map(([name, amount]) => ({ name, amount: formatPaise(amount) }))
}

/** The dates that can be chosen when adding to an item in a month. Null when none can, as in a month that has not started. */
export function addableDays(item: Pick<FamilyItem, 'canAdd' | 'open' | 'addFrom' | 'addTo'>, monthKey: string): { first: string; last: string } | null {
  const first = `${monthKey}-01`
  const last = monthEnd(monthKey) < item.addTo ? monthEnd(monthKey) : item.addTo
  return item.canAdd && item.open && last >= first && (!item.addFrom || first >= item.addFrom) ? { first, last } : null
}
