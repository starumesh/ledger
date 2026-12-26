import { formatDate } from '../lib/format'
import { purchaseDateOf } from './cardPurchase'
import { investmentKindOf, isInvestmentReturn } from './investments'
import { resolveType, type Flow } from './ledger'
import { formatPaise, parsePaise } from './money'

/** Something that adds its own entry each month. Older ones can also be weekly or yearly. */
export type RecurringRule = {
  id: string
  kind: 'expense' | 'income'
  cadence: 'weekly' | 'monthly' | 'yearly'
  startDate: string
  endDate: string | null
  dayOfMonth: number | null
  name: string
  amount: string
  notes: string | null
  accountId: string | null
  cardId: string | null
  investmentId: string | null
  enabled: boolean
}

/** The entry type that subscriptions added in Settings are saved with. */
export const SUBSCRIPTION = 'Subscription'

/** Whether it is a subscription, added in Settings or from an entry. */
export function isSubscription(rule: Pick<RecurringRule, 'kind' | 'name'>): boolean {
  return rule.kind === 'expense' && /^subscriptions?$/i.test(rule.name.trim())
}

/** Investment payments and returns are set up on the Investments screen. */
export function isInvestmentRule(rule: Pick<RecurringRule, 'kind' | 'name' | 'investmentId'>): boolean {
  return rule.investmentId !== null || (rule.kind === 'expense' ? investmentKindOf(rule.name) !== null : isInvestmentReturn(rule.name))
}

/** Where the person changes or stops something that repeats. */
export function whereToManage(rule: Pick<RecurringRule, 'kind' | 'name' | 'investmentId'>): string {
  return isInvestmentRule(rule) ? 'the investment itself on the Investments screen' : 'Recurring entries in Settings'
}

export function hasEnded(rule: Pick<RecurringRule, 'endDate'>, today: string): boolean {
  return rule.endDate !== null && rule.endDate < today
}

/** The first date on or after `from` that falls on this day of the month, or on the last day of a shorter month. */
export function nextOnDay(day: number, from: string): string {
  const [year, month] = from.split('-').map(Number)
  const inMonth = (offset: number) => {
    const last = new Date(Date.UTC(year, month + offset, 0)).getUTCDate()
    return new Date(Date.UTC(year, month - 1 + offset, Math.min(day, last))).toISOString().slice(0, 10)
  }
  return inMonth(0) >= from ? inMonth(0) : inMonth(1)
}

/** What goes into a holding each month: its repeating payments, or the monthly amount typed in for it when none has been set up. */
export function monthlyInto(holding: { id: string; monthlyAmount: string }, rules: RecurringRule[], today: string): string {
  const own = rules.filter((rule) => rule.investmentId === holding.id && rule.kind === 'expense' && rule.cadence === 'monthly' && rule.enabled)
  const running = own.filter((rule) => !hasEnded(rule, today))
  if (running.length) return formatPaise(running.reduce((sum, rule) => sum + parsePaise(rule.amount), 0n))
  return own.length ? '' : holding.monthlyAmount
}

/** The entries that belong to a recurring one, by id. True while an entry it added has not been confirmed. */
export type RecurringMarks = { expenses: Map<string, boolean>; income: Map<string, boolean> }

export type WaitingEntry = {
  id: string
  table: 'expense' | 'income'
  type: string
  notes: string
  amount: string
  date: string
  accountId: string | null
  cardId: string | null
  investmentId: string | null
  /** An entry typed in by hand for the same month that looks like the same money. */
  twin: { date: string; amount: string } | null
}

type ExpenseLike = { id: string; name: string; notes: string | null; amount: string; amountPaid: string; paymentMethod: string; purchaseDate?: string | null; billingDate: string; dueDate: string | null; accountId: string | null; cardId: string | null }
type IncomeLike = { id: string; source: string; notes: string | null; description: string | null; expectedAmount: string; expectedDate: string; status: string; accountId: string | null }
type Links = { expenses: Map<string, { investmentId: string }>; income: Map<string, { investmentId: string }> }

const plain = (text: string | null | undefined) => (text ?? '').trim().toLowerCase()

