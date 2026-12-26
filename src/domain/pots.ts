import type { IconName } from '../components/icons'
import { INVESTMENT_KINDS, type Investment } from './investments'
import { formatPaise, parsePaise } from './money'
import { accountMonth, monthEnd, type AccountMovement } from './monthCards'
import { hasEnded, nextOnDay, type RecurringRule } from './recurring'

/** Money the person already has, set aside for one goal. It is a label on that money, so no balance changes. */
export type Pot = {
  id: string
  name: string
  icon: IconName
  target: string
  targetDate: string
  /** Asked about each month under To confirm. Empty when there is none. */
  monthlyAmount: string
  monthlyDay: number | null
  monthlyAccountId: string | null
  /** The first day to ask about. */
  monthlyFrom: string
  status: 'saving' | 'achieved' | 'closed'
  /** The person chose to go on saving past the target. */
  keepSaving: boolean
  createdOn: string
  endedOn: string
}

export type PotMove = {
  id: string
  potId: string
  kind: 'in' | 'out' | 'reduced' | 'moved' | 'skipped' | 'linked' | 'unlinked'
  accountId: string | null
  /** Below zero when money leaves the pot. */
  amount: string
  otherPotId: string | null
  investmentName: string
  /** The month a monthly amount was confirmed or skipped for, such as 2027-01-01. */
  month: string
  on: string
}

/** Moves are newest first. `links` has the pot that each linked investment counts towards. */
export type PotBook = { pots: Pot[]; moves: PotMove[]; links: Map<string, string> }

export type PotHolding = { investment: Investment; value: bigint }

export const POT_ICONS: { id: IconName; label: string }[] = [
  { id: 'target', label: 'Goal' },
  { id: 'shield', label: 'Emergency' },
  { id: 'plane', label: 'Travel' },
  { id: 'home', label: 'Home' },
  { id: 'car', label: 'Vehicle' },
  { id: 'book', label: 'Education' },
  { id: 'health', label: 'Health' },
  { id: 'gift', label: 'Gift' },
  { id: 'phone', label: 'Gadget' },
  { id: 'bag', label: 'Shopping' },
]

export type PotFigures = {
  /** What is set aside from each account, for those with anything left in the pot. */
  accounts: { accountId: string; amount: bigint }[]
  /** Linked investments. A closed one is listed but no longer counts. */
  holdings: PotHolding[]
  saved: bigint
  target: bigint
  left: bigint
  /** From 0 to 100, and 100 only once the target is reached. */
  percent: number
  reached: boolean
}

const total = (values: bigint[]) => values.reduce((sum, value) => sum + value, 0n)

export function potFigures(pot: Pot, book: PotBook, holdings: PotHolding[]): PotFigures {
  const byAccount = new Map<string, bigint>()
  for (const move of book.moves) {
    if (move.potId === pot.id && move.accountId) byAccount.set(move.accountId, (byAccount.get(move.accountId) ?? 0n) + parsePaise(move.amount))
  }
  const accounts = [...byAccount].filter(([, amount]) => amount > 0n).map(([accountId, amount]) => ({ accountId, amount })).sort((left, right) => (right.amount > left.amount ? 1 : right.amount < left.amount ? -1 : 0))
  const linked = holdings.filter((holding) => book.links.get(holding.investment.id) === pot.id)
  const saved = total(accounts.map((item) => item.amount)) + total(linked.filter((holding) => holding.investment.enabled).map((holding) => holding.value))
  const target = parsePaise(pot.target)
  const reached = saved >= target
  return { accounts, holdings: linked, saved, target, left: reached ? 0n : target - saved, percent: reached ? 100 : Number((saved * 100n) / target), reached }
}

/** What each account holds today, by id. Null when the account opens later. */
export function accountBalances(accounts: { id: string; openingBalance: string; openingOn: string }[], movements: AccountMovement[], today: string): Map<string, bigint | null> {
  return new Map(accounts.map((account) => [account.id, accountMonth(account, movements, today.slice(0, 7), today).balance]))
}

export type AccountUse = { accountId: string; balance: bigint; setAside: bigint; free: bigint; short: bigint }

/** How much of an account is set aside in pots, what is free to spend, and what is missing when it holds less than that. */
export function accountUse(accountId: string, balances: Map<string, bigint | null>, book: PotBook): AccountUse {
  const balance = balances.get(accountId) ?? 0n
  const holds = balance > 0n ? balance : 0n
  const setAside = total(book.moves.filter((move) => move.accountId === accountId).map((move) => parsePaise(move.amount)))
  return { accountId, balance, setAside, free: holds > setAside ? holds - setAside : 0n, short: setAside > holds ? setAside - holds : 0n }
}

/** Accounts that hold less than what is set aside from them. */
export function shortAccounts(balances: Map<string, bigint | null>, book: PotBook): AccountUse[] {
  const used = [...new Set(book.moves.flatMap((move) => move.accountId ?? []))]
  return used.map((accountId) => accountUse(accountId, balances, book)).filter((use) => use.short > 0n)
}

/** Every date a payment on this day of the month falls on, from one day through another. */
export function dueDays(day: number, from: string, through: string): string[] {
  const days: string[] = []
  for (let next = nextOnDay(day, from); next <= through && days.length < 1200;) {
    days.push(next)
    next = nextOnDay(day, dayAfter(monthEnd(next.slice(0, 7))))
  }
  return days
}

