import { owedEmis, type UnpaidEmi } from '../../domain/reminders'
import { parsePaise } from '../../domain/money'
import { mapSupabaseError } from '../errors'
import { todayIso } from '../../lib/format'
import { call, db, everyRow } from './client'
import { accountPayments, type AccountPayment } from './lending'

export type LoanRow = {
  id: string
  name: string
  lender: string
  loanAccount: string | null
  loanType: string
  originalAmount: string
  annualInterestRate: string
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

export async function createLoan(input: {
  name: string
  lender: string
  loanAccount: string
  loanType: string
  originalAmount: string | null
  rate: string | null
  startDate: string
  tenure: number
  emi: string
  firstDue: string
}): Promise<string> {
  return call<string>(db().rpc('create_loan', {
    p_name: input.name.trim(),
    p_lender: input.lender.trim(),
    p_loan_account: input.loanAccount.trim(),
    p_loan_type: input.loanType,
    p_original: input.originalAmount,
    p_rate: input.rate,
    p_start: input.startDate,
    p_tenure: input.tenure,
    p_emi: input.emi,
    p_first_due: input.firstDue,
  }))
}

export async function listInstallments(loanId: string): Promise<InstallmentRow[]> {
  const { data, error } = await db().from('loan_installments_v').select('*').eq('loan_id', loanId).order('installment_number')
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
    emis.sort((left, right) => left.due_date.localeCompare(right.due_date)).map((row) => ({ id: row.id, loanId: row.loan_id, loanName: row.loan_name, dueDate: row.due_date, emiAmount: String(row.emi_amount), amountPaid: String(row.amount_paid), paymentDate: row.payment_date })),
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

export async function updateLoan(input: { id: string; name: string; lender: string; emi: string }): Promise<void> {
  const { error } = await db().from('loans').update({
    name: input.name.trim(),
    lender: input.lender.trim() || input.name.trim(),
    emi_amount: input.emi,
  }).eq('id', input.id)
  if (error) throw mapSupabaseError(error)
}

/** Stops a loan's EMIs after a day, or carries them on up to it. */
export async function setLoanEnd(id: string, endDate: string): Promise<void> {
  await call(db().rpc('set_loan_end', { p_loan_id: id, p_end: endDate, p_today: todayIso() }))
}

export async function deleteLoan(id: string): Promise<void> {
  const { error } = await db().from('loans').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}
