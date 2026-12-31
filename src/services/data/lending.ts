import { mapSupabaseError } from '../errors'
import { everyRow, db, newestFirst, call } from './client'

export type ReceivableRow = {
  id: string
  personName: string
  accountId: string
  amountLent: string
  amountRepaid: string
  outstanding: string
  dateLent: string
  expectedRepaymentDate: string | null
  notes: string | null
  status: string
  updatedAt: string
}

export type RepaymentRow = { id: string; receivableId: string; amount: string; paymentDate: string; notes: string | null }

export const toReceivable = (row: any): ReceivableRow => ({
  id: row.id,
  personName: row.person_name,
  accountId: row.account_id,
  amountLent: String(row.amount_lent),
  amountRepaid: String(row.amount_repaid),
  outstanding: String(row.outstanding),
  dateLent: row.date_lent,
  expectedRepaymentDate: row.expected_repayment_date,
  notes: row.notes,
  status: row.derived_status,
  updatedAt: row.updated_at,
})

export async function listReceivables(): Promise<ReceivableRow[]> {
  const { data, error } = await everyRow(() => db().from('receivables_v').select('*'))
  if (error) throw mapSupabaseError(error)
  return newestFirst(data ?? [], (row) => row.date_lent).map(toReceivable)
}

export async function listRepayments(receivableId: string): Promise<RepaymentRow[]> {
  const { data, error } = await db().from('receivable_repayments').select('id, receivable_id, amount, payment_date, notes').eq('receivable_id', receivableId).order('payment_date')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({
    id: row.id,
    receivableId: row.receivable_id,
    amount: String(row.amount),
    paymentDate: row.payment_date,
    notes: row.notes,
  }))
}

export type AccountPayment = { accountId: string; amount: string; paymentDate: string }

export async function accountPayments(table: 'loan_installment_payments' | 'receivable_repayments'): Promise<AccountPayment[]> {
  const { data, error } = await everyRow(() => db().from(table).select('id, account_id, amount, payment_date'))
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({ accountId: row.account_id, amount: String(row.amount), paymentDate: row.payment_date }))
}

export function listReceivableRepayments(): Promise<AccountPayment[]> {
  return accountPayments('receivable_repayments')
}

export async function saveReceivable(input: { id?: string; personName: string; accountId: string; amount: string; dateLent: string; expectedDate: string; notes: string; keepPrivate?: boolean }): Promise<void> {
  const payload = {
    ...(input.keepPrivate === undefined ? {} : { family_private: input.keepPrivate }),
    person_name: input.personName.trim(),
    account_id: input.accountId,
    amount_lent: input.amount,
    date_lent: input.dateLent,
    expected_repayment_date: input.expectedDate || null,
    notes: input.notes.trim() || null,
  }
  const query = input.id
    ? db().from('receivables').update(payload).eq('id', input.id)
    : db().from('receivables').insert(payload)
  const { error } = await query
  if (error) throw mapSupabaseError(error)
}

export async function repayReceivable(id: string, amount: string, date: string, accountId: string, notes: string): Promise<void> {
  await call(db().rpc('record_receivable_repayment', {
    p_receivable_id: id,
    p_amount: amount,
    p_date: date,
    p_account_id: accountId,
    p_notes: notes,
  }))
}

export async function deleteReceivable(id: string): Promise<void> {
  const { error } = await db().from('receivables').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}
