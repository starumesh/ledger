import { monthEnd } from './monthCards'
import { shiftMonth } from '../lib/format'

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
