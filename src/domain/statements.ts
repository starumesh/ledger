import type { AccountMovement } from './monthCards'
import { monthEnd } from './monthCards'
import type { CardPayment, CardPurchase } from './cardPurchase'
import { cardCycle, cardPurchaseBalances, purchaseDateOf } from './cardPurchase'
import { formatPaise, parsePaise } from './money'
import { localDay, monthLabel } from '../lib/format'

/**
 * Figures saved from an uploaded card or account statement, or typed in. Loan statements update the loan itself.
 * A card's `amountDue` is the `enteredAmount` plus the purchases added on top of it before the bill date. The database adds them.
 */
export type StatementUpload = {
  id: string
  month: string
  updatedAt: string
} & (
  | { kind: 'card'; cardId: string; statementDate: string; dueDate: string; amountDue: string; outstanding: string | null; enteredAmount?: string; enteredAt?: string }
  | { kind: 'account'; accountId: string; spent: string; received: string }
)

const dueOf = (expense: Pick<CardPurchase, 'dueDate' | 'billingDate'>) => expense.dueDate ?? expense.billingDate

/** Total of the saved purchases on one card whose bill is due in the month, in paise. */
export function billedInMonth(expenses: CardPurchase[], cardId: string, monthKey: string): bigint {
  return expenses
    .filter((expense) => expense.paymentMethod === 'credit_card' && expense.cardId === cardId && dueOf(expense).startsWith(monthKey))
    .reduce((sum, expense) => sum + parsePaise(expense.amount), 0n)
}

/**
 * The card purchases to work out bills from. Once a bill has an amount entered, that amount is the bill: its purchases count
 * only up to it, the earliest first, and one more is added for the part they do not explain. They also take its due date, so
 * that the month has one bill. Mirrors counted_card_purchases and card_statement_remainders in the database.
 */
export function withCardStatements(expenses: CardPurchase[], uploads: StatementUpload[]): CardPurchase[] {
  const purchases = [...expenses]
  for (const bill of uploads) {
    if (bill.kind !== 'card') continue
    let left = parsePaise(bill.amountDue)
    const own = expenses.flatMap((expense, index) => expense.paymentMethod === 'credit_card' && expense.cardId === bill.cardId && dueOf(expense).startsWith(bill.month.slice(0, 7)) ? [{ expense, index }] : [])
      .sort(({ expense: one }, { expense: other }) => one.billingDate.localeCompare(other.billingDate) || purchaseDateOf(one).localeCompare(purchaseDateOf(other)) || one.id.localeCompare(other.id))
    for (const { expense, index } of own) {
      const amount = parsePaise(expense.amount)
      const counted = amount < left ? amount : left
      left -= counted
      purchases[index] = { ...expense, dueDate: bill.dueDate, amount: counted === amount ? expense.amount : formatPaise(counted) }
    }
    // An outstanding amount is owed from the day it is entered, before its bill is out.
    const entered = bill.enteredAt ? localDay(bill.enteredAt) : bill.statementDate
    if (left > 0n) purchases.push({ id: `statement-${bill.id}`, cardId: bill.cardId, amount: formatPaise(left), paymentMethod: 'credit_card', purchaseDate: entered < bill.statementDate ? entered : bill.statementDate, billingDate: bill.statementDate, dueDate: bill.dueDate, status: 'pending' })
  }
  return purchases
}

/**
 * Tells which card purchases are paid, from what `withCardStatements` gave and what is still owed on each. Purchases on a bill
 * with an amount entered are only records, so they are paid together, once the whole bill is.
 */
export function paidPurchases(billed: CardPurchase[], balances: Map<string, bigint>, uploads: StatementUpload[]): (expense: CardPurchase) => boolean {
  const billOf = (expense: CardPurchase) => `${expense.cardId} ${dueOf(expense).slice(0, 7)}`
  const entered = new Set(uploads.flatMap((upload) => upload.kind === 'card' ? [`${upload.cardId} ${upload.month.slice(0, 7)}`] : []))
  const open = new Set(billed.filter((expense) => (balances.get(expense.id) ?? 0n) > 0n).map(billOf))
  return (expense) => balances.get(expense.id) === 0n && !(entered.has(billOf(expense)) && open.has(billOf(expense)))
}

/** Until the bill date the amount on a card can still change, so it is what is outstanding. From then on it is the bill. */
export type BillStage = 'outstanding' | 'bill'
export const billStage = (billDate: string, today: string): BillStage => today < billDate ? 'outstanding' : 'bill'

