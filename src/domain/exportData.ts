import type { Account, CardRow, ExpenseRow, IncomeRow, InstallmentRow, LoanExtra, LoanRow, ReceivableRow, RepaymentRow } from '../services/repository'
import { cardPurchaseBalances, purchaseDateOf } from './cardPurchase'
import { sectionLabel, type HoldingFigures, type Investment } from './investments'
import { formatPaise, parsePaise } from './money'
import { monthEnd, type AccountMovement, type Transfer } from './monthCards'
import { potFigures, type PotBook } from './pots'
import { billedInMonth, paidPurchases, statementMovements, withCardStatements, type StatementUpload } from './statements'

export const EXPORT_COLUMNS = [
  'Date', 'Type', 'Money', 'Amount', 'Amount settled', 'Settled on', 'Status', 'Category', 'Person / Vendor', 'Account', 'Card / Loan', 'Bill date', 'Due / expected date', 'Notes', 'Tag',
] as const

export type ExportRow = Record<(typeof EXPORT_COLUMNS)[number], string>

export type ExportSource = {
  expenses: ExpenseRow[]
  /** The ids of those that wait to be confirmed. They are on no card bill yet. */
  waiting?: Set<string>
  /** The tag of each expense that has one, by its id. */
  tags?: Map<string, string>
  income: IncomeRow[]
  installments: InstallmentRow[]
  /** Extra loan payments, and those that closed a loan. */
  loanExtras?: LoanExtra[]
  loans?: Pick<LoanRow, 'id' | 'name'>[]
  receivables: ReceivableRow[]
  repayments: RepaymentRow[]
  statements: { id: string; cardId: string; statementDate: string; dueDate: string }[]
  cardPayments: { statementId: string; accountId: string; amount: string; paymentDate: string }[]
  uploads: StatementUpload[]
  movements: AccountMovement[]
  transfers: Transfer[]
  accounts: Pick<Account, 'id' | 'name' | 'openingOn'>[]
  cards: Pick<CardRow, 'id' | 'name'>[]
}

export type ExportPeriod = 'this-month' | 'last-month' | 'this-year' | 'last-year' | 'all' | 'custom'

