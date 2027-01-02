import { withDigits, type Numbered } from './lastFour'

/*
 * Insights by account, card, person and loan. The database gives every entry of the period as one row for each thing that
 * happened, and this adds them up for the items picked. None picked stands for all of them.
 */

export type ItemKind = 'accounts' | 'cards' | 'people' | 'loans'

export type EntryKind =
  | 'received' | 'paid' | 'invested' | 'card-bill' | 'emi' | 'lent' | 'repaid' | 'moved'
  /** What an account statement shows beyond the entries. */
  | 'statement-in' | 'statement-out'
  | 'purchase'
  /** An expense with a person, whole and on its own date. Paying it is a separate 'paid' row. */
  | 'bill'

export type ItemEntry = {
  id: string
  kind: EntryKind
  day: string
  amount: bigint
  name: string
  notes: string
  category: string
  accountId: string | null
  /** The account that money was moved to. */
  toAccountId: string | null
  cardId: string | null
  loanId: string | null
  person: string | null
  principal: bigint
  interest: bigint
  /** It added itself and is still to be confirmed. */
  waiting: boolean
}

type Saved = Numbered & { id: string; enabled: boolean }

export type ItemData = {
  /** The day the balances are for. */
  asOf: string
  entries: ItemEntry[]
  /** The balance is null before the account opened. */
  accounts: (Saved & { openingOn: string; /** The other person, for a joint account. */ joint?: string | null; balance: bigint | null })[]
  cards: (Saved & { /** The other person, for a shared card. */ joint?: string | null; owed: bigint })[]
  loans: (Saved & { owed: bigint; emisLeft: number })[]
  /** Everyone money was lent to by then, and what they still owe. */
  people: { name: string; owed: bigint }[]
}

/** Something to pick. A person is known by name. */
export type Item = { id: string; name: string; amount: bigint; /** What someone still owes, when nothing was spent with them. */ owes: bigint }

const isSpending = (entry: ItemEntry) => entry.kind === 'purchase' || entry.kind === 'bill'
const COMES_IN: EntryKind[] = ['received', 'repaid', 'statement-in']
const sum = <T>(rows: T[], amount: (row: T) => bigint) => rows.reduce((total, row) => total + amount(row), 0n)

/** Whether an entry counts for one item. Money from before an account opened is part of its opening balance. */
function belongs(kind: ItemKind, data: ItemData, entry: ItemEntry, has: (id: string) => boolean): boolean {
  if (kind === 'cards') return entry.cardId !== null && has(entry.cardId)
  if (kind === 'loans') return entry.loanId !== null && has(entry.loanId)
  if (kind === 'people') return entry.person !== null && has(entry.person)
  return touches(data, entry, entry.accountId, has) || touches(data, entry, entry.toAccountId, has)
}

function touches(data: ItemData, entry: ItemEntry, accountId: string | null, has: (id: string) => boolean): boolean {
  if (accountId === null || !has(accountId)) return false
  const account = data.accounts.find((item) => item.id === accountId)
  return account !== undefined && entry.day >= account.openingOn
}

const chosen = (picked: string[]) => {
  const ids = new Set(picked)
  return (id: string) => ids.size === 0 || ids.has(id)
}

/** The entries of the items picked, newest first. */
export function entriesOf(kind: ItemKind, data: ItemData, picked: string[]): ItemEntry[] {
  const has = chosen(picked)
  return data.entries.filter((entry) => belongs(kind, data, entry, has))
}

/** What ranks an item: spent from an account, bought on a card, spent with a person, or paid on a loan. */
function mainAmount(kind: ItemKind, entries: ItemEntry[]): bigint {
  const counts = (entry: ItemEntry) => kind === 'accounts' ? entry.kind === 'paid' || entry.kind === 'statement-out' : kind === 'cards' ? entry.kind === 'purchase' : kind === 'people' ? isSpending(entry) : entry.kind === 'emi'
  return sum(entries.filter(counts), (entry) => entry.amount)
}

/** Everything that can be picked, largest first. What is switched off or paid off shows only when it has entries or is picked. */
export function itemsOf(kind: ItemKind, data: ItemData, picked: string[]): Item[] {
  const names = new Map<string, { name: string; show: boolean; owes: bigint }>()
  if (kind === 'people') {
    for (const entry of data.entries) if (entry.person) names.set(entry.person, { name: entry.person, show: true, owes: 0n })
    for (const { name, owed } of data.people) names.set(name, { name, show: owed > 0n || names.has(name), owes: owed })
    for (const name of picked) names.set(name, { name, show: true, owes: names.get(name)?.owes ?? 0n })
  } else for (const item of data[kind]) names.set(item.id, { name: withDigits(item), show: item.enabled || picked.includes(item.id), owes: 0n })
  return [...names]
    .map(([id, { name, show, owes }]) => {
      const entries = entriesOf(kind, data, [id])
      const amount = mainAmount(kind, entries)
      return { id, name, amount, owes: amount === 0n ? owes : 0n, show: show || entries.length > 0 }
    })
    .filter((item) => item.show)
    .sort((left, right) => (right.amount > left.amount ? 1 : right.amount < left.amount ? -1 : 0) || (right.owes > left.owes ? 1 : right.owes < left.owes ? -1 : 0) || left.name.localeCompare(right.name))
    .map(({ id, name, amount, owes }) => ({ id, name, amount, owes }))
}

