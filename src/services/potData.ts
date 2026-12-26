import { accountBalances, accountUse, type PotBook } from '../domain/pots'
import { statementMovements } from '../domain/statements'
import { parsePaise } from '../domain/money'
import { todayIso } from '../lib/format'
import { AppError } from './errors'
import * as api from './repository'
import { loadAccountActivity } from './screens'

/** `balances` has what every account holds today, by id. `accounts` includes those no longer in use, for their names. */
export type PotData = { book: PotBook; accounts: api.Account[]; balances: Map<string, bigint | null> }

/** Pots, and what each account holds. Null while pots cannot be stored yet. */
export async function loadPotData(): Promise<PotData | null> {
  const [book, { accounts, movements, uploads }] = await Promise.all([api.listPots(), loadAccountActivity()])
  return book && { book, accounts, balances: accountBalances(accounts, [...movements, ...statementMovements(uploads ?? [], movements, accounts)], todayIso()) }
}

/** Tags money with a pot, after checking against the latest figures that the account holds it. */
export async function setMoneyAside(potId: string, accountId: string, amount: string): Promise<void> {
  const latest = await loadPotData()
  if (!latest || parsePaise(amount) > accountUse(accountId, latest.balances, latest.book).free) {
    throw new AppError('That account does not have this much left to add. Choose a smaller amount or another account.')
  }
  await api.recordSetAside(potId, accountId, amount)
}