type CardBill = Extract<StatementUpload, { kind: 'card' }>

/** True while purchases added since have changed the amount entered, which makes the bill an added-up one again. */
export const raisedByEntries = (bill: CardBill): boolean => bill.enteredAmount !== undefined && parsePaise(bill.enteredAmount) !== parsePaise(bill.amountDue)

/** True for a purchase that was added on top of the amount entered. Mirrors card_purchase_on_outstanding in the database. */
export const countsOnTop = (bill: CardBill, createdAt: string): boolean => bill.enteredAt !== undefined && Date.parse(createdAt) > Date.parse(bill.enteredAt) && localDay(createdAt) < bill.statementDate

/** What saving a card bill's amount will do, in the words shown before it is saved. `month` is the month it is due in. */
export function cardBillNotes({ cardId, month, amountDue, purchases, cardPayments, money }: { cardId: string; month: string; amountDue: string; purchases: CardPurchase[]; cardPayments: CardPayment[]; money: (value: string) => string }): string[] {
  const paise = (value: bigint) => money(formatPaise(value))
  const already = billedInMonth(purchases, cardId, month.slice(0, 7))
  const notes = [`Card bill due for ${monthLabel(month)} becomes ${money(amountDue)}.${already > 0n ? ` Your entries for it add up to ${paise(already)}. They stay as records, and only the amount you enter here counts.` : ''}`]
  const balances = cardPurchaseBalances(purchases, cardPayments)
  const earlier = purchases.reduce((sum, expense) => expense.cardId === cardId && dueOf(expense) < month ? sum + (balances.get(expense.id) ?? 0n) : sum, 0n)
  if (earlier > 0n) notes.push(`${paise(earlier)} from earlier bills on this card is still unpaid here and counts separately. If you have paid it, add the Card bill payment. If not, leave it out of this amount, or it counts twice.`)
  return notes
}

/** What stops a typed card bill from being saved. `amount` is null when it cannot be read. */
export function cardBillProblems({ amount, dueDate, month, stage = 'bill' }: { amount: string | null; dueDate: string; month: string; stage?: BillStage }): string[] {
  const problems: string[] = []
  if (!amount) problems.push(stage === 'bill' ? 'Enter the total due, such as 25000.' : 'Enter the outstanding amount, such as 25000.')
  if (!dueDate) problems.push('Enter the due date.')
  // A bill is kept by the month it is due in, so another month would add a second bill instead of changing this one.
  else if (dueDate.slice(0, 7) !== month.slice(0, 7)) problems.push(`Choose a due date in ${monthLabel(month)}. For another month’s bill, open that month first.`)
  return problems
}

/** What the saved entries already explain on an account in a month, in paise. */
export function accountTotals(movements: AccountMovement[], account: { id: string; openingOn: string }, monthKey: string): { spent: bigint; received: bigint } {
  const totals = { spent: 0n, received: 0n }
  for (const movement of movements) {
    if (movement.accountId !== account.id || movement.date < account.openingOn || !movement.date.startsWith(monthKey)) continue
    totals[movement.kind === 'received' ? 'received' : 'spent'] += parsePaise(movement.amount)
  }
  return totals
}

/** What account statements show beyond the saved entries, dated on the last day of the month. */
export function statementMovements(uploads: StatementUpload[], movements: AccountMovement[], accounts: { id: string; openingOn: string }[]): AccountMovement[] {
  return uploads.flatMap((upload): AccountMovement[] => {
    const account = upload.kind === 'account' && accounts.find((item) => item.id === upload.accountId)
    if (!account || upload.kind !== 'account') return []
    const monthKey = upload.month.slice(0, 7)
    const entered = accountTotals(movements, account, monthKey)
    return (['spent', 'received'] as const).flatMap((kind) => {
      const missing = parsePaise(upload[kind]) - entered[kind]
      return missing > 0n ? [{ accountId: account.id, kind, amount: formatPaise(missing), date: monthEnd(monthKey) }] : []
    })
  })
}

/** The bill date that leads to a due date, from the card's saved cycle. */
export function billDateFor(dueDate: string, card: { billingDay: number; dueDay: number }): string {
  const sameMonth = cardCycle(`${dueDate.slice(0, 7)}-01`, card.billingDay, card.dueDay).billDate
  if (sameMonth && sameMonth < dueDate) return sameMonth
  const [year, month] = dueDate.split('-').map(Number)
  const previous = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10)
  return cardCycle(previous, card.billingDay, card.dueDay).billDate
}