export type AccountFigures = { received: bigint; spent: bigint; bills: bigint; invested: bigint; lent: bigint; movedIn: bigint; movedOut: bigint; balance: bigint | null }

/** Received less everything that went out is what the balance changed by. Money moved between two of the accounts is neither. */
export function accountFigures(data: ItemData, picked: string[]): AccountFigures {
  const has = chosen(picked)
  const entries = entriesOf('accounts', data, picked)
  const total = (...kinds: EntryKind[]) => sum(entries.filter((entry) => kinds.includes(entry.kind)), (entry) => entry.amount)
  const moved = entries.filter((entry) => entry.kind === 'moved')
  const leaves = (entry: ItemEntry) => touches(data, entry, entry.accountId, has)
  const arrives = (entry: ItemEntry) => touches(data, entry, entry.toAccountId, has)
  // An account that is switched off counts only when it is picked, as in available cash.
  const balances = data.accounts.filter((account) => picked.length ? has(account.id) : account.enabled).flatMap((account) => account.balance ?? [])
  return {
    received: total(...COMES_IN),
    spent: total('paid', 'statement-out'),
    bills: total('card-bill', 'emi'),
    invested: total('invested'),
    lent: total('lent'),
    movedIn: sum(moved.filter((entry) => arrives(entry) && !leaves(entry)), (entry) => entry.amount),
    movedOut: sum(moved.filter((entry) => leaves(entry) && !arrives(entry)), (entry) => entry.amount),
    balance: balances.length ? sum(balances, (balance) => balance) : null,
  }
}

export type CardFigures = { purchases: bigint; paid: bigint; owed: bigint }

export function cardFigures(data: ItemData, picked: string[]): CardFigures {
  const has = chosen(picked)
  const entries = entriesOf('cards', data, picked)
  return {
    purchases: mainAmount('cards', entries),
    paid: sum(entries.filter((entry) => entry.kind === 'card-bill'), (entry) => entry.amount),
    owed: sum(data.cards.filter((card) => has(card.id)), (card) => card.owed),
  }
}

export type PersonFigures = { spent: bigint; lent: bigint; repaid: bigint; owed: bigint }

export function personFigures(data: ItemData, picked: string[]): PersonFigures {
  const has = chosen(picked)
  const entries = entriesOf('people', data, picked)
  const total = (kind: EntryKind) => sum(entries.filter((entry) => entry.kind === kind), (entry) => entry.amount)
  return { spent: mainAmount('people', entries), lent: total('lent'), repaid: total('repaid'), owed: sum(data.people.filter((person) => has(person.name)), (person) => person.owed) }
}

export type LoanFigures = { paid: bigint; principal: bigint; interest: bigint; owed: bigint; emisLeft: number }

export function loanFigures(data: ItemData, picked: string[]): LoanFigures {
  const has = chosen(picked)
  const entries = entriesOf('loans', data, picked)
  const loans = data.loans.filter((loan) => has(loan.id))
  return {
    paid: mainAmount('loans', entries),
    principal: sum(entries, (entry) => entry.principal),
    interest: sum(entries, (entry) => entry.interest),
    owed: sum(loans, (loan) => loan.owed),
    emisLeft: loans.reduce((total, loan) => total + loan.emisLeft, 0),
  }
}

/** What the spending on cards or with people went on, largest first. An entry without a category goes by its type. */
export function categoriesOf(kind: 'cards' | 'people', data: ItemData, picked: string[]): { name: string; amount: bigint }[] {
  const totals = new Map<string, bigint>()
  for (const entry of entriesOf(kind, data, picked).filter(isSpending)) {
    const name = (entry.category || entry.name).trim()
    totals.set(name, (totals.get(name) ?? 0n) + entry.amount)
  }
  return [...totals].map(([name, amount]) => ({ name, amount })).sort((left, right) => (right.amount > left.amount ? 1 : right.amount < left.amount ? -1 : 0) || left.name.localeCompare(right.name))
}

/** The two amounts that the chart shows for each month from start to end: in and spent, bought and paid, spent and lent, or principal and interest. */
export function monthsOf(kind: ItemKind, data: ItemData, picked: string[], start: string, end: string): { start: string; amounts: [bigint, bigint] }[] {
  const months: { start: string; amounts: [bigint, bigint] }[] = []
  for (let year = Number(start.slice(0, 4)), month = Number(start.slice(5, 7)); ; month += 1) {
    if (month > 12) { year += 1; month = 1 }
    const key = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
    if (key > end.slice(0, 7)) return months
    const of = { ...data, entries: data.entries.filter((entry) => entry.day.startsWith(key)) }
    const account = () => accountFigures(of, picked)
    const card = () => cardFigures(of, picked)
    const person = () => personFigures(of, picked)
    const loan = () => loanFigures(of, picked)
    months.push({
      start: `${key}-01`,
      amounts: kind === 'accounts' ? [account().received, account().spent] : kind === 'cards' ? [card().purchases, card().paid] : kind === 'people' ? [person().spent, person().lent] : [loan().principal, loan().interest],
    })
  }
}
