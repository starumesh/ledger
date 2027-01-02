import type { JointCard } from '../domain/joint'
import { paymentsByCard, purchaseDateOf, type CardPayment, type CardPurchase } from '../domain/cardPurchase'
import { INVESTED_NAMES, RETURN_NAMES, investedPayments, investmentEntries, type EntryLinks, type InvestedPayment, type Investment, type InvestmentEntry, type InvestmentMovement } from '../domain/investments'
import type { EntryKind, ItemData } from '../domain/itemInsights'
import type { Numbered } from '../domain/lastFour'
import { formatPaise, parsePaise } from '../domain/money'
import { accountMovements, monthEnd, type AccountMovement, type Transfer } from '../domain/monthCards'
import type { RecurringMarks } from '../domain/recurring'
import { REMINDER_DAYS, addDays, type UnpaidEmi } from '../domain/reminders'
import type { StatementUpload } from '../domain/statements'
import { todayIso } from '../lib/format'
import { mapSupabaseError } from './errors'
import { listAddedBy } from './family'
import * as api from './repository'
import type { Account, CardRow, Category, EmiTrackerRow, ExpenseRow, IncomeRow, LoanExtra, LoanRow, Person, ReceivableRow, Report, Widgets } from './repository'

/*
 * What each screen needs, in one request. The database gives the entries of the month on screen and adds up everything
 * else, as 20261231180000_lighter_loading.sql describes. Until that file has been run, every entry is read as before.
 * tests/screens.test.ts checks that both ways lead to the same figures.
 */

