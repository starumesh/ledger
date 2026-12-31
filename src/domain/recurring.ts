import { formatDate } from '../lib/format'
import { purchaseDateOf } from './cardPurchase'
import { investmentKindOf, isInvestmentReturn } from './investments'
import { resolveType, type Flow } from './ledger'
import { formatPaise, parsePaise } from './money'

/** How often something repeats. Weekly is only on older ones. */
export type Cadence = 'weekly' | 'monthly' | 'quarterly' | 'half_yearly' | 'yearly'

export const CADENCES: { id: Exclude<Cadence, 'weekly'>; name: string; label: string; months: number }[] = [
  { id: 'monthly', name: 'Monthly', label: 'Every month', months: 1 },
  { id: 'quarterly', name: 'Quarterly', label: 'Every 3 months', months: 3 },
  { id: 'half_yearly', name: 'Half-yearly', label: 'Every 6 months', months: 6 },
  { id: 'yearly', name: 'Yearly', label: 'Every year', months: 12 },
]

/** "Every 3 months". */
export const everyLabel = (cadence: Cadence) => CADENCES.find((item) => item.id === cadence)?.label ?? 'Every week'

/** Something that adds its own entry each time it falls due. */
export type RecurringRule = {
  id: string
  kind: 'expense' | 'income'
  cadence: Cadence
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
  /** Whether new entries start private in Family. Missing until the database keeps it apart from the entries there are. */
  startsPrivate?: boolean
  /** Set on a card EMI. src/domain/cardEmi.ts says what it means. */
  emi?: { left: string; months: number; since?: string } | null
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

type Schedule = Pick<RecurringRule, 'cadence' | 'dayOfMonth' | 'startDate'>

/** The dates it falls on, from one day through another. Mirrors add_recurring_entries in the database. */
export function occurrences(rule: Schedule, from: string, through: string, most = 1200): string[] {
  const [year, month, start] = rule.startDate.split('-').map(Number)
  const day = rule.dayOfMonth ?? start
  const months = CADENCES.find((item) => item.id === rule.cadence)?.months
  const at = (step: number) => {
    if (!months) return new Date(Date.UTC(year, month - 1, start + 7 * step)).toISOString().slice(0, 10)
    const last = new Date(Date.UTC(year, month + months * step, 0)).getUTCDate()
    return new Date(Date.UTC(year, month - 1 + months * step, Math.min(day, last))).toISOString().slice(0, 10)
  }
  const days: string[] = []
  for (let step = 0; days.length < most; step += 1) {
    const next = at(step)
    if (next > through) break
    if (next >= from) days.push(next)
  }
  return days
}

/** The next day it falls on, today included. */
export function nextDue(rule: Schedule, today: string): string {
  return occurrences(rule, today, '9999-12-31', 1)[0]
}

/** How often and when, as the person fills it in. Monthly ones ask for a day, and the others for their next date. */
export type ScheduleDraft = { cadence: Cadence; day: string; next: string }

export function startSchedule(rule: Schedule, today: string): ScheduleDraft {
  return { cadence: rule.cadence, day: String(rule.dayOfMonth ?? Number(rule.startDate.slice(8, 10))), next: nextDue(rule, today) }
}

export function scheduleError(draft: ScheduleDraft, today: string): string {
  if (draft.cadence === 'monthly') return /^\d{1,2}$/.test(draft.day) && Number(draft.day) >= 1 && Number(draft.day) <= 31 ? '' : 'Choose a day from 1 to 31.'
  if (draft.cadence === 'weekly') return ''
  return !draft.next ? 'Enter the next payment date.' : draft.next < today ? 'Choose a next payment date that is not in the past.' : ''
}

/** What to save for a changed schedule. `next` is null when it carries on from the dates it already has. */
export function changedSchedule(rule: Schedule, draft: ScheduleDraft, today: string): { cadence: Cadence; next: string | null; dayOfMonth: number | null } {
  const before = startSchedule(rule, today)
  if (draft.cadence === 'monthly') return { cadence: 'monthly', dayOfMonth: Number(draft.day), next: rule.cadence === 'monthly' ? null : nextOnDay(Number(draft.day), today) }
  if (draft.cadence === rule.cadence && draft.next === before.next) return { cadence: rule.cadence, dayOfMonth: rule.dayOfMonth, next: null }
  return { cadence: draft.cadence, dayOfMonth: Number(draft.next.slice(8, 10)), next: draft.next }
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

/** What waits to be confirmed in a month, oldest first. What is not confirmed stays in its own month. */
export function waitingEntries(expenses: ExpenseLike[], income: IncomeLike[], marks: RecurringMarks, links: Links | undefined, month: string): WaitingEntry[] {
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
    .filter((entry) => entry.mark && entry.open && entry.date.startsWith(monthKey))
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

/** "Every month on the 5th", or "Every 6 months on 10 Mar and 10 Sep". Days past the 28th fall on the last day of shorter months. */
export function repeatsOn(rule: Pick<RecurringRule, 'cadence' | 'dayOfMonth' | 'startDate'>): string {
  if (rule.cadence === 'weekly') return 'Every week'
  if (rule.cadence !== 'monthly') {
    // The dates within one year, in calendar order.
    const year = Number(rule.startDate.slice(0, 4)) + 1
    const dates = occurrences(rule, `${year}-01-01`, `${year}-12-31`).map((date) => formatDate(date, date))
    return `Every ${rule.cadence === 'yearly' ? 'year' : rule.cadence === 'half_yearly' ? '6 months' : '3 months'} on ${dates.slice(0, -1).join(', ')}${dates.length > 1 ? ' and ' : ''}${dates.at(-1)}`
  }
  return `Every month on the ${ordinal(rule.dayOfMonth ?? Number(rule.startDate.slice(8, 10)))}`
}
