import { paidOn, resolveType, type EntryDraft } from './ledger'

/** An account or card that two people use together. Each keeps what they add in their own ledger. */
export type Joint = {
  /** The other person. */
  name: string
  /** True for the one who made the account. Only they can change it. */
  mine: boolean
  /** The month it became joint, as its first day. */
  since: string
}

export type JointInvite = { id: string; account: string; name: string; username: string; /** True when the two are linked in Family already. */ linked: boolean }

/** What moved on a joint account. 'past' is what someone who left had moved, and 'statement' what only a bank statement shows. */
export type JointKind = 'spent' | 'bill' | 'received' | 'expected' | 'card-bill' | 'emi' | 'lent' | 'repaid' | 'moved-in' | 'moved-out' | 'past' | 'statement'

/** One thing the other person did, for the bell. */
export type JointNote = {
  id: string
  account: string
  accountName: string
  by: string
  action: 'added' | 'changed' | 'deleted' | 'joined' | 'stopped'
  kind: JointKind | null
  name: string | null
  amount: string | null
  /** The amount before a change. */
  was: string | null
  private: boolean
  on: string | null
  at: string
  seen: boolean
}

export type JointStatus = {
  /** An invite that is still open. It looks the same whether or not the username exists. `account` is an id. */
  sent: { id: string; account: string; username: string }[]
  received: JointInvite[]
  notes: JointNote[]
}

/** An entry on a joint account, as both people see it. */
export type JointEntry = {
  id: string
  mine: boolean
  /** Null for what a bank statement shows. */
  by: string | null
  kind: JointKind
  name: string
  note: string
  amount: string
  on: string
  income: boolean
  /** It has not moved any money yet. */
  waiting: boolean
  private: boolean
}

/** What an entry is called when it has no name of its own, or when only the one who added it may see that. */
const KINDS: Record<JointKind, string> = {
  spent: 'a payment', bill: 'a bill', received: 'income', expected: 'expected income', 'card-bill': 'a credit card bill payment', emi: 'an EMI payment',
  lent: 'money lent', repaid: 'money paid back', 'moved-in': 'money moved in', 'moved-out': 'money moved out', past: 'earlier entries', statement: 'a bank statement',
}

/** "Priya added Groceries ₹1,200.00 on HDFC Joint", without the name, which the bell shows apart. */
export function noteText(note: JointNote, money: (value: string) => string): string {
  if (note.action === 'joined') return `joined ${note.accountName}. You can both add to it now.`
  if (note.action === 'stopped') return `stopped sharing ${note.accountName}.`
  const amount = note.amount === null ? '' : money(note.amount)
  const where = `on ${note.accountName}`
  const what = note.private ? 'a private entry' : note.name?.trim() || KINDS[note.kind ?? 'spent']
  if (note.action === 'changed' && note.was !== null) return `changed ${what} from ${money(note.was)} to ${amount} ${where}`
  return `${note.action} ${what}${note.private ? ' of' : ''} ${amount} ${where}`
}

/** The line of an entry in the list of a joint account. */
export function entryTitle(entry: JointEntry): string {
  if (entry.private && !entry.mine) return 'Private'
  const name = entry.name.trim()
  switch (entry.kind) {
    case 'card-bill': return name ? `${name} bill payment` : 'Credit card bill payment'
    case 'emi': return name ? `${name} EMI` : 'EMI payment'
    case 'lent': return name ? `Lent to ${name}` : 'Money lent'
    case 'repaid': return name ? `Paid back by ${name}` : 'Money paid back'
    case 'moved-in': return 'Moved in'
    case 'moved-out': return 'Moved out'
    case 'past': return entry.income ? 'Received while this was joint' : 'Spent while this was joint'
    case 'statement': return 'Account statement, not itemised'
    default: return name || 'Entry'
  }
}

/** Who added it, for its line in the list. */
export const entryBy = (entry: JointEntry): string => entry.mine ? 'You' : entry.by ?? ''

/**
 * What a new entry takes from or puts into a joint account at once, to ask the other person's entries about. Null when it moves
 * nothing yet, such as a bill that is still to pay.
 */
export function movesAtOnce(draft: EntryDraft, today: string): { account: string; amount: string; on: string; income: boolean } | null {
  const amount = draft.amount.trim()
  if (!draft.account || !/^\d+(\.\d{1,2})?$/.test(amount)) return null
  const at = (on: string, income = false) => ({ account: draft.account, amount, on, income })
  const date = draft.date || draft.dueDate || today
  switch (resolveType(draft.type, draft.flow)) {
    case 'Income': case 'Investment Credit': case 'Refund': return draft.status === 'received' || draft.status === 'paid' ? at(draft.actualDate || date, true) : null
    case 'Transfer': case 'Receivable': case 'Loan EMI': case 'Card Bill Payment': return at(date)
    case 'Card Expense': case 'Repayment Received': return null
    default: return draft.status === 'paid' ? at(paidOn(draft, true, today)) : null
  }
}

/** Someone's own accounts, which is where a loan, a savings pot or a bank statement can be. */
export const ownAccounts = <T extends { joint?: Joint | null }>(accounts: T[]): T[] => accounts.filter((account) => !account.joint || account.joint.mine)
