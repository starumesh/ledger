import { owedEmis, type UnpaidEmi } from '../../domain/reminders'
import { withDigits } from '../../domain/lastFour'
import { parsePaise } from '../../domain/money'
import { endAfter } from '../../domain/loanMonths'
import { AppError, mapSupabaseError } from '../errors'
import { todayIso } from '../../lib/format'
import { call, db, everyRow } from './client'
import { accountPayments, type AccountPayment } from './lending'

export type LoanRow = {
  id: string
  name: string
  lender: string
  lastFour?: string | null
  /** The account chosen as its lender. Its EMIs are paid from it. */
  accountId?: string | null
  loanAccount: string | null
  loanType: string
  originalAmount: string
  /** Zero or null when it was never entered. */
  annualInterestRate: string | null
  startDate: string
  endDate: string
  tenureMonths: number
  emiAmount: string
  emiStartDate: string
  emiDueDay: number
  status: string
  foreclosureAmount: string | null
  foreclosureDate: string | null
  emisPaid: number
  emisRemaining: number
  outstandingPrincipal: string
  unpaidEmiSum: string
}

export type InstallmentRow = {
  id: string
  loanId: string
  loanName: string
  lender: string
  installmentNumber: number
  dueDate: string
  openingPrincipal: string
  principalComponent: string
  interestComponent: string
  emiAmount: string
  closingPrincipal: string
  amountPaid: string
  paymentDate: string | null
  status: string
  isOverdue: boolean
}

export type EmiTrackerRow = {
  id: string
  loanId: string
  loanName: string
  lender: string
  emiAmount: string
  dueDate: string
  installmentNumber: number
  totalEmis: number
  emisPaid: number
  emisRemaining: number
  outstandingPrincipal: string
  amountPaid: string
  paymentDate: string | null
  status: string
}

export async function listLoans(): Promise<LoanRow[]> {
  return call<LoanRow[]>(db().rpc('loan_overview'))
}

export async function emiTracker(month: string): Promise<EmiTrackerRow[]> {
  return call<EmiTrackerRow[]>(db().rpc('emi_tracker', { p_month: month }))
}

/** Saves a loan with its EMIs. Without an end date they run until it is repaid. A rate of 0 stands for not entered. */
export async function addLoan(input: { name: string; lender: string; amount: string; rate: string; emi: string; firstDue: string; endDate: string; /** Undefined while they cannot be stored. */ lastFour?: string | null; /** Undefined while it cannot be stored. */ accountId?: string | null }): Promise<void> {
  await call(db().rpc('add_loan', {
    p_name: input.name.trim(),
    p_lender: input.lender.trim() || input.name.trim(),
    p_amount: input.amount,
    p_rate: input.rate,
    p_emi: input.emi,
    p_first_due: input.firstDue,
    p_end: input.endDate || null,
    p_today: todayIso(),
    ...(input.lastFour === undefined ? {} : { p_last_four: input.lastFour }),
    ...(input.accountId === undefined ? {} : { p_account_id: input.accountId }),
  }))
}

/** Every EMI, with those paid on loans deleted since. */
export async function listInstallments(): Promise<InstallmentRow[]> {
  const { data, error } = await everyRow(() => db().from('loan_installments_v').select('*'))
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({
    id: row.id,
    loanId: row.loan_id,
    loanName: row.loan_name,
    lender: row.lender,
    installmentNumber: row.installment_number,
    dueDate: row.due_date,
    openingPrincipal: String(row.opening_principal),
    principalComponent: String(row.principal_component),
    interestComponent: String(row.interest_component),
    emiAmount: String(row.emi_amount),
    closingPrincipal: String(row.closing_principal),
    amountPaid: String(row.amount_paid),
    paymentDate: row.payment_date,
    status: row.derived_status,
    isOverdue: row.is_overdue,
  }))
}

export async function payInstallment(id: string, amount: string, date: string, accountId: string): Promise<void> {
  await call(db().rpc('record_installment_payment', {
    p_installment_id: id,
    p_amount: amount,
    p_date: date,
    p_kind: 'partial',
    p_account_id: accountId,
  }))
}

export function toUnpaidEmis(emis: any[], loans: any[]): UnpaidEmi[] {
  return owedEmis(
    emis.sort((left, right) => left.due_date.localeCompare(right.due_date)).map((row) => ({ id: row.id, loanId: row.loan_id, loanName: withDigits({ name: row.loan_name, lastFour: loans.find((loan) => loan.id === row.loan_id)?.last_four }), dueDate: row.due_date, emiAmount: String(row.emi_amount), amountPaid: String(row.amount_paid), paymentDate: row.payment_date })),
    loans.map((row) => ({ id: row.id, status: row.status, statementDue: row.statement_due ?? null })),
  )
}

/** Unpaid EMIs due up to a date, soonest first, across every loan or for one. */
export async function listUnpaidEmis(through: string, loanId?: string): Promise<UnpaidEmi[]> {
  const [emis, loans] = await Promise.all([
    everyRow(() => db().from('loan_installments_v').select('id, loan_id, loan_name, due_date, emi_amount, amount_paid, payment_date').lte('due_date', through).not('derived_status', 'in', '(paid,foreclosed)')),
    // Every column, because the statement date is missing until its migration has been applied.
    db().from('loans').select('*'),
  ])
  if (emis.error) throw mapSupabaseError(emis.error)
  if (loans.error) throw mapSupabaseError(loans.error)
  return toUnpaidEmis((emis.data ?? []).filter((row) => !loanId || row.loan_id === loanId), loans.data ?? [])
}

