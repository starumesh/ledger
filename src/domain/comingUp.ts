import { addDays } from './reminders'
import { cardCycle } from './cardPurchase'
import { emptyDraft, entryOptions, resolveType, type EntryDraft, type EntryOption } from './ledger'
import { addMonths, formatPaise, parsePaise } from './money'
import { occurrences, type Cadence } from './recurring'

/** An expense the person expects later. It is not an entry, so no balance or report counts it. */
export type Planned = {
  id: string
  note: string
  /** The first day of the month it is expected in. */
  month: string
  /** Null while only the month is known. */
  day: number | null
  /** The type its entry will have. Empty when none was chosen. */
  category: string
  /** Empty when it is not known yet. */
  amount: string
  /** True once the person chose Not now. */
  putOff: boolean
  /** Kept out of Family. Undefined while that cannot be stored. */
  isPrivate?: boolean
  /** The other person in Family has it in their list. */
  theirs?: boolean
}

/** How many days an expense stays under To confirm at the least, so that one from the last days of a month is not missed. */
const LEAST_DAYS = 7

const monthOf = (date: string) => `${date.slice(0, 7)}-01`
export const lastDayOf = (month: string) => addDays(addMonths(month, 1), -1)

/** The exact date, or empty while only the month is known. */
export function plannedDate(plan: Pick<Planned, 'month' | 'day'>): string {
  return plan.day === null ? '' : `${plan.month.slice(0, 7)}-${String(plan.day).padStart(2, '0')}`
}

const startsOn = (plan: Planned) => plannedDate(plan) || plan.month

/** Its month is over, and it has had at least a week. It then waits quietly in the list. */
export function timePassed(plan: Planned, today: string): boolean {
  const week = addDays(startsOn(plan), LEAST_DAYS)
  const end = lastDayOf(plan.month)
  return today > (week > end ? week : end)
}

/** Whether it belongs under To confirm now. */
export function readyToConfirm(plan: Planned, today: string): boolean {
  return !plan.putOff && startsOn(plan) <= today && !timePassed(plan, today)
}

/** The month its money counts in, or null once its time has passed. One left from last month counts in this one. */
export function countsIn(plan: Planned, today: string): string | null {
  if (timePassed(plan, today)) return null
  return plan.month < monthOf(today) ? monthOf(today) : plan.month
}

const inOrder = (left: Planned, right: Planned) => left.month.localeCompare(right.month) || (left.day ?? 99) - (right.day ?? 99) || left.note.localeCompare(right.note)

/** The list by month, soonest first, and what is left from times that have passed. */
export function groupPlans(plans: Planned[], today: string): { months: { month: string; plans: Planned[] }[]; passed: Planned[] } {
  const months = new Map<string, Planned[]>()
  const passed: Planned[] = []
  for (const plan of [...plans].sort(inOrder)) {
    const month = countsIn(plan, today)
    if (month === null) passed.push(plan)
    else months.set(month, [...months.get(month) ?? [], plan])
  }
  return { months: [...months].map(([month, list]) => ({ month, plans: list })).sort((left, right) => left.month.localeCompare(right.month)), passed }
}

/** A repeating entry, with the last day its entries have been added through. The two card days are null for other payments. */
export type OutlookRule = { kind: 'expense' | 'income'; cadence: Cadence; startDate: string; endDate: string | null; dayOfMonth: number | null; amount: string; addedThrough: string; billingDay: number | null; dueDay: number | null }

/** What the months ahead bring before anything in the list is counted. */
export type Outlook = {
  /** This month's projected closing, as the Ledger shows it. */
  closing: string
  /** Bills from before this month that are still unpaid. The projected closing leaves them out. */
  overdue: string
  /** Null until the person has said what they spend in a usual month. */
  everyday: string | null
  /** The next six months, in order. */
  months: { month: string; opening: string; closing: string }[]
  /** What was spent in each of the last three months, other than on what repeats by itself. */
  spent: string[]
  rules: OutlookRule[]
}

