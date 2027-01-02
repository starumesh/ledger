import { cardPurchaseBalances, purchaseDateOf, type CardPayment, type CardPurchase } from './cardPurchase'
import { parsePaise } from './money'

export type CardMonth = {
  /** Still unpaid on the bills due in the month, in paise. */
  due: bigint
  /** Full amount of the bills due in the month, in paise. */
  billed: bigint
  billDate: string
  dueDate: string
  /** Everything owed on the card at the end of the month, billed or not, in paise. */
  outstanding: bigint
}

/** Money moved from one account to another, by their ids. */
export type Transfer = { id: string; from: string; to: string; amount: string; movedOn: string; notes: string; updatedAt: string }

export type AccountMovement = { accountId: string; kind: 'received' | 'spent' | 'lent' | 'moved-in' | 'moved-out'; amount: string; date: string; /** By the other person of a joint account. */ partner?: true }

type AccountPayment = { accountId: string; amount: string; paymentDate: string }

/** Whether it added to the account. */
export const cameIn = (movement: Pick<AccountMovement, 'kind'>): boolean => movement.kind === 'received' || movement.kind === 'moved-in'

/** Every saved movement of money into or out of an account. */
export function accountMovements(saved: {
  expenses: { id: string; paymentMethod: string }[]
  income: { status: string; accountId: string | null; actualDate: string | null; actualAmount: string | null }[]
  receivables: { accountId: string; amountLent: string; dateLent: string }[]
  expensePayments: (AccountPayment & { expenseId: string })[]
  cardPayments: AccountPayment[]
  loanPayments: AccountPayment[]
  repayments: AccountPayment[]
  transfers: Transfer[]
}): AccountMovement[] {
  const cashExpenses = new Set(saved.expenses.filter((expense) => expense.paymentMethod !== 'credit_card').map((expense) => expense.id))
  return [
    ...saved.income.flatMap((entry): AccountMovement[] => entry.status === 'received' && entry.accountId && entry.actualDate && entry.actualAmount ? [{ accountId: entry.accountId, kind: 'received', amount: entry.actualAmount, date: entry.actualDate }] : []),
    ...saved.repayments.map((payment): AccountMovement => ({ accountId: payment.accountId, kind: 'received', amount: payment.amount, date: payment.paymentDate })),
    ...[...saved.expensePayments.filter((payment) => cashExpenses.has(payment.expenseId)), ...saved.cardPayments, ...saved.loanPayments].map((payment): AccountMovement => ({ accountId: payment.accountId, kind: 'spent', amount: payment.amount, date: payment.paymentDate })),
    ...saved.receivables.map((receivable): AccountMovement => ({ accountId: receivable.accountId, kind: 'lent', amount: receivable.amountLent, date: receivable.dateLent })),
    ...saved.transfers.flatMap((transfer): AccountMovement[] => [
      { accountId: transfer.from, kind: 'moved-out', amount: transfer.amount, date: transfer.movedOn },
      { accountId: transfer.to, kind: 'moved-in', amount: transfer.amount, date: transfer.movedOn },
    ]),
  ]
}

export type AccountMonth = {
  spent: bigint
  /** What the other person spent from a joint account. */
  partnerSpent: bigint
  received: bigint
  lent: bigint
  /** Moved to and from other accounts of the person. */
  movedIn: bigint
  movedOut: bigint
  /** Null when the account opens after the balance date. */
  balance: bigint | null
}

function dayIn(year: number, monthIndex: number, day: number): string {
  const first = new Date(Date.UTC(year, monthIndex, 1))
  const last = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
  return `${first.toISOString().slice(0, 8)}${String(Math.min(Math.max(day, 1), last)).padStart(2, '0')}`
}

export function monthEnd(monthKey: string): string {
  return dayIn(Number(monthKey.slice(0, 4)), Number(monthKey.slice(5, 7)) - 1, 31)
}

/** The day balances are taken on: the last day of a past month, otherwise today. */
export function balanceDate(monthKey: string, today: string): string {
  const end = monthEnd(monthKey)
  return end < today ? end : today
}

