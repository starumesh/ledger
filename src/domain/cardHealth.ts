import { emisOn, leftAfter, type CardEmi } from './cardEmi'
import { cardPurchaseBalances, purchaseDateOf, type CardPayment, type CardPurchase } from './cardPurchase'
import { formatPaise, parsePaise } from './money'
import { balanceDate, cardMonth, monthEnd } from './monthCards'
import { occurrences } from './recurring'
import { addDays } from './reminders'
import type { StatementUpload } from './statements'

/** The share of a card's limit, in percent, that is widely advised to stay under for a good credit score. */
export const HEALTHY_USE = 30

/** `open` is a bill that is not paid yet and not late either. */
export type BillPayment = 'none' | 'open' | 'on-time' | 'late' | 'overdue'

export type CardHealth = {
  billDate: string
  /** The day the used amount is taken on: the bill date, or today while that is still to come. */
  usedOn: string
  /** Owed on that day, in paise. This is close to what a bank reports for the month. */
  used: bigint
  /** The part of it that is left on EMIs not billed yet. Zero when the bank's own total is used, which has them in it. */
  onEmis: bigint
  /** True when the amount used is the bank's own total, which has EMIs in it. */
  fromBank: boolean
  /** The EMIs that are part of the month's bill, in paise. */
  emiDue: bigint
  /** Null when no limit is saved. The share is rounded down, so that it never reads 30% while under it. */
  limit: { total: bigint; percent: number; healthy: boolean; healthyAmount: bigint } | null
  payment: BillPayment
  dueDate: string
  /** Still unpaid on the month's bill, in paise. */
  owed: bigint
  /** The day the last of the bill was paid. Null until then. */
  paidOn: string | null
}

/** A limit of zero is what a card without one is saved with. */
export function savedLimit(creditLimit: string): bigint | null {
  const limit = parsePaise(creditLimit)
  return limit > 0n ? limit : null
}

/** Everything owed on a card as its statement for the month says, EMIs included. Null when it does not say. */
function bankTotal(uploads: StatementUpload[], cardId: string, monthKey: string): { total: bigint; on: string } | null {
  for (const upload of uploads) {
    if (upload.kind !== 'card' || upload.cardId !== cardId || !upload.month.startsWith(monthKey) || !upload.outstanding) continue
    if (parsePaise(upload.outstanding) >= parsePaise(upload.amountDue)) return { total: parsePaise(upload.outstanding), on: upload.statementDate }
  }
  return null
}

export type CardLimit = {
  /** The day the figures are for: today, or the last day of a past month. */
  on: string
  /** Null when no limit is saved. Never under zero. */
  available: { total: bigint; left: bigint } | null
}

/** What can still be spent on a card. `purchases` already include what uploaded statements add. */
export function cardLimit(input: Omit<Parameters<typeof cardHealth>[0], 'card'> & { card: { id: string; creditLimit: string } }): CardLimit {
  const { card, monthKey, today } = input
  const on = balanceDate(monthKey, today)
  const onEmis = emisOn(input.emis ?? [], card.id, monthKey, on).reduce((sum, emi) => sum + leftAfter(emi, on), 0n)
  const purchases = (input.held ?? input.purchases).filter((expense) => expense.paymentMethod === 'credit_card' && expense.cardId === card.id && purchaseDateOf(expense) <= on)
  const payments = input.payments.filter((payment) => payment.cardId === card.id && payment.paymentDate <= on)
  let used = [...cardPurchaseBalances(purchases, payments).values()].reduce((sum, owed) => sum + owed, onEmis)
  const stated = bankTotal(input.uploads, card.id, monthKey)
  if (stated && stated.on <= on) {
    const sum = (amounts: string[]) => amounts.reduce((total, amount) => total + parsePaise(amount), 0n)
    // An EMI billed since then was already in the bank's total.
    const billedSince = (input.emis ?? []).filter((emi) => emi.cardId === card.id).reduce((total, emi) => total + parsePaise(emi.amount) * BigInt(occurrences(emi, addDays(stated.on, 1), on < emi.endDate ? on : emi.endDate).length), 0n)
    used = stated.total + sum(purchases.filter((expense) => purchaseDateOf(expense) > stated.on).map((expense) => expense.amount)) - billedSince - sum(payments.filter((payment) => payment.paymentDate > stated.on).map((payment) => payment.amount))
  }
  const total = savedLimit(card.creditLimit)
  const left = total === null ? 0n : total - (used > 0n ? used : 0n)
  return {
    on,
    available: total === null ? null : { total, left: left > 0n ? left : 0n },
  }
}