/** What repeating entries that are not added yet will bring in each month. A card one counts when its bill is due. */
function repeating(rules: OutlookRule[], through: string): Map<string, bigint> {
  const totals = new Map<string, bigint>()
  for (const rule of rules) {
    const last = rule.endDate !== null && rule.endDate < through ? rule.endDate : through
    for (const day of occurrences(rule, addDays(rule.addedThrough, 1), last)) {
      const due = rule.billingDay !== null && rule.dueDay !== null ? cardCycle(day, rule.billingDay, rule.dueDay).dueDate : day
      const amount = parsePaise(rule.amount)
      totals.set(monthOf(due), (totals.get(monthOf(due)) ?? 0n) + (rule.kind === 'income' ? amount : -amount))
    }
  }
  return totals
}

/**
 * What this month and the next six would end with, in paise. Each starts with what the one before ended with.
 * Everyday spending counts from next month, because this month's is already in the ledger as it happens.
 */
export function monthEnds(outlook: Outlook, plans: Planned[], today: string): Map<string, bigint> {
  const planned = new Map<string, bigint>()
  for (const plan of plans) {
    const month = countsIn(plan, today)
    if (month && plan.amount) planned.set(month, (planned.get(month) ?? 0n) + parsePaise(plan.amount))
  }
  const thisMonth = monthOf(today)
  let left = parsePaise(outlook.closing) - parsePaise(outlook.overdue) - (planned.get(thisMonth) ?? 0n)
  const ends = new Map([[thisMonth, left]])
  const later = repeating(outlook.rules, lastDayOf(outlook.months.at(-1)?.month ?? thisMonth))
  for (const { month, opening, closing } of outlook.months) {
    left += parsePaise(closing) - parsePaise(opening) + (later.get(month) ?? 0n) - parsePaise(outlook.everyday ?? '0') - (planned.get(month) ?? 0n)
    ends.set(month, left)
  }
  return ends
}

/** The first month that would end below zero. */
export function firstShort(ends: Map<string, bigint>): string | null {
  return [...ends].find(([, left]) => left < 0n)?.[0] ?? null
}

/** The middle one of the last three months, to the nearest hundred, so that one costly month does not decide it. Empty without enough to go by. */
export function suggestEveryday(spent: string[]): string {
  const middle = [...spent].map(parsePaise).sort((left, right) => left < right ? -1 : left > right ? 1 : 0)[Math.floor(spent.length / 2)] ?? 0n
  const rounded = (middle + 5000n) / 10000n * 10000n
  return rounded > 0n ? formatPaise(rounded).replace(/\.00$/, '') : ''
}

type Typed = { id: string; name: string; notes: string | null; amount: string; paymentMethod: string; purchaseDate?: string | null; billingDate: string; dueDate: string | null }
const plain = (text: string | null) => (text ?? '').trim().toLowerCase()

/** An entry already in the ledger for the same month that looks like the same expense. */
export function plannedTwin(plan: Planned, expenses: Typed[]): { date: string; amount: string } | null {
  for (const expense of expenses) {
    const date = expense.paymentMethod === 'credit_card' ? expense.purchaseDate || expense.billingDate : expense.dueDate ?? expense.billingDate
    if (monthOf(date) !== plan.month) continue
    const sameNote = plain(expense.notes) === plain(plan.note) || plain(expense.name) === plain(plan.note)
    const sameMoney = plan.category !== '' && plain(expense.name) === plain(plan.category) && plan.amount !== '' && Number(expense.amount) === Number(plan.amount)
    if (sameNote || sameMoney) return { date, amount: expense.amount }
  }
  return null
}

/** Whether something in the list can become an entry of this type. EMIs, card bills and money in have places of their own. */
export function canBePlanned(type: string, flow: EntryDraft['flow']): boolean {
  return ['Expense', 'Other Payment', 'custom', 'Card Expense'].includes(resolveType(type, flow))
}

/** The categories to choose from in the list: the same ones as for an entry. Paying by card is decided when it is added. */
export function plannedCategories(categories: Parameters<typeof entryOptions>[0]): EntryOption[] {
  const seen = new Set<string>()
  return entryOptions(categories).filter((option) => {
    const key = plain(option.name)
    if (!canBePlanned(option.name, option.flow) || resolveType(option.name, option.flow) === 'Card Expense' || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** The entry form as it opens for something from the list. The date stays empty until the person picks it, unless its day is known. */
export function plannedDraft(plan: Planned): EntryDraft {
  return { ...emptyDraft(plan.category || 'Expense', plannedDate(plan)), flow: 'expense', notes: plan.note, amount: plan.amount.replace(/\.00$/, ''), ...(plan.isPrivate ? { keepPrivate: true } : {}) }
}
