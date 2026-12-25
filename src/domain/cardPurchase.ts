import { formatPaise, parsePaise } from './money'

export type DatedExpense = {
  paymentMethod: string
  purchaseDate: string | null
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

/** Unpaid card purchases whose bill is due in the month, whichever month they were bought in. */
export function cardDuesInMonth(expenses: DatedExpense[], monthKey: string): string {
  let total = 0n
  for (const expense of expenses) {
    if (expense.paymentMethod !== 'credit_card' || expense.status === 'paid') continue
    if ((expense.dueDate ?? expense.billingDate).startsWith(monthKey)) total += parsePaise(expense.amount)
  }
  return formatPaise(total)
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
