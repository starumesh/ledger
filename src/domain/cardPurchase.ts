import { formatPaise, parsePaise } from './money'

export type DatedExpense = {
  paymentMethod: string
  purchaseDate?: string | null
  billingDate: string
  dueDate: string | null
  amount: string
  status: string
}

/** Card purchases saved before purchase dates were stored fall back to their bill date. */
export function purchaseDateOf(expense: Pick<DatedExpense, 'paymentMethod' | 'purchaseDate' | 'billingDate'>): string {
  return (expense.paymentMethod === 'credit_card' && expense.purchaseDate) || expense.billingDate
}

/** A card purchase belongs to the month it was bought. Other expenses show in their billing and due months. */
export function expenseInMonth(expense: DatedExpense, monthKey: string): boolean {
  if (expense.paymentMethod === 'credit_card') return purchaseDateOf(expense).startsWith(monthKey)
  return expense.billingDate.startsWith(monthKey) || Boolean(expense.dueDate?.startsWith(monthKey))
}

export type CardPurchase = DatedExpense & { id: string; cardId: string | null }
export type CardPayment = { cardId: string; amount: string; paymentDate: string; /** By the other person of a shared card. */ partner?: true }
export type CardBillDue = { cardId: string; billDate: string; dueDate: string; amount: string; partial: boolean }

/** Card payments with the card each one was for. */
export function paymentsByCard(statements: { id: string; cardId: string }[], payments: { statementId: string; amount: string; paymentDate: string }[]): CardPayment[] {
  return payments.flatMap((payment) => {
    const cardId = statements.find((item) => item.id === payment.statementId)?.cardId
    return cardId ? [{ cardId, amount: payment.amount, paymentDate: payment.paymentDate }] : []
  })
}

const dueDateOf = (expense: DatedExpense) => expense.dueDate ?? expense.billingDate

/**
 * What is still owed on each card purchase, in paise, by expense id.
 * A payment clears the oldest due purchases first, and only those already billed when it was made.
 */
export function cardPurchaseBalances(expenses: CardPurchase[], payments: CardPayment[]): Map<string, bigint> {
  const purchases = expenses
    .filter((expense) => expense.paymentMethod === 'credit_card' && expense.cardId)
    .sort((left, right) => dueDateOf(left).localeCompare(dueDateOf(right)) || left.billingDate.localeCompare(right.billingDate))
  const balances = new Map(purchases.map((expense) => [expense.id, parsePaise(expense.amount)]))
  for (const payment of [...payments].sort((left, right) => left.paymentDate.localeCompare(right.paymentDate))) {
    let left = parsePaise(payment.amount)
    for (const expense of purchases) {
      if (left <= 0n) break
      if (expense.cardId !== payment.cardId || expense.billingDate > payment.paymentDate) continue
      const owed = balances.get(expense.id) ?? 0n
      const used = owed < left ? owed : left
      balances.set(expense.id, owed - used)
      left -= used
    }
  }
  return balances
}

/** Unpaid card bills due in the month, whichever month the purchases were made in. */
export function cardBillsDue(expenses: CardPurchase[], payments: CardPayment[], monthKey: string): CardBillDue[] {
  const balances = cardPurchaseBalances(expenses, payments)
  const bills = new Map<string, { cardId: string; billDate: string; dueDate: string; total: bigint; owed: bigint }>()
  for (const expense of expenses) {
    const owed = balances.get(expense.id)
    const dueDate = dueDateOf(expense)
    if (owed === undefined || !expense.cardId || !dueDate.startsWith(monthKey)) continue
    const key = `${expense.cardId} ${dueDate}`
    const bill = bills.get(key) ?? { cardId: expense.cardId, billDate: expense.billingDate, dueDate, total: 0n, owed: 0n }
    bill.total += parsePaise(expense.amount)
    bill.owed += owed
    bills.set(key, bill)
  }
  return [...bills.values()]
    .filter((bill) => bill.owed > 0n)
    .sort((left, right) => left.dueDate.localeCompare(right.dueDate))
    .map(({ cardId, billDate, dueDate, total, owed }) => ({ cardId, billDate, dueDate, amount: formatPaise(owed), partial: owed < total }))
}

export function cardCycle(transactionDate: string, billingDay: number, dueDay: number): { billDate: string; dueDate: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(transactionDate)
  if (!match) return { billDate: '', dueDate: '' }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const billOffset = day <= billingDay ? 0 : 1
  const dueOffset = billOffset + (dueDay <= billingDay ? 1 : 0)
  const dateAtDay = (offset: number, targetDay: number) => {
    const targetMonth = new Date(year, month - 1 + offset, 1)
    const lastDay = new Date(targetMonth.getFullYear(), targetMonth.getMonth() + 1, 0).getDate()
    const clampedDay = Math.min(Math.max(targetDay, 1), lastDay)
    return `${targetMonth.getFullYear()}-${String(targetMonth.getMonth() + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`
  }
  return { billDate: dateAtDay(billOffset, billingDay), dueDate: dateAtDay(dueOffset, dueDay) }
}
