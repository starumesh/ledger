import { formatPaise, parsePaise } from './money'
import { nextOnDay, occurrences, type RecurringRule } from './recurring'
import { addDays } from './reminders'

/** The entry type that card EMIs are saved with. */
export const CARD_EMI = 'Card EMI'

/** `emi.left` was outstanding when `emi.months` were left. `emi.since` is the day it was added. */
export type CardEmi = RecurringRule & { cardId: string; endDate: string; emi: { left: string; months: number; since: string } }

export const isCardEmi = (rule: RecurringRule): rule is CardEmi => Boolean(rule.emi && rule.cardId && rule.endDate)

/** How many EMIs are billed after a day. */
export const emisAfter = (emi: CardEmi, day: string): number => occurrences(emi, addDays(day, 1), emi.endDate).length

/** What is left on an EMI after a day, in paise. What was billed by then is a purchase on the card instead. */
export const leftAfter = (emi: CardEmi, day: string): bigint => (parsePaise(emi.emi.left) * BigInt(emisAfter(emi, day))) / BigInt(emi.emi.months)

/** A card's EMIs with something left after a day, for the month on screen. One added after that month is left out. */
export const emisOn = (emis: CardEmi[], cardId: string, monthKey: string, day: string): CardEmi[] => emis.filter((emi) => emi.cardId === cardId && emi.emi.since.slice(0, 7) <= monthKey && emisAfter(emi, day) > 0)

/** The first bill after today, and the bill that many months end with. */
export function emiSpan(billingDay: number, months: number, today: string): { first: string; end: string } {
  const first = nextOnDay(billingDay, addDays(today, 1))
  return { first, end: occurrences({ cadence: 'monthly', dayOfMonth: billingDay, startDate: first }, first, '9999-12-31', months)[months - 1] }
}

/** What is outstanding when nobody typed it: every EMI left, or for a saved one the same share of them as before. */
export function suggestedLeft(amount: string, months: number, saved?: { amount: string; months: number; left: bigint }): string {
  const total = parsePaise(amount) * BigInt(months)
  if (!saved || !saved.months) return formatPaise(total)
  return formatPaise((saved.left * total) / (parsePaise(saved.amount) * BigInt(saved.months)))
}