/** One request for a whole screen, or null while the database cannot answer it yet. */
async function ask<T = any>(name: string, args: Record<string, unknown>): Promise<T | null> {
  await api.settingsSaved()
  const { data, error } = await api.db().rpc(name, args)
  if (error && ['PGRST202', '42883'].includes(error.code)) {
    console.warn('Loading every entry instead of one month:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return data as T
}

/** A card bill payment made in the month on screen, with the bill it was saved against. */
export type BillPayment = { id: string; cardId: string; accountId: string; amount: string; paymentDate: string; updatedAt: string; statementDate: string; dueDate: string }

export type LedgerData = {
  report: Report
  /** At least every entry of the month, and those still to be confirmed from before it. */
  expenses: ExpenseRow[]
  income: IncomeRow[]
  /** Every card purchase, except those that wait to be confirmed. Those that do not touch the month can be added up, one for each bill. */
  purchases: CardPurchase[]
  /** Every card payment, which can be added up for each day. */
  cardPayments: CardPayment[]
  billPayments: BillPayment[]
  /** Money in and out of the accounts, which can be added up for each month. */
  movements: AccountMovement[]
  /** At least those of the month. Null while they cannot be stored yet. */
  transfers: Transfer[] | null
  emis: EmiTrackerRow[]
  unpaidEmis: UnpaidEmi[]
  /** Extra loan payments made in the month, and those that closed a loan. */
  loanExtras?: LoanExtra[]
  /** At least those of the month, and those not fully repaid. */
  receivables: ReceivableRow[]
  /** Everyone money was ever lent to. */
  receivableNames: string[]
  cards: CardRow[]
  loans: LoanRow[]
  accounts: Account[]
  categories: Category[]
  people: Person[]
  opening: string | null
  widgets: Widgets
  /** Null while they cannot be stored yet. */
  uploads: StatementUpload[] | null
  investments: Investment[] | null
  links?: EntryLinks
  marks: RecurringMarks | null
  /** Who added each entry that the owner did not add, by its line in the ledger. */
  addedBy: Map<string, string>
}

type Row = Record<string, any>

const toPurchase = (row: Row): CardPurchase => ({ id: row.id, cardId: row.card_id, amount: String(row.amount), paymentMethod: 'credit_card', purchaseDate: row.purchase_date, billingDate: row.billing_date, dueDate: row.due_date, status: '' })
const toPurchases = (activity: Row) => api.newestFirst(activity.purchases as Row[], (row) => row.due_date).map(toPurchase)
const toCardPayments = (activity: Row): CardPayment[] => activity.payments.map((row: Row) => ({ cardId: row.card_id, amount: String(row.amount), paymentDate: row.payment_date, ...(row.partner ? { partner: true } : {}) }))
const toMovements = (rows: Row[]): AccountMovement[] => rows.map((row) => ({ accountId: row.account_id, kind: row.kind, amount: String(row.amount), date: row.day, ...(row.partner ? { partner: true } : {}) }))
const toExpenses = (rows: Row[]) => api.newestFirst([...rows], (row) => row.due_date).map(api.toExpense)
const toIncomes = (rows: Row[]) => api.newestFirst([...rows], (row) => row.expected_date).map(api.toIncome)

/** Reads the links kept beside the entries. An entry that added itself says nothing about when the money moved. */
function toLinks(expenses: Row[], income: Row[]): EntryLinks {
  return {
    expenses: new Map(expenses.filter((row) => row.investment_id).map((row) => [row.id, { investmentId: row.investment_id, enteredAt: row.to_confirm ? '' : row.created_at, included: row.investment_included }])),
    income: new Map(income.filter((row) => row.investment_id).map((row) => [row.id, { investmentId: row.investment_id, included: row.investment_included }])),
  }
}

function toMarks(expenses: Row[], income: Row[]): RecurringMarks {
  const marks = (rows: Row[]) => new Map(rows.filter((row) => row.recurring_rule_id).map((row): [string, boolean] => [row.id, row.to_confirm]))
  return { expenses: marks(expenses), income: marks(income) }
}

function toAddedBy(expenses: Row[], income: Row[]): Map<string, string> {
  const named = (rows: Row[], table: string) => rows.filter((row) => row.added_by_name).map((row): [string, string] => [`${table}-${row.id}`, row.added_by_name])
  return new Map([...named(expenses, 'expense'), ...named(income, 'income')])
}

export async function loadLedger(month: string): Promise<LedgerData> {
  const today = todayIso()
  const through = addDays(today, REMINDER_DAYS)
  const [data, loanExtras] = await Promise.all([
    ask('ledger_screen', { p_month: month, p_today: today, p_through: through }),
    api.listLoanExtras(month, monthEnd(month.slice(0, 7))),
  ])
  if (!data) return { ...await loadWholeLedger(month, through), loanExtras }
  return {
    loanExtras,
    report: data.report,
    expenses: toExpenses(data.expenses),
    income: toIncomes(data.income),
    purchases: toPurchases(data.card_activity),
    cardPayments: toCardPayments(data.card_activity),
    billPayments: data.card_payments.map((row: Row): BillPayment => ({ id: row.id, cardId: row.card_id, accountId: row.account_id, amount: String(row.amount), paymentDate: row.payment_date, updatedAt: row.updated_at, statementDate: row.statement_date, dueDate: row.due_date })),
    movements: toMovements(data.account_activity),
    transfers: data.transfers?.map(api.toTransfer) ?? null,
    emis: data.emis,
    unpaidEmis: api.toUnpaidEmis(data.unpaid.emis, data.unpaid.loans),
    receivables: api.newestFirst(data.receivables as Row[], (row) => row.date_lent).map(api.toReceivable),
    receivableNames: data.receivable_names,
    cards: data.cards,
    loans: data.loans,
    accounts: data.accounts.map(api.toAccount),
    categories: data.categories.map(api.toCategory),
    people: data.people,
    opening: data.opening === null ? null : String(data.opening),
    widgets: data.widgets ?? {},
    uploads: data.uploads.map(api.toStatementUpload),
    investments: data.investments.map(api.toInvestment),
    links: toLinks(data.expenses, data.income),
    marks: toMarks(data.expenses, data.income),
    addedBy: toAddedBy(data.expenses, data.income),
  }
}

/** The ledger still opens if investments cannot be read. Their field is then left out and saved links stay as they are. */
async function loadInvestments(): Promise<{ investments: Investment[]; links: EntryLinks } | null> {
  try {
    const investments = await api.listInvestments()
    return investments && { investments, links: await api.listInvestmentLinks() }
  } catch (err) {
    console.error('Loading investments failed', err)
    return null
  }
}

async function loadWholeLedger(month: string, through: string): Promise<LedgerData> {
  const [report, expenses, income, emis, receivables, cards, loans, categories, accounts, statements, payments, people, opening, expensePayments, loanPayments, repayments, widgets, uploads, held, marks, unpaidEmis, addedBy, transfers] = await Promise.all([
    api.monthReport(month),
    api.listExpenses(),
    api.listIncome(),
    api.emiTracker(month),
    api.listReceivables(),
    api.listCards(),
    api.listLoans(),
    api.listCategories(),
    api.listAccounts(),
    api.listStatementRows(),
    api.listStatementPayments(),
    api.listPeople().catch(() => []),
    api.getMonthOpeningBalance(month),
    api.listExpensePayments(),
    api.listLoanPayments(),
    api.listReceivableRepayments(),
    api.getWidgets().catch((): Widgets => ({})),
    api.listStatementUploads(),
    loadInvestments(),
    api.listRecurringMarks(),
    api.listUnpaidEmis(through),
    listAddedBy(),
    api.listTransfers(),
  ])
  return {
    report, expenses, income, emis, unpaidEmis, receivables, cards, loans, accounts, categories, people, opening, widgets, uploads, marks, addedBy, transfers,
    purchases: expenses.filter((expense) => expense.paymentMethod === 'credit_card' && !marks?.expenses.get(expense.id)),
    cardPayments: paymentsByCard(statements, payments),
    billPayments: payments.flatMap((payment) => {
      const statement = statements.find((item) => item.id === payment.statementId)
      return payment.paymentDate.startsWith(month.slice(0, 7)) && statement ? [{ ...payment, cardId: statement.cardId, statementDate: statement.statementDate, dueDate: statement.dueDate }] : []
    }),
    movements: accountMovements({ expenses, income, receivables, expensePayments, cardPayments: payments, loanPayments, repayments, transfers: transfers ?? [] }),
    receivableNames: receivables.map((receivable) => receivable.personName),
    investments: held?.investments ?? null,
    links: held?.links,
  }
}

export type ReminderData = Pick<LedgerData, 'widgets' | 'purchases' | 'cardPayments' | 'uploads' | 'unpaidEmis'> & { cards: ({ id: string; joint?: JointCard | null } & Numbered)[] }

export async function loadReminderData(): Promise<ReminderData> {
  const today = todayIso()
  const through = addDays(today, REMINDER_DAYS)
  const data = await ask('reminder_activity', { p_today: today, p_through: through })
  if (data) return { widgets: data.widgets ?? {}, cards: data.cards, purchases: toPurchases(data.card_activity), cardPayments: toCardPayments(data.card_activity), uploads: data.uploads.map(api.toStatementUpload), unpaidEmis: api.toUnpaidEmis(data.unpaid.emis, data.unpaid.loans) }
  const [widgets, purchases, uploads, statements, payments, cards, unpaidEmis, marks] = await Promise.all([
    api.getWidgets(), api.listExpenses(), api.listStatementUploads(), api.listStatementRows(), api.listStatementPayments(), api.listCards(), api.listUnpaidEmis(through), api.listRecurringMarks(),
  ])
  return { widgets, cards, purchases: purchases.filter((expense) => !marks?.expenses.get(expense.id)), cardPayments: paymentsByCard(statements, payments), uploads, unpaidEmis }
}

export type AccountActivity = Pick<LedgerData, 'accounts' | 'movements' | 'uploads'>

export async function loadAccountActivity(): Promise<AccountActivity> {
  const data = await ask('balance_activity', { p_today: todayIso() })
  if (data) return { accounts: data.accounts.map(api.toAccount), movements: toMovements(data.account_activity), uploads: data.uploads.map(api.toStatementUpload) }
  const [accounts, expenses, income, expensePayments, receivables, cardPayments, loanPayments, repayments, uploads, transfers] = await Promise.all([
    api.listAccounts(), api.listExpenses(), api.listIncome(), api.listExpensePayments(), api.listReceivables(), api.listStatementPayments(), api.listLoanPayments(), api.listReceivableRepayments(), api.listStatementUploads(), api.listTransfers(),
  ])
  return { accounts, uploads, movements: accountMovements({ expenses, income, receivables, expensePayments, cardPayments, loanPayments, repayments, transfers: transfers ?? [] }) }
}

const NO_LINKS: EntryLinks = { expenses: new Map(), income: new Map() }

const toPayments = (rows: Row[]) => rows.map((row) => ({ expenseId: row.expense_id as string, accountId: row.account_id as string, amount: String(row.amount), paymentDate: row.payment_date as string, recordedAt: row.created_at as string }))

/** Every ledger entry about investments, and the money each linked one has moved. `investments` is null while they cannot be stored yet. */
export async function loadInvestmentActivity(): Promise<{ investments: Investment[] | null; accounts: Account[]; entries: InvestmentEntry[]; movements: InvestmentMovement[] }> {
  const [investments, data] = await Promise.all([api.listInvestments(), ask('investment_activity', { p_paid_in: INVESTED_NAMES, p_returns: RETURN_NAMES })])
  if (data) return { investments, accounts: data.accounts.map(api.toAccount), ...investmentEntries(toExpenses(data.expenses), toIncomes(data.income), toPayments(data.payments), toLinks(data.expenses, data.income)) }
  const [expenses, income, payments, accounts, links] = await Promise.all([api.listExpenses(), api.listIncome(), api.listExpensePayments(), api.listAccounts(), investments ? api.listInvestmentLinks() : NO_LINKS])
  return { investments, accounts, ...investmentEntries(expenses, income, payments, links) }
}

type Total = { name: string; amount: string }
export type InsightsData = {
  /** Payments into investments, at least for every month that the range touches. */
  invested: InvestedPayment[]
  breakdown: Record<'cards' | 'accounts' | 'people' | 'invested', Total[]>
}

/** Largest first, then by name. */
const ranked = (totals: Iterable<[string, bigint]>): Total[] => [...totals]
  .sort(([left, a], [right, b]) => b > a ? 1 : b < a ? -1 : left.localeCompare(right))
  .map(([name, amount]) => ({ name, amount: formatPaise(amount) }))

const add = (totals: Map<string, bigint>, key: string, amount: bigint) => totals.set(key, (totals.get(key) ?? 0n) + amount)

export async function loadInsights(start: string, end: string): Promise<InsightsData> {
  const inRange = (date: string) => date >= start && date <= end
  const byType = (invested: InvestedPayment[]) => {
    const totals = new Map<string, bigint>()
    for (const payment of invested) if (inRange(payment.day)) add(totals, payment.type, payment.amount)
    return ranked(totals)
  }
  const data = await ask('insights_activity', { p_start: start, p_end: end, p_paid_in: INVESTED_NAMES })
  if (data) {
    const invested = investedPayments(toExpenses(data.expenses), toPayments(data.payments), toLinks(data.expenses, []), data.investments.map(api.toInvestment))
    const totals = (rows: Row[]) => ranked(rows.map((row): [string, bigint] => [row.name, parsePaise(String(row.amount))]))
    return { invested, breakdown: { invested: byType(invested), cards: totals(data.cards), accounts: totals(data.accounts), people: totals(data.people) } }
  }
  const [expenses, accounts, cards, payments, investments] = await Promise.all([api.listExpenses(), api.listAccounts(), api.listCards(), api.listExpensePayments(), api.listInvestments()])
  const invested = investedPayments(expenses, payments, investments ? await api.listInvestmentLinks() : NO_LINKS, investments ?? [])
  const investedIds = new Set(invested.map((payment) => payment.expenseId))
  const cardTotals = new Map<string, bigint>()
  const accountTotals = new Map<string, bigint>()
  const personTotals = new Map<string, bigint>()
  for (const expense of expenses) {
    if (!inRange(purchaseDateOf(expense))) continue
    if (expense.paymentMethod === 'credit_card' && expense.cardId) add(cardTotals, expense.cardId, parsePaise(expense.amount))
    const person = expense.personName?.trim()
    if (person && !investedIds.has(expense.id)) add(personTotals, person, parsePaise(expense.amount))
  }
  for (const payment of payments) if (inRange(payment.paymentDate) && !investedIds.has(payment.expenseId)) add(accountTotals, payment.accountId, parsePaise(payment.amount))
  const named = (totals: Map<string, bigint>, list: { id: string; name: string }[]) => ranked([...totals].map(([id, amount]): [string, bigint] => [list.find((item) => item.id === id)?.name ?? id, amount]))
  return { invested, breakdown: { invested: byType(invested), cards: named(cardTotals, cards), accounts: named(accountTotals, accounts), people: ranked(personTotals) } }
}

/** What Insights by account, card, person and loan adds up. Null while the database cannot answer it yet. */
export async function loadItemInsights(start: string, end: string): Promise<ItemData | null> {
  const data = await ask('item_insights', { p_start: start, p_end: end, p_today: todayIso(), p_paid_in: INVESTED_NAMES })
  if (!data) return null
  const paise = (value: unknown) => parsePaise(String(value ?? 0))
  const numbered = (row: Row) => ({ id: row.id as string, name: row.name as string, lastFour: row.last_four as string | null, enabled: row.enabled as boolean })
  return {
    asOf: data.as_of,
    entries: data.entries.map((row: Row) => ({
      id: row.id, kind: row.kind as EntryKind, day: row.day, amount: paise(row.amount), name: row.name ?? '', notes: row.notes ?? '', category: row.category ?? '',
      accountId: row.account_id, toAccountId: row.to_account_id, cardId: row.card_id, loanId: row.loan_id, person: row.person,
      principal: paise(row.principal), interest: paise(row.interest), waiting: row.waiting,
    })),
    accounts: data.accounts.map((row: Row) => ({ ...numbered(row), openingOn: row.opening_on, joint: (row.joint ?? null) as string | null, balance: row.balance === null ? null : paise(row.balance) })),
    cards: data.cards.map((row: Row) => ({ ...numbered(row), joint: (row.joint ?? null) as string | null, owed: paise(row.owed) })),
    loans: data.loans.map((row: Row) => ({ ...numbered(row), owed: paise(row.owed), emisLeft: row.emis_left })),
    people: data.people.map((row: Row) => ({ name: row.name, owed: paise(row.owed) })),
  }
}