/** How one card was used and paid in one month. `purchases` already include what uploaded statements add. */
export function cardHealth(input: {
  card: { id: string; creditLimit: string; billingDay: number; dueDay: number }
  purchases: CardPurchase[]
  payments: CardPayment[]
  uploads: StatementUpload[]
  emis?: CardEmi[]
  /** The purchases that take up the limit, when that is more than what is billed. */
  held?: CardPurchase[]
  monthKey: string
  today: string
}): CardHealth {
  const { card, monthKey, today } = input
  const purchases = input.purchases.filter((expense) => expense.paymentMethod === 'credit_card' && expense.cardId === card.id)
  const payments = input.payments.filter((payment) => payment.cardId === card.id).sort((left, right) => left.paymentDate.localeCompare(right.paymentDate))
  const month = cardMonth(card, purchases, payments, monthKey, today)
  const statement = input.uploads.find((upload) => upload.kind === 'card' && upload.cardId === card.id && upload.month.startsWith(monthKey))
  const upload = statement?.kind === 'card' ? statement : null

  const billDate = upload?.statementDate ?? month.billDate
  const usedOn = billDate < today ? billDate : today
  const balances = cardPurchaseBalances((input.held ?? purchases).filter((expense) => expense.paymentMethod === 'credit_card' && expense.cardId === card.id && purchaseDateOf(expense) <= usedOn), payments.filter((payment) => payment.paymentDate <= usedOn))
  let onEmis = emisOn(input.emis ?? [], card.id, monthKey, usedOn).reduce((sum, emi) => sum + leftAfter(emi, usedOn), 0n)
  let used = [...balances.values()].reduce((sum, owed) => sum + owed, onEmis)
  // The bank's own total covers what was never entered here, such as purchases turned into EMIs.
  const stated = bankTotal(input.uploads, card.id, monthKey)
  if (stated) {
    used = stated.total
    onEmis = 0n
  }

  // An EMI is billed on the card's bill day. A statement can be dated a few days off it, so its month decides.
  const billMonth = billDate.slice(0, 7)
  const emiDue = (input.emis ?? []).filter((emi) => emi.cardId === card.id).reduce((sum, emi) => sum + parsePaise(emi.amount) * BigInt(occurrences(emi, `${billMonth}-01`, monthEnd(billMonth) < emi.endDate ? monthEnd(billMonth) : emi.endDate).length), 0n)

  const total = savedLimit(card.creditLimit)
  const limit = total === null ? null : {
    total,
    percent: Number((used * 100n) / total),
    healthy: used * 100n < total * BigInt(HEALTHY_USE),
    healthyAmount: (total * BigInt(HEALTHY_USE)) / 100n,
  }

  const billed = purchases.filter((expense) => (expense.dueDate ?? expense.billingDate).startsWith(monthKey))
  const owedAfter = (paid: CardPayment[], bills: CardPurchase[]) => {
    const left = cardPurchaseBalances(purchases, paid)
    return bills.reduce((sum, expense) => sum + (left.get(expense.id) ?? 0n), 0n)
  }
  const dueDates = [...new Set(billed.map((expense) => expense.dueDate ?? expense.billingDate))]
  const missed = dueDates.some((due) => owedAfter(payments.filter((payment) => payment.paymentDate <= due), billed.filter((expense) => (expense.dueDate ?? expense.billingDate) === due)) > 0n)
  const paidOn = billed.length > 0 && month.due === 0n
    ? payments.map((payment) => payment.paymentDate).find((day) => owedAfter(payments.filter((payment) => payment.paymentDate <= day), billed) === 0n) ?? null
    : null
  const payment: BillPayment = billed.length === 0 ? 'none'
    : month.due > 0n ? (month.dueDate < today ? 'overdue' : 'open')
    : missed ? 'late' : 'on-time'

  return { billDate, usedOn, used, onEmis, fromBank: stated !== null, emiDue, limit, payment, dueDate: month.dueDate, owed: month.due, paidOn }
}

/** One thing to do next, the most pressing first. */
export function healthTip(health: CardHealth, money: (value: string) => string): string {
  const { limit, payment } = health
  if (payment === 'overdue') return `Pay the remaining ${money(formatPaise(health.owed))} as soon as you can. Late payments can lower a credit score.`
  if (limit && limit.percent >= 100) return 'This card is at its limit. Pay it down before using it again.'
  if (limit && !limit.healthy) return `Try to keep what you owe on this card under ${money(formatPaise(limit.healthyAmount))}, which is ${HEALTHY_USE}% of its limit.`
  if (payment === 'late') return 'Paying by the due date every month is one of the best habits for a good credit score.'
  if (payment === 'open') return 'Pay the full bill by its due date to avoid interest and keep a good record.'
  if (!limit) return 'Add this card’s limit in Settings to see how much of it you use.'
  return payment === 'none' ? 'Low use of your limit is good for a credit score. Keep it up.' : 'Low use and a bill paid on time are both good for a credit score. Keep it up.'
}
