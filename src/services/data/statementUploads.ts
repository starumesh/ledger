import type { StatementUpload } from '../../domain/statements'
import { mapSupabaseError } from '../errors'
import { everyRow, db, call } from './client'

export const toStatementUpload = (row: any): StatementUpload => {
  const shared = { id: row.id, month: row.month, updatedAt: row.updated_at }
  return row.card_id
    ? { ...shared, kind: 'card', cardId: row.card_id, statementDate: row.statement_date, dueDate: row.due_date, amountDue: String(row.amount_due), outstanding: row.outstanding === null ? null : String(row.outstanding) }
    : { ...shared, kind: 'account', accountId: row.account_id, spent: String(row.spent), received: String(row.received) }
}

/** Null while statements cannot be stored yet. */
export async function listStatementUploads(): Promise<StatementUpload[] | null> {
  const { data, error } = await everyRow(() => db().from('statement_uploads').select('id, card_id, account_id, month, statement_date, due_date, amount_due, outstanding, spent, received, updated_at'))
  if (error && ['PGRST205', '42P01'].includes((error as { code?: string }).code ?? '')) {
    console.warn('Statements cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map(toStatementUpload)
}

export type StatementFigures =
  | { kind: 'card'; cardId: string; statementDate: string; dueDate: string; amountDue: string; outstanding: string | null }
  | { kind: 'account'; accountId: string; month: string; spent: string; received: string }

/** Saves the figures from one statement. The same card or account and month is replaced. */
export async function saveStatementUpload(input: StatementFigures): Promise<void> {
  const { error } = input.kind === 'card'
    ? await db().from('statement_uploads').upsert({ card_id: input.cardId, month: `${input.dueDate.slice(0, 7)}-01`, statement_date: input.statementDate, due_date: input.dueDate, amount_due: input.amountDue, outstanding: input.outstanding }, { onConflict: 'user_id,card_id,month' })
    : await db().from('statement_uploads').upsert({ account_id: input.accountId, month: input.month, spent: input.spent, received: input.received }, { onConflict: 'user_id,account_id,month' })
  if (error) throw mapSupabaseError(error)
}

export async function deleteStatementUpload(id: string): Promise<void> {
  const { error } = await db().from('statement_uploads').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function applyLoanStatement(input: { loanId: string; emi: string; dueDate: string; monthsLeft: number; outstanding: string | null; statementDate: string }): Promise<void> {
  await call(db().rpc('apply_loan_statement', { p_loan_id: input.loanId, p_emi: input.emi, p_due: input.dueDate, p_months_left: input.monthsLeft, p_outstanding: input.outstanding, p_on: input.statementDate }))
}
