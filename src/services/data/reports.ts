import type { Balances } from '../../domain/netWorth'
import { mapSupabaseError } from '../errors'
import { call, db } from './client'

export type Report = {
  start: string
  end: string
  asOf: string
  openingBalance: string
  expectedIncome: string
  incomeReceived: string
  expensesPaid: string
  expensesUpcoming: string
  expensesOverdue: string
  cardPurchases: string
  cardDues: string
  cardPayments: string
  emisDue: string
  emiPayments: string
  loanOutstandingPrincipal: string
  receivablesOutstanding: string
  expectedRepayments: string
  repaymentsReceived: string
  actualAvailableCash: string
  actualNet: string
  emiInterest: string
  emiPrincipal: string
  projection: {
    opening: string
    income: string
    cashExpenses: string
    lateExpenses: string
    emis: string
    lateEmis: string
    cardDues: string
    /** The part of cardDues that waits to be confirmed, which no card bill shows yet. Missing on an older database. */
    cardToConfirm?: string
    lateCard: string
    lending: string
    repayments: string
    closing: string
    /** What the other person's entries on joint accounts add to it. Missing without a joint account. */
    joint?: string
    /** What the person moved this month on a joint account they have since left, which is added back. */
    jointLeft?: string
  }
  emiSummary: {
    countDue: number
    amountDue: string
    countPaid: number
    amountPaid: string
    amountPending: string
    overdueCount: number
    activeLoans: number
    outstandingPrincipal: string
    remainingInstallments: number
  }
  upcoming: { kind: string; label: string; amount: string; dueDate: string; status: string }[]
}

export async function monthReport(month: string): Promise<Report> {
  return call<Report>(db().rpc('month_report', { p_month: month }))
}

export async function getMonthOpeningBalance(monthStart: string): Promise<string | null> {
  const { data, error } = await db().from('month_opening_balances').select('opening_balance').eq('month_start', monthStart).maybeSingle()
  if (error) throw mapSupabaseError(error)
  return data ? String(data.opening_balance) : null
}

export async function saveMonthOpeningBalance(monthStart: string, amount: string | null): Promise<void> {
  if (amount === null) {
    const { error } = await db().from('month_opening_balances').delete().eq('month_start', monthStart)
    if (error) throw mapSupabaseError(error)
    return
  }
  const { error } = await db().from('month_opening_balances').upsert({ month_start: monthStart, opening_balance: amount }, { onConflict: 'user_id,month_start' })
  if (error) throw mapSupabaseError(error)
}

export async function periodReport(start: string, end: string): Promise<Report> {
  return call<Report>(db().rpc('period_report', { p_start: start, p_end: end }))
}

export async function periodSeries(start: string, end: string): Promise<Report[]> {
  return call<Report[]>(db().rpc('period_series', { p_start: start, p_end: end }))
}

/** Account, card and loan balances at each month end since `from`, and today. */
export async function netWorthBalances(from: string, today: string): Promise<Balances[]> {
  return call<Balances[]>(db().rpc('net_worth_balances', { p_from: from, p_today: today }))
}