/** Records an EMI payment and returns how to take it back. */
export async function recordEmiPayment(emi: UnpaidEmi, amount: string, date: string, accountId: string): Promise<() => Promise<void>> {
  const paymentIds = async () => {
    const { data, error } = await db().from('loan_installment_payments').select('id').eq('installment_id', emi.id)
    if (error) throw mapSupabaseError(error)
    return (data ?? []).map((row) => row.id as string)
  }
  const before = await paymentIds()
  await payInstallment(emi.id, amount, date, accountId)
  return async () => {
    const added = (await paymentIds()).filter((id) => !before.includes(id))
    if (added.length) {
      const removed = await db().from('loan_installment_payments').delete().in('id', added)
      if (removed.error) throw mapSupabaseError(removed.error)
    }
    // The database updates an EMI when a payment is added, not when one is removed.
    const restored = await db().from('loan_installments').update({ amount_paid: emi.amountPaid, payment_date: emi.paymentDate, status: parsePaise(emi.amountPaid) > 0n ? 'partial' : 'upcoming' }).eq('id', emi.id)
    if (restored.error) throw mapSupabaseError(restored.error)
    // Paying the last EMI completes the loan.
    const reopened = await db().from('loans').update({ status: 'active' }).eq('id', emi.loanId).eq('status', 'completed')
    if (reopened.error) throw mapSupabaseError(reopened.error)
  }
}

export function listLoanPayments(): Promise<AccountPayment[]> {
  return accountPayments('loan_installment_payments')
}

/** A payment outside the EMIs: extra, or the one that closed the loan. */
export type LoanExtra = { id: string; loanId: string; accountId: string; closes: boolean; amount: string; paymentDate: string; createdAt: string }

/** Those made in a month given by its first and last day, or every one. */
export async function listLoanExtras(start = '0001-01-01', end = '9999-12-31'): Promise<LoanExtra[]> {
  const { data, error } = await everyRow(() => db().from('loan_installment_payments').select('id, loan_id, account_id, kind, amount, payment_date, created_at').in('kind', ['prepayment', 'foreclosure']).gte('payment_date', start).lte('payment_date', end))
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({ id: row.id, loanId: row.loan_id, accountId: row.account_id, closes: row.kind === 'foreclosure', amount: String(row.amount), paymentDate: row.payment_date, createdAt: row.created_at }))
}

/** Pays extra off the principal. `emi` and `endDate` are how the loan goes on, and without an end date it runs until repaid. */
export async function payLoanExtra(input: { id: string; loanId: string; amount: string; date: string; accountId: string; emi: string; endDate: string }): Promise<void> {
  await call(db().rpc('pay_loan_extra', { p_id: input.id, p_loan_id: input.loanId, p_amount: input.amount, p_date: input.date, p_account_id: input.accountId, p_emi: input.emi, p_end: input.endDate || null, p_today: todayIso() }))
}

export async function closeLoan(input: { id: string; loanId: string; amount: string; date: string; accountId: string }): Promise<void> {
  await call(db().rpc('close_loan', { p_id: input.id, p_loan_id: input.loanId, p_amount: input.amount, p_date: input.date, p_account_id: input.accountId, p_today: todayIso() }))
}

/** Takes back an extra payment, or the one that closed a loan. */
export async function removeLoanPayment(id: string): Promise<void> {
  await call(db().rpc('remove_loan_payment', { p_id: id, p_today: todayIso() }))
}

/** The end date that leaves a saved loan this many months, counting the EMIs not paid yet. */
export async function loanEndAfter(id: string, months: number): Promise<string> {
  const unpaid = await listUnpaidEmis('9999-12-31', id)
  if (!unpaid.length) throw new AppError('This loan has no EMI left to pay.')
  return endAfter(unpaid.map((emi) => emi.dueDate), months)
}

/** A new EMI or rate applies to unpaid EMIs from today on. Without an end date they run until the loan is repaid. */
export async function changeLoan(input: { id: string; name: string; lender: string; emi: string; rate: string; endDate: string; /** Undefined while they cannot be stored. */ lastFour?: string | null; /** Undefined while it cannot be stored. */ accountId?: string | null }): Promise<void> {
  await call(db().rpc('change_loan', {
    p_loan_id: input.id,
    p_name: input.name.trim(),
    p_lender: input.lender.trim() || input.name.trim(),
    p_emi: input.emi,
    p_rate: input.rate,
    p_end: input.endDate || null,
    p_today: todayIso(),
    ...(input.lastFour === undefined ? {} : { p_last_four: input.lastFour }),
    ...(input.accountId === undefined ? {} : { p_account_id: input.accountId }),
  }))
}

/** Deletes a loan. What was already paid on it stays, so past balances do not change. */
export async function deleteLoan(id: string): Promise<void> {
  await call(db().rpc('delete_loan', { p_loan_id: id, p_today: todayIso() }))
}