/** One credit card in one month. Without a bill, the dates come from the card's saved cycle. */
export function cardMonth(card: { id: string; billingDay: number; dueDay: number }, expenses: CardPurchase[], payments: CardPayment[], monthKey: string, today: string): CardMonth {
  const purchases = expenses.filter((expense) => expense.paymentMethod === 'credit_card' && expense.cardId === card.id)
  const paid = payments.filter((payment) => payment.cardId === card.id)
  const balances = cardPurchaseBalances(purchases, paid)
  const bills = purchases
    .map((expense) => ({ expense, due: expense.dueDate ?? expense.billingDate, owed: balances.get(expense.id) ?? 0n }))
    .filter((bill) => bill.due.startsWith(monthKey))
    .sort((left, right) => Number(right.owed > 0n) - Number(left.owed > 0n) || left.due.localeCompare(right.due))

  const end = monthEnd(monthKey)
  const asOf = balanceDate(monthKey, today)
  const atEnd = cardPurchaseBalances(purchases.filter((expense) => purchaseDateOf(expense) <= end), paid.filter((payment) => payment.paymentDate <= asOf))

  const year = Number(monthKey.slice(0, 4))
  const month = Number(monthKey.slice(5, 7)) - 1
  return {
    due: bills.reduce((sum, bill) => sum + bill.owed, 0n),
    billed: bills.reduce((sum, bill) => sum + parsePaise(bill.expense.amount), 0n),
    billDate: bills[0]?.expense.billingDate ?? dayIn(year, card.dueDay <= card.billingDay ? month - 1 : month, card.billingDay),
    dueDate: bills[0]?.due ?? dayIn(year, month, card.dueDay),
    outstanding: [...atEnd.values()].reduce((sum, owed) => sum + owed, 0n),
  }
}

/** One account in one month. The balance follows the same rules as cash_position_base in the database. */
export function accountMonth(account: { id: string; openingBalance: string; openingOn: string }, movements: AccountMovement[], monthKey: string, today: string): AccountMonth {
  const asOf = balanceDate(monthKey, today)
  const totals = { spent: 0n, partnerSpent: 0n, received: 0n, lent: 0n, movedIn: 0n, movedOut: 0n }
  let balance = parsePaise(account.openingBalance)
  for (const movement of movements) {
    if (movement.accountId !== account.id || movement.date < account.openingOn) continue
    const amount = parsePaise(movement.amount)
    if (movement.date.startsWith(monthKey)) totals[movement.kind === 'spent' && movement.partner ? 'partnerSpent' : movement.kind === 'moved-in' ? 'movedIn' : movement.kind === 'moved-out' ? 'movedOut' : movement.kind] += amount
    if (movement.date <= asOf) balance += cameIn(movement) ? amount : -amount
  }
  const dayBeforeOpening = new Date(Date.parse(`${account.openingOn}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  return { ...totals, balance: asOf < dayBeforeOpening ? null : balance }
}

export type LoanMonth = {
  /** This month's EMI and what is still unpaid on it, in paise. Both are zero when no EMI falls in the month. */
  emi: bigint
  due: bigint
  dueDate: string
  principal: string
  emisLeft: number
  emisTotal: number
}

type LoanSummary = { id: string; tenureMonths: number; emisRemaining: number; outstandingPrincipal: string }
type LoanEmi = { loanId: string; emiAmount: string; amountPaid: string; dueDate: string; status: string; totalEmis: number; emisRemaining: number; outstandingPrincipal: string }

/** One loan in one month, from the EMIs that fall in it. A foreclosed EMI is no longer owed. */
export function loanMonth(loan: LoanSummary, emis: LoanEmi[]): LoanMonth {
  const mine = emis.filter((emi) => emi.loanId === loan.id && emi.status !== 'foreclosed').sort((left, right) => left.dueDate.localeCompare(right.dueDate))
  const owedOn = (emi: LoanEmi) => {
    const owed = parsePaise(emi.emiAmount) - parsePaise(emi.amountPaid)
    return owed > 0n ? owed : 0n
  }
  const next = mine.find((emi) => owedOn(emi) > 0n) ?? mine[0]
  return {
    emi: mine.reduce((sum, emi) => sum + parsePaise(emi.emiAmount), 0n),
    due: mine.reduce((sum, emi) => sum + owedOn(emi), 0n),
    dueDate: next?.dueDate ?? '',
    principal: next?.outstandingPrincipal ?? loan.outstandingPrincipal,
    emisLeft: next?.emisRemaining ?? loan.emisRemaining,
    emisTotal: next?.totalEmis ?? loan.tenureMonths,
  }
}
