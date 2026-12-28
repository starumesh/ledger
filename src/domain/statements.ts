import type { AccountMovement } from './monthCards'
import { monthEnd } from './monthCards'
import type { CardPayment, CardPurchase } from './cardPurchase'
import { cardCycle, cardPurchaseBalances } from './cardPurchase'
import { formatPaise, parsePaise } from './money'
import { monthLabel } from '../lib/format'

/** Figures saved from an uploaded card or account statement. Loan statements update the loan itself. */
export type StatementUpload = {
  id: string
  month: string
  updatedAt: string
} & (
  | { kind: 'card'; cardId: string; statementDate: string; dueDate: string; amountDue: string; outstanding: string | null }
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
 * The card purchases to work out bills from. An uploaded bill adds one purchase for the part that no saved purchase explains,
 * and its purchases take the statement's due date so that the month has one bill.
 */
export function withCardStatements(expenses: CardPurchase[], uploads: StatementUpload[]): CardPurchase[] {
  const bills = uploads.filter((upload) => upload.kind === 'card')
  const purchases = expenses.map((expense) => {
    const bill = expense.paymentMethod === 'credit_card' && bills.find((item) => item.cardId === expense.cardId && dueOf(expense).startsWith(item.month.slice(0, 7)))
    return bill ? { ...expense, dueDate: bill.dueDate } : expense
  })
  for (const bill of bills) {
    const missing = parsePaise(bill.amountDue) - billedInMonth(expenses, bill.cardId, bill.month.slice(0, 7))
    if (missing <= 0n) continue
    purchases.push({ id: `statement-${bill.id}`, cardId: bill.cardId, amount: formatPaise(missing), paymentMethod: 'credit_card', purchaseDate: bill.statementDate, billingDate: bill.statementDate, dueDate: bill.dueDate, status: 'pending' })
  }
  return purchases
}

/** What saving a card bill's total will do, in the words shown before it is saved. `month` is the month it is due in. */
export function cardBillNotes({ cardId, month, amountDue, purchases, cardPayments, money }: { cardId: string; month: string; amountDue: string; purchases: CardPurchase[]; cardPayments: CardPayment[]; money: (value: string) => string }): string[] {
  const paise = (value: bigint) => money(formatPaise(value))
  const already = billedInMonth(purchases, cardId, month.slice(0, 7))
  const notes = [already > parsePaise(amountDue)
    ? `Purchases already entered for this bill add up to ${paise(already)}, which is more than this total. The higher figure stays as the Card bill due.`
    : `Card bill due for ${monthLabel(month)} becomes ${money(amountDue)}.${already > 0n ? ` ${paise(already)} of it is already entered as purchases, so it is not counted again.` : ''}`]
  const balances = cardPurchaseBalances(purchases, cardPayments)
  const earlier = purchases.reduce((sum, expense) => expense.cardId === cardId && dueOf(expense) < month ? sum + (balances.get(expense.id) ?? 0n) : sum, 0n)
  if (earlier > 0n) notes.push(`${paise(earlier)} from earlier bills on this card is still unpaid here. If you have paid it, add the Card bill payment. If this bill includes it, it is counted in both months until then.`)
  return notes
}

/** What stops a typed card bill from being saved. `amount` is null when it cannot be read. */
export function cardBillProblems({ amount, dueDate, month }: { amount: string | null; dueDate: string; month: string }): string[] {
  const problems: string[] = []
  if (!amount) problems.push('Enter the total due, such as 25000.')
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
