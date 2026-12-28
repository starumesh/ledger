import { withDigits, type Numbered } from './lastFour'
import { monthEnd } from './monthCards'
import { monthLabel, shiftMonth } from '../lib/format'

/** Who a loan is with: its account as it is called now, or the name saved with it. */
export function lenderOf(loan: { lender: string; accountId?: string | null }, accounts: ({ id: string } & Numbered)[]): string {
  const account = accounts.find((item) => item.id === loan.accountId)
  return account ? withDigits(account) : loan.lender
}

/** Months left as typed: null for a blank field, and undefined for anything that is not 1 to 600. */
export function readMonths(text: string): number | null | undefined {
  if (!text.trim()) return null
  const months = Number(text)
  return /^\d+$/.test(text.trim()) && months >= 1 && months <= 600 ? months : undefined
}

/** The end date that leaves this many EMIs to pay. `unpaid` has the due dates of those left now, soonest first. */
export function endAfter(unpaid: string[], months: number): string {
  if (months <= unpaid.length) return unpaid[months - 1]
  return monthEnd(shiftMonth(unpaid[unpaid.length - 1], months - unpaid.length).slice(0, 7))
}

/** The month a saved loan's last EMI falls in, as its first day. An end date before the due day ends it a month earlier. */
export function closingMonth(loan: { endDate: string; emiDueDay: number }): string {
  const month = `${loan.endDate.slice(0, 7)}-01`
  const lastDay = Number(monthEnd(loan.endDate.slice(0, 7)).slice(8, 10))
  return Number(loan.endDate.slice(8, 10)) < Math.min(loan.emiDueDay, lastDay) ? shiftMonth(month, -1) : month
}

/** "Closes Nov 2030" for the months typed so far, or nothing while they cannot be read. `closes` is the month it closes in with `left` months. */
export function closesIn(typed: string, left: number, closes: string): string {
  const months = readMonths(typed)
  return months ? `Closes ${shortMonth(shiftMonth(closes, months - left))}` : ''
}

/** "Nov 2030". */
export const shortMonth = (monthStart: string): string => {
  const [month, year] = monthLabel(monthStart).split(' ')
  return `${month.slice(0, 3)} ${year}`
}
