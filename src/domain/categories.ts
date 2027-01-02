import { entryOptions, investmentEntry, resolveType } from './ledger'
import { addDays } from './reminders'
import { monthEnd } from './monthCards'
import { monthLabel, shiftMonth } from '../lib/format'

/*
 * Spending by category. An expense counts whole and once: on its own date, or on the day it was bought for a card purchase.
 * The database says which entries count, in category_expenses.
 */

export type CategoryEntry = {
  id: string
  day: string
  amount: bigint
  name: string
  notes: string
  /** Null while it is not sorted. */
  categoryId: string | null
  person: string | null
  accountId: string | null
  cardId: string | null
  /** Who it was for, if anyone is chosen. */
  tagId: string | null
}

/** From a month on, until a later one. A null amount means none. */
export type CategoryLimit = { categoryId: string; fromMonth: string; amount: bigint | null }

/** The share of a limit, in percent, from which it shows as nearly used. */
export const NEAR_LIMIT = 80

export type LimitState = 'ok' | 'near' | 'over'

export const limitState = (spent: bigint, limit: bigint): LimitState => spent > limit ? 'over' : spent * 100n >= limit * BigInt(NEAR_LIMIT) ? 'near' : 'ok'

/** The limit of a category in a month, given as its first day. */
export function limitIn(limits: CategoryLimit[], categoryId: string, month: string): bigint | null {
  const set = limits.filter((limit) => limit.categoryId === categoryId && limit.fromMonth <= month).sort((left, right) => right.fromMonth.localeCompare(left.fromMonth))
  return set[0]?.amount ?? null
}

/** A category with a limit this month. `names` has its earlier names too. */
export type LimitStatus = { id: string; name: string; names: string[]; limit: bigint; spent: bigint }

const same = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase()

export const limitNamed = (status: LimitStatus[], name: string): LimitStatus | undefined => status.find((item) => item.names.some((other) => same(other, name)))

const sum = <T>(rows: T[], amount: (row: T) => bigint) => rows.reduce((total, row) => total + amount(row), 0n)
const largestFirst = <T extends { amount: bigint; name: string }>(rows: T[]) => rows.sort((left, right) => (right.amount > left.amount ? 1 : right.amount < left.amount ? -1 : 0) || left.name.localeCompare(right.name))

export const total = (entries: { amount: bigint }[]): bigint => sum(entries, (entry) => entry.amount)

export type CategoryTotal = { id: string | null; name: string; amount: bigint; count: number }

/** What was spent in each category, largest first, and last what is not sorted yet. One with a limit shows also while nothing was spent. */
export function categoryTotals(entries: CategoryEntry[], categories: { id: string; name: string }[], limited: string[] = []): CategoryTotal[] {
  const totals = new Map<string | null, { amount: bigint; count: number }>(limited.map((id) => [id, { amount: 0n, count: 0 }]))
  for (const entry of entries) {
    const so = totals.get(entry.categoryId) ?? { amount: 0n, count: 0 }
    totals.set(entry.categoryId, { amount: so.amount + entry.amount, count: so.count + 1 })
  }
  const named = [...totals].flatMap(([id, row]): CategoryTotal[] => id === null ? [] : [{ id, name: categories.find((category) => category.id === id)?.name ?? 'Other', ...row }])
  const unsorted = totals.get(null)
  return [...largestFirst(named), ...(unsorted ? [{ id: null, name: 'No category', ...unsorted }] : [])]
}

/** Who the money of some entries went to, largest first. */
export function peopleTotals(entries: CategoryEntry[]): { name: string; amount: bigint }[] {
  const totals = new Map<string, { name: string; amount: bigint }>()
  for (const entry of entries) {
    const key = entry.person?.trim().toLowerCase() ?? ''
    const so = totals.get(key)
    totals.set(key, { name: so?.name ?? entry.person ?? 'No person or vendor', amount: (so?.amount ?? 0n) + entry.amount })
  }
  return largestFirst([...totals.values()])
}

/** What was spent in each month from start to end. */
export function monthTotals(entries: CategoryEntry[], start: string, end: string): { start: string; amount: bigint }[] {
  const months: { start: string; amount: bigint }[] = []
  for (let month = `${start.slice(0, 7)}-01`; month <= end; month = shiftMonth(month, 1)) months.push({ start: month, amount: total(entries.filter((entry) => entry.day.startsWith(month.slice(0, 7)))) })
  return months
}