function dayAfter(iso: string): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
}

/** Whole months from today to a later date. A target date this close still counts as one month of saving. */
export function monthsLeft(today: string, targetDate: string): number {
  const [year, month, day] = today.split('-').map(Number)
  const [toYear, toMonth, toDay] = targetDate.split('-').map(Number)
  return Math.max(1, (toYear - year) * 12 + toMonth - month - (toDay < day ? 1 : 0))
}

export type PotPace = {
  /** What to save each month from now, in whole rupees. */
  perMonth: bigint
  state: 'on-track' | 'behind' | 'late'
}

const answeredMonths = (pot: Pot, book: PotBook) => new Set(book.moves.filter((move) => move.potId === pot.id && move.month).map((move) => move.month.slice(0, 7)))

/**
 * How a pot with a target date is doing. With monthly amounts, of its own or going into its investments, it is on track
 * when they reach the target in time. Without any, it is compared with saving evenly since the pot was made.
 */
export function potPace(pot: Pot, figures: PotFigures, book: PotBook, rules: RecurringRule[], today: string): PotPace | null {
  if (!pot.targetDate || figures.reached || pot.status !== 'saving') return null
  if (pot.targetDate < today) return { perMonth: figures.left, state: 'late' }
  const months = BigInt(monthsLeft(today, pot.targetDate))
  const perMonth = ((figures.left + months * 100n - 1n) / (months * 100n)) * 100n
  const answered = answeredMonths(pot, book)
  const own = pot.monthlyAmount ? parsePaise(pot.monthlyAmount) * BigInt(dueDays(pot.monthlyDay!, pot.monthlyFrom, pot.targetDate).filter((day) => !answered.has(day.slice(0, 7))).length) : 0n
  const invested = total(figures.holdings.filter((holding) => holding.investment.enabled).map(({ investment }) => comingIn(investment, rules, pot.targetDate, today)))
  const planned = own + invested
  if (planned > 0n || pot.monthlyAmount) return { perMonth, state: planned >= figures.left ? 'on-track' : 'behind' }
  const start = Date.parse(pot.createdOn)
  const length = Date.parse(pot.targetDate) - start
  const share = length > 0 ? Math.min(1, (Date.parse(today) - start) / length) : 1
  return { perMonth, state: Number(figures.saved) >= Number(figures.target) * share ? 'on-track' : 'behind' }
}

/** What an investment's monthly payments add to it by a date. */
function comingIn(investment: Investment, rules: RecurringRule[], by: string, today: string): bigint {
  const own = rules.filter((rule) => rule.investmentId === investment.id && rule.kind === 'expense' && rule.cadence === 'monthly' && rule.enabled && !hasEnded(rule, today))
  if (own.length) {
    return total(own.map((rule) => parsePaise(rule.amount) * BigInt(dueDays(rule.dayOfMonth ?? Number(rule.startDate.slice(8, 10)), rule.startDate > today ? rule.startDate : today, rule.endDate && rule.endDate < by ? rule.endDate : by).length)))
  }
  return investment.monthlyAmount && !rules.some((rule) => rule.investmentId === investment.id) ? parsePaise(investment.monthlyAmount) * BigInt(monthsLeft(today, by)) : 0n
}

export type PotMonth = { pot: Pot; month: string; date: string; amount: string; accountId: string | null }

/**
 * Monthly amounts that wait for an answer, oldest first. The current month also lists what is left from earlier ones.
 * A pot that has reached its target asks no more, unless the person chose to go on saving.
 */
export function waitingPotMonths(book: PotBook, holdings: PotHolding[], month: string, today: string): PotMonth[] {
  const monthKey = month.slice(0, 7)
  return book.pots.flatMap((pot): PotMonth[] => {
    if (pot.status !== 'saving' || !pot.monthlyAmount) return []
    const figures = potFigures(pot, book, holdings)
    if (figures.reached && !pot.keepSaving) return []
    const answered = answeredMonths(pot, book)
    const monthly = parsePaise(pot.monthlyAmount)
    // The last one only asks for what is still missing.
    const amount = formatPaise(!pot.keepSaving && figures.left < monthly ? figures.left : monthly)
    return dueDays(pot.monthlyDay!, pot.monthlyFrom, monthEnd(monthKey))
      .filter((date) => !answered.has(date.slice(0, 7)) && (date.startsWith(monthKey) || monthKey === today.slice(0, 7)))
      .map((date) => ({ pot, month: `${date.slice(0, 7)}-01`, date, amount, accountId: pot.monthlyAccountId }))
  }).sort((left, right) => left.date.localeCompare(right.date) || left.pot.name.localeCompare(right.pot.name))
}

/** Whether an investment's money can be out by the target date. Null when there is nothing to warn about. */
export function unlockWarning(investment: Investment, targetDate: string): 'too-late' | 'unknown' | null {
  if (!targetDate || !investment.enabled) return null
  if (investment.maturesOn) return investment.maturesOn > targetDate ? 'too-late' : null
  // These stay locked for years, so a missing date is worth pointing out.
  return ['fd', 'rd', 'nsc', 'ppf'].includes(investment.kind) ? 'unknown' : null
}

export const kindName = (investment: Investment) => (investment.kind === 'other' && investment.section) || INVESTMENT_KINDS.find((kind) => kind.id === investment.kind)!.entry