/** What waits to be confirmed in a month, oldest first. The current month also lists what is left from earlier ones. */
export function waitingEntries(expenses: ExpenseLike[], income: IncomeLike[], marks: RecurringMarks, links: Links | undefined, month: string, today: string): WaitingEntry[] {
  const all = [
    ...expenses.map((row) => ({
      id: row.id, table: 'expense' as const, type: row.name, notes: plain(row.notes) === plain(row.name) ? '' : (row.notes ?? '').trim(), amount: row.amount,
      date: row.paymentMethod === 'credit_card' ? purchaseDateOf(row) : row.dueDate ?? row.billingDate,
      accountId: row.accountId, cardId: row.cardId, investmentId: links?.expenses.get(row.id)?.investmentId ?? null,
      mark: marks.expenses.get(row.id), open: Number(row.amountPaid) === 0,
    })),
    ...income.map((row) => ({
      id: row.id, table: 'income' as const, type: row.source, notes: plain(row.notes || row.description) === plain(row.source) ? '' : (row.notes || row.description || '').trim(), amount: row.expectedAmount,
      date: row.expectedDate,
      accountId: row.accountId, cardId: null, investmentId: links?.income.get(row.id)?.investmentId ?? null,
      mark: marks.income.get(row.id), open: row.status !== 'received',
    })),
  ]
  const monthKey = month.slice(0, 7)
  const typedIn = all.filter((entry) => entry.mark === undefined)
  return all
    .filter((entry) => entry.mark && entry.open && (entry.date.startsWith(monthKey) || (monthKey === today.slice(0, 7) && entry.date < month)))
    .sort((left, right) => left.date.localeCompare(right.date) || left.type.localeCompare(right.type))
    .map(({ mark: _mark, open: _open, ...entry }) => {
      const twin = typedIn.find((other) => other.table === entry.table && (plain(other.type) === plain(entry.type) || entry.cardId !== null) && other.date.slice(0, 7) === entry.date.slice(0, 7)
        && other.cardId === entry.cardId && (!other.investmentId || !entry.investmentId || other.investmentId === entry.investmentId)
        && (plain(other.notes) && plain(entry.notes) ? plain(other.notes) === plain(entry.notes) : Number(other.amount) === Number(entry.amount)))
      return { ...entry, twin: twin ? { date: twin.date, amount: twin.amount } : null }
    })
}

/** The day to record a confirmed entry on: its own day, or today when that is still ahead. */
export function confirmDate(entry: Pick<WaitingEntry, 'date'>, today: string): string {
  return entry.date < today ? entry.date : today
}

/** Whether an entry can repeat. EMIs and card bills come from the loan and the card, and the rest are one-off by nature. */
export function canRepeat(type: string, flow: Flow): boolean {
  return ['Expense', 'Other Payment', 'Card Expense', 'Income', 'Investment Credit', 'custom'].includes(resolveType(type, flow))
}

/** A loan whose EMI already shows every month and looks like the money about to repeat. */
export function loanAlreadyRepeating<T extends { name: string; emiAmount: string; status: string }>(loans: T[], entry: { type: string; notes: string; amount: string }): T | undefined {
  const active = loans.filter((loan) => loan.status === 'active')
  const text = `${plain(entry.type)} ${plain(entry.notes)}`
  return active.find((loan) => plain(loan.name) !== '' && text.includes(plain(loan.name)))
    ?? active.find((loan) => Number(entry.amount) > 0 && Number(loan.emiAmount) === Number(entry.amount))
    ?? (/\b(emi|loan)\b/.test(text) ? active[0] : undefined)
}

function ordinal(day: number): string {
  const suffix = day % 100 >= 11 && day % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][day % 10] ?? 'th'
  return `${day}${suffix}`
}

/** "Every month on the 5th". Days past the 28th fall on the last day of shorter months. */
export function repeatsOn(rule: Pick<RecurringRule, 'cadence' | 'dayOfMonth' | 'startDate'>): string {
  if (rule.cadence === 'weekly') return 'Every week'
  if (rule.cadence === 'yearly') return `Every year on ${formatDate(rule.startDate, rule.startDate)}`
  return `Every month on the ${ordinal(rule.dayOfMonth ?? Number(rule.startDate.slice(8, 10)))}`
}