const monthsBetween = (start: string, end: string) => (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(end.slice(5, 7)) - Number(start.slice(5, 7)) + 1
const wholeMonths = (start: string, end: string) => start.endsWith('-01') && end === monthEnd(end.slice(0, 7))

/** True for a period that is one whole calendar month, which is what a limit is for. */
export const isOneMonth = (start: string, end: string): boolean => wholeMonths(start, end) && start.slice(0, 7) === end.slice(0, 7)

/** The same length of time right before a period: as many months for whole months, and otherwise as many days. */
export function periodBefore(start: string, end: string): { start: string; end: string } {
  if (wholeMonths(start, end)) return { start: shiftMonth(start, -monthsBetween(start, end)), end: addDays(start, -1) }
  const days = Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1
  return { start: addDays(start, -days), end: addDays(start, -1) }
}

/** The day some months earlier, or the last day of that month when it is shorter. */
function monthsEarlier(day: string, months: number): string {
  const month = shiftMonth(`${day.slice(0, 7)}-01`, -months).slice(0, 7)
  const same = `${month}-${day.slice(8, 10)}`
  return same < monthEnd(month) ? same : monthEnd(month)
}

/**
 * How much more was spent than in the period before, and what it is compared with. While a period is still running, both
 * count only up to today's day, so that its first days are not compared with a full month. Null before it begins.
 */
export function comparedWith(entries: CategoryEntry[], start: string, end: string, today: string): { more: bigint; than: string } | null {
  if (start > today) return null
  const before = periodBefore(start, end)
  const running = today < end
  const until = running ? today : end
  const length = Math.round((Date.parse(today) - Date.parse(start)) / 86_400_000)
  const beforeUntil = !running ? before.end : wholeMonths(start, end) ? monthsEarlier(today, monthsBetween(start, end)) : addDays(before.start, length)
  const within = (from: string, to: string) => total(entries.filter((entry) => entry.day >= from && entry.day <= to))
  const name = isOneMonth(start, end) ? monthLabel(before.start) : 'the period before'
  return { more: within(start, until) - within(before.start, beforeUntil), than: running ? `by this day in ${name}` : `in ${name}` }
}

/** The three whole months before the one of a day, to work out what is usual. */
export const usualMonths = (today: string): { start: string; end: string } => {
  const month = `${today.slice(0, 7)}-01`
  return { start: shiftMonth(month, -3), end: addDays(month, -1) }
}

/** What is usually spent in a month, in whole rupees: the average from the first of three months that has an entry. Null without one. */
export function usualSpending(entries: CategoryEntry[], categoryId: string, today: string): bigint | null {
  const { start, end } = usualMonths(today)
  const own = entries.filter((entry) => entry.categoryId === categoryId && entry.day >= start && entry.day <= end)
  if (own.length === 0) return null
  const first = own.reduce((day, entry) => entry.day < day ? entry.day : day, end)
  const months = BigInt(monthsBetween(first, end))
  return ((total(own) + months * 50n) / (months * 100n)) * 100n
}

type Choice = { name: string; kind: 'income' | 'expense'; enabled: boolean; isSystem: boolean }

/** The categories to choose from for a card purchase: the types an expense can have, without those for money invested. */
export const categoryChoices = (categories: Choice[]): string[] => [...new Set(entryOptions(categories).filter((option) => resolveType(option.name, option.flow) === 'Expense' && investmentEntry(option.name, option.flow) === null).map((option) => option.name))]

/** What a category cannot be called, in the words to show, or nothing when the name can be used. */
export function nameProblem(name: string): string {
  if (!name.trim()) return 'Enter a name.'
  const flow = 'expense' as const
  // A built-in type with another meaning would take the entries of this category with it.
  if (investmentEntry(name, flow) || !['Expense', 'custom'].includes(resolveType(name))) return `“${name.trim()}” is already used for another kind of entry. Choose a different name.`
  return ''
}

/** Whether a category can be renamed or merged. One for money invested stays as it is, because Investments goes by its name. */
export const canChange = (category: Choice): boolean => category.kind === 'expense' && nameProblem(category.name) === ''
