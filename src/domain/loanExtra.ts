import { endAfter } from './loanMonths'
import { divRound } from './money'

/** What an extra payment changes: fewer EMIs of the same size, or smaller ones for the same months. */
export type ExtraKeeps = 'emi' | 'months'

export type LoanPlan = {
  /** The EMI from now on, in paise. */
  emi: bigint
  /** EMIs left to pay. */
  months: number
  /** Empty when the EMIs run until the loan is repaid. */
  endDate: string
  /** True when the saved rate does not explain the months left, so that the rate was worked out from them. */
  estimated: boolean
}

const MOST = 600
/** A month's interest as the database rounds it. Rates have up to 4 decimals. */
const interestOn = (owed: bigint, rate: string) => divRound(owed * BigInt(Math.round(Number(rate) * 10_000)), 12_000_000n)

/** What is owed after the late EMIs are paid, which keep their size. */
function afterLate(owed: bigint, rate: string, emi: bigint, late: number): bigint {
  let left = owed
  for (let paid = 0; paid < late && left > 0n; paid += 1) left += interestOn(left, rate) - emi
  return left > 0n ? left : 0n
}

/** How many EMIs repay this, or more than 600 when they never do. */
function emisFor(owed: bigint, rate: string, emi: bigint): number {
  let left = owed
  let count = 0
  while (left > 0n && count <= MOST) {
    left += interestOn(left, rate) - emi
    count += 1
  }
  return count
}

/** Banks ask for whole rupees. Rounding up means that the last EMI is smaller, not that one more is needed. */
const wholeRupees = (paise: number) => BigInt(Math.ceil(paise / 100 - 1e-6)) * 100n

const level = (owed: number, monthly: number, months: number) => monthly === 0 ? owed / months : owed * monthly / (1 - (1 + monthly) ** -months)

/** The monthly rate at which this many EMIs repay the loan. Zero when they come to no more than is owed. */
function impliedRate(owed: number, emi: number, months: number): number {
  if (emi * months <= owed) return 0
  let [low, high] = [0, 1]
  for (let step = 0; step < 60; step += 1) {
    const middle = (low + high) / 2
    if (level(owed, middle, months) > emi) high = middle
    else low = middle
  }
  return low
}

/**
 * How a loan goes on after `extra` is paid off its principal. `unpaid` has the due dates of the EMIs left, soonest first.
 * `extra` has to be less than what is owed. All amounts are in paise, and the rate is a yearly percentage.
 */
export function planAfterExtra({ owed, extra, emi, rate, unpaid, today, keeps }: { owed: bigint; extra: bigint; emi: bigint; rate: string; unpaid: string[]; today: string; keeps: ExtraKeeps }): LoanPlan {
  const left = owed - extra
  const count = unpaid.length
  // The saved rate is used when it leads to the months left. Otherwise those were typed in, and may be all that is known.
  if (emisFor(owed, rate, emi) === count) {
    const late = unpaid.filter((due) => due < today).length
    const then = afterLate(left, rate, emi, late)
    if (keeps === 'months' && then > 0n && count > late) {
      const needed = wholeRupees(level(Number(then), Number(rate) / 1200, count - late))
      const lower = needed < emi ? needed : emi
      return { emi: lower, months: late + emisFor(then, rate, lower), endDate: '', estimated: false }
    }
    return { emi, months: emisFor(left, rate, emi), endDate: '', estimated: false }
  }
  const monthly = impliedRate(Number(owed), Number(emi), count)
  if (keeps === 'months') {
    const needed = wholeRupees(level(Number(left), monthly, count))
    return { emi: needed < emi ? needed : emi, months: count, endDate: unpaid[count - 1], estimated: true }
  }
  const exact = monthly === 0 ? Number(left) / Number(emi) : -Math.log(1 - Number(left) * monthly / Number(emi)) / Math.log(1 + monthly)
  const months = Math.min(count, Math.max(1, Math.ceil(exact - 1e-6)))
  return { emi, months, endDate: endAfter(unpaid, months), estimated: true }
}