/** First and last day of a period. The financial year runs April to March. An empty date means no limit. */
export function exportRange(period: Exclude<ExportPeriod, 'custom'>, today: string): { start: string; end: string } {
  const year = Number(today.slice(0, 4))
  const month = Number(today.slice(5, 7))
  if (period === 'all') return { start: '', end: '' }
  if (period === 'this-month') return { start: `${today.slice(0, 7)}-01`, end: monthEnd(today.slice(0, 7)) }
  if (period === 'last-month') {
    const key = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`
    return { start: `${key}-01`, end: monthEnd(key) }
  }
  const first = (month >= 4 ? year : year - 1) - (period === 'last-year' ? 1 : 0)
  return { start: `${first}-04-01`, end: `${first + 1}-03-31` }
}

/**
 * One row for each saved entry in the period, oldest first.
 * "Money" keeps card purchases apart from cash, because the card bill payment is the cash that leaves an account.
 */
export function exportRows(source: ExportSource, range: { start: string; end: string }, today: string): ExportRow[] {
  const accountName = (id: string | null) => source.accounts.find((account) => account.id === id)?.name ?? ''
  const cardName = (id: string | null | undefined) => source.cards.find((card) => card.id === id)?.name ?? ''
  const row = (values: Partial<ExportRow>): ExportRow => ({ ...Object.fromEntries(EXPORT_COLUMNS.map((column) => [column, ''])) as ExportRow, ...values })
  const statementOf = new Map(source.statements.map((statement) => [statement.id, statement]))
  const confirmed = source.expenses.filter((expense) => !source.waiting?.has(expense.id))
  const purchases = withCardStatements(confirmed, source.uploads)
  const counted = new Map(purchases.map((purchase) => [purchase.id, purchase]))
  const balances = cardPurchaseBalances(purchases, source.cardPayments.flatMap((payment) => {
    const cardId = statementOf.get(payment.statementId)?.cardId
    return cardId ? [{ cardId, amount: payment.amount, paymentDate: payment.paymentDate }] : []
  }))
  const paid = paidPurchases(purchases, balances, source.uploads)
  const rows: ExportRow[] = []

  for (const expense of source.expenses) {
    const card = expense.paymentMethod === 'credit_card'
    const owed = balances.get(expense.id)
    rows.push(row({
      Date: purchaseDateOf(expense),
      Type: card ? 'Card expense' : expense.name,
      Money: card ? 'On card' : 'Out',
      Amount: expense.amount,
      'Amount settled': owed === undefined ? expense.amountPaid : formatPaise(parsePaise(counted.get(expense.id)!.amount) - owed),
      'Settled on': expense.paymentDate ?? '',
      Status: card && source.waiting?.has(expense.id) ? 'to confirm' : card && paid(expense) ? 'paid' : expense.status,
      Category: expense.categoryName,
      'Person / Vendor': expense.personName ?? '',
      Account: card ? '' : accountName(expense.accountId),
      'Card / Loan': card ? cardName(expense.cardId) : '',
      'Bill date': card ? expense.billingDate : '',
      'Due / expected date': expense.dueDate ?? '',
      Notes: expense.notes ?? '',
      Tag: source.tags?.get(expense.id) ?? '',
    }))
  }
  // What an uploaded statement shows beyond the entries, so that the file adds up to the same totals as the ledger.
  for (const purchase of purchases.slice(confirmed.length)) {
    const owed = balances.get(purchase.id) ?? 0n
    rows.push(row({
      Date: purchase.billingDate,
      Type: 'Card statement, not itemised',
      Money: 'On card',
      Amount: purchase.amount,
      'Amount settled': formatPaise(parsePaise(purchase.amount) - owed),
      Status: owed === 0n ? 'paid' : (purchase.dueDate ?? '') < today ? 'overdue' : 'pending',
      'Card / Loan': cardName(purchase.cardId),
      'Bill date': purchase.billingDate,
      'Due / expected date': purchase.dueDate ?? '',
    }))
  }
  // Entries can add up to more than the amount entered for their bill. Only that amount counts.
  for (const bill of source.uploads) {
    if (bill.kind !== 'card') continue
    const extra = billedInMonth(confirmed, bill.cardId, bill.month.slice(0, 7)) - parsePaise(bill.amountDue)
    if (extra <= 0n) continue
    const open = purchases.some((purchase) => purchase.cardId === bill.cardId && purchase.dueDate === bill.dueDate && (balances.get(purchase.id) ?? 0n) > 0n)
    rows.push(row({
      Date: bill.statementDate,
      Type: 'Card bill, less than its entries',
      Money: 'On card',
      Amount: formatPaise(-extra),
      'Amount settled': '0.00',
      Status: !open ? 'paid' : bill.dueDate < today ? 'overdue' : 'pending',
      'Card / Loan': cardName(bill.cardId),
      'Bill date': bill.statementDate,
      'Due / expected date': bill.dueDate,
    }))
  }
  for (const movement of statementMovements(source.uploads, source.movements, source.accounts)) {
    rows.push(row({
      Date: movement.date,
      Type: 'Account statement, not itemised',
      Money: movement.kind === 'received' ? 'In' : 'Out',
      Amount: movement.amount,
      'Amount settled': movement.amount,
      Status: 'recorded',
      Account: accountName(movement.accountId),
    }))
  }
  for (const transfer of source.transfers) {
    rows.push(row({
      Date: transfer.movedOn,
      Type: 'Transfer',
      Money: 'Between accounts',
      Amount: transfer.amount,
      'Amount settled': transfer.amount,
      'Settled on': transfer.movedOn,
      Status: 'recorded',
      Account: `${accountName(transfer.from)} to ${accountName(transfer.to)}`,
      Notes: transfer.notes,
    }))
  }
  for (const entry of source.income) {
    rows.push(row({
      Date: entry.actualDate ?? entry.expectedDate,
      Type: entry.source,
      Money: 'In',
      Amount: entry.actualAmount ?? entry.expectedAmount,
      'Amount settled': entry.actualAmount ?? '',
      'Settled on': entry.actualDate ?? '',
      Status: entry.status,
      Category: entry.categoryName,
      Account: accountName(entry.accountId),
      'Due / expected date': entry.expectedDate,
      Notes: entry.notes || entry.description || '',
    }))
  }
  for (const payment of source.cardPayments) {
    const statement = statementOf.get(payment.statementId)
    rows.push(row({
      Date: payment.paymentDate,
      Type: 'Card bill payment',
      Money: 'Out',
      Amount: payment.amount,
      'Amount settled': payment.amount,
      'Settled on': payment.paymentDate,
      Status: 'paid',
      Account: accountName(payment.accountId),
      'Card / Loan': cardName(statement?.cardId),
    }))
  }
  const thisMonthEnd = monthEnd(today.slice(0, 7))
  for (const emi of source.installments) {
    // The rest of a loan's schedule is not an entry yet, and one left when its loan was closed early is no longer due.
    if ((emi.dueDate > thisMonthEnd || emi.status === 'foreclosed') && Number(emi.amountPaid) === 0) continue
    rows.push(row({
      Date: emi.dueDate,
      Type: 'Loan EMI',
      Money: 'Out',
      Amount: emi.emiAmount,
      'Amount settled': emi.amountPaid,
      'Settled on': emi.paymentDate ?? '',
      Status: emi.status,
      'Card / Loan': emi.loanName,
      'Due / expected date': emi.dueDate,
      Notes: `EMI ${emi.installmentNumber}`,
    }))
  }
  for (const extra of source.loanExtras ?? []) {
    rows.push(row({
      Date: extra.paymentDate,
      Type: extra.closes ? 'Loan closing payment' : 'Extra loan payment',
      Money: 'Out',
      Amount: extra.amount,
      'Amount settled': extra.amount,
      'Settled on': extra.paymentDate,
      Status: 'paid',
      Account: accountName(extra.accountId),
      'Card / Loan': source.loans?.find((loan) => loan.id === extra.loanId)?.name ?? '',
    }))
  }
  const receivableOf = new Map(source.receivables.map((receivable) => [receivable.id, receivable]))
  for (const receivable of source.receivables) {
    rows.push(row({
      Date: receivable.dateLent,
      Type: 'Receivable',
      Money: 'Out',
      Amount: receivable.amountLent,
      'Amount settled': receivable.amountRepaid,
      Status: receivable.status,
      'Person / Vendor': receivable.personName,
      Account: accountName(receivable.accountId),
      'Due / expected date': receivable.expectedRepaymentDate ?? '',
      Notes: receivable.notes ?? '',
    }))
  }
  for (const repayment of source.repayments) {
    const receivable = receivableOf.get(repayment.receivableId)
    rows.push(row({
      Date: repayment.paymentDate,
      Type: 'Repayment received',
      Money: 'In',
      Amount: repayment.amount,
      'Amount settled': repayment.amount,
      'Settled on': repayment.paymentDate,
      Status: 'received',
      'Person / Vendor': receivable?.personName ?? '',
      Account: accountName(receivable?.accountId ?? null),
      Notes: repayment.notes ?? '',
    }))
  }
  const twoDecimals = (value: string) => value && formatPaise(parsePaise(value))
  return rows
    .map((item) => ({ ...item, Amount: twoDecimals(item.Amount), 'Amount settled': twoDecimals(item['Amount settled']) }))
    .filter((item) => (!range.start || item.Date >= range.start) && (!range.end || item.Date <= range.end))
    .sort((left, right) => left.Date.localeCompare(right.Date))
}

function csvCell(value: string): string {
  // A leading apostrophe stops a spreadsheet from running typed text as a formula.
  const text = /^[=+\-@\t\r]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export const INVESTMENT_COLUMNS = [
  'Name', 'Kind', 'Held with', 'Status', 'Invested', 'Current value', 'Gain or loss', 'Figures entered on', 'Units', 'Interest rate (% a year)', 'Monthly amount', 'Started on', 'Matures on', 'Maturity amount', 'Savings pot', 'Notes',
] as const

export type HoldingToExport = { investment: Investment; figures: HoldingFigures }

/** One row for each investment, with the same figures as the Investments screen. Those without a value of their own leave it empty. */
export function investmentRows(holdings: HoldingToExport[], book: PotBook | null): Record<(typeof INVESTMENT_COLUMNS)[number], string>[] {
  const potName = (id: string) => book?.pots.find((pot) => pot.id === book.links.get(id))?.name ?? ''
  return holdings.map(({ investment, figures }) => ({
    Name: investment.name,
    Kind: sectionLabel(investment),
    'Held with': investment.institution,
    Status: investment.enabled ? 'open' : 'closed',
    Invested: formatPaise(figures.invested),
    'Current value': figures.valued ? formatPaise(figures.value) : '',
    'Gain or loss': figures.valued ? formatPaise(figures.value - figures.invested) : '',
    'Figures entered on': investment.valuedOn,
    Units: investment.units,
    'Interest rate (% a year)': investment.annualRate,
    'Monthly amount': investment.monthlyAmount,
    'Started on': investment.startedOn,
    'Matures on': investment.maturesOn,
    'Maturity amount': investment.maturityAmount,
    'Savings pot': potName(investment.id),
    Notes: investment.notes,
  }))
}

export const POT_COLUMNS = ['Name', 'Status', 'Target', 'Saved', 'Left to save', 'Target date', 'Started on', 'Ended on', 'Set aside in accounts', 'Investments'] as const

/** One row for each savings pot, with the same figures as its card. */
export function potRows(book: PotBook, holdings: HoldingToExport[], accounts: { id: string; name: string }[]): Record<(typeof POT_COLUMNS)[number], string>[] {
  const values = holdings.map(({ investment, figures }) => ({ investment, value: figures.value }))
  return book.pots.map((pot) => {
    const figures = potFigures(pot, book, values)
    return {
      Name: pot.name,
      Status: pot.status,
      Target: formatPaise(figures.target),
      Saved: formatPaise(figures.saved),
      'Left to save': formatPaise(figures.left),
      'Target date': pot.targetDate,
      'Started on': pot.createdOn,
      'Ended on': pot.endedOn,
      'Set aside in accounts': figures.accounts.map((item) => `${accounts.find((account) => account.id === item.accountId)?.name ?? ''} ${formatPaise(item.amount)}`).join('; '),
      Investments: figures.holdings.filter((holding) => holding.investment.enabled).map((holding) => `${holding.investment.name} ${formatPaise(holding.value)}`).join('; '),
    }
  })
}

/** The byte order mark lets Excel read names in any script. */
export function toCsv<Column extends string>(rows: Record<Column, string>[], columns: readonly Column[]): string {
  const lines = [columns.map(csvCell).join(','), ...rows.map((item) => columns.map((column) => csvCell(item[column])).join(','))]
  return `\uFEFF${lines.join('\r\n')}\r\n`
}
