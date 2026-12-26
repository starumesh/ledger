import { accountBalances, accountUse, type PotBook } from '../domain/pots'
import { accountMovements } from '../domain/monthCards'
import { statementMovements } from '../domain/statements'
import { parsePaise } from '../domain/money'
import { todayIso } from '../lib/format'
import { AppError } from './errors'
import * as api from './repository'

/** `balances` has what every account holds today, by id. `accounts` includes those no longer in use, for their names. */
export type PotData = { book: PotBook; accounts: api.Account[]; balances: Map<string, bigint | null> }

/** Pots, and what each account holds. Null while pots cannot be stored yet. */
export async function loadPotData(): Promise<PotData | null> {
  const book = await api.listPots()
  if (!book) return null
  const [accounts, expenses, income, expensePayments, receivables, cardPayments, loanPayments, repayments, uploads] = await Promise.all([
    api.listAccounts(), api.listExpenses(), api.listIncome(), api.listExpensePayments(), api.listReceivables(), api.listStatementPayments(), api.listLoanPayments(), api.listReceivableRepayments(), api.listStatementUploads(),
  ])
  const movements = accountMovements({ expenses, income, receivables, expensePayments, cardPayments, loanPayments, repayments })
  return { book, accounts, balances: accountBalances(accounts, [...movements, ...statementMovements(uploads ?? [], movements, accounts)], todayIso()) }
}

/** Sets money aside, after checking against the latest figures that the account has it free. */
export async function setMoneyAside(potId: string, accountId: string, amount: string, month = ''): Promise<void> {
  const latest = await loadPotData()
  if (!latest || parsePaise(amount) > accountUse(accountId, latest.balances, latest.book).free) {
    throw new AppError('That account does not have this much free to spend. Choose a smaller amount or another account.')
  }
  await api.recordSetAside(potId, accountId, amount, month)
}
