import type { JointCard } from '../../domain/joint'
import { parsePaise } from '../../domain/money'
import { AppError, mapSupabaseError } from '../errors'
import { call, db, everyRow } from './client'
import { lacksSafePayments } from './entries'

export type CardRow = {
  id: string
  name: string
  bank: string
  lastFour?: string | null
  creditLimit: string
  billingDay: number
  dueDay: number
  enabled: boolean
  purchases: string
  payments: string
  outstanding: string
  availableLimit: string
  statementDues: string
  /** Set while two people share it. */
  joint?: JointCard | null
  /** True for what is left of a shared card that someone stopped using. */
  wasJoint?: boolean
  /** True when it has amounts of someone it was shared with before. */
  hasPast?: boolean
}

export async function listCards(): Promise<CardRow[]> {
  return call<CardRow[]>(db().rpc('card_overview'))
}

function clampCardDay(day: number | null): number {
  if (!day || day < 1) return 1
  return Math.min(day, 31)
}

export async function saveCard(input: { id?: string; name: string; bank: string; creditLimit: string; billingDay: number | null; dueDay: number | null; enabled: boolean; /** Left as it is when undefined. */ lastFour?: string | null }): Promise<string> {
  const payload = {
    name: input.name.trim(),
    bank: input.bank.trim() || input.name.trim(),
    credit_limit: input.creditLimit || '0.00',
    billing_day: clampCardDay(input.billingDay),
    due_day: clampCardDay(input.dueDay),
    enabled: input.enabled,
    ...(input.lastFour === undefined ? {} : { last_four: input.lastFour }),
  }
  if (input.id) {
    const { error } = await db().from('credit_cards').update(payload).eq('id', input.id)
    if (error) throw mapSupabaseError(error)
    return input.id
  }
  const { data, error } = await db().from('credit_cards').insert(payload).select('id').single()
  if (error) throw mapSupabaseError(error)
  return data.id as string
}

export async function saveStatement(input: { cardId: string; statementDate: string; dueDate: string; totalDue: string; minimumDue: string; reference?: string }): Promise<string> {
  const { data, error } = await db().from('card_statements').insert({
    card_id: input.cardId,
    statement_date: input.statementDate,
    due_date: input.dueDate,
    total_due: input.totalDue,
    minimum_due: input.minimumDue,
  }).select('id').single()
  if (error) throw mapSupabaseError(error)
  return data.id as string
}

export async function payStatement(id: string, amount: string, date: string, accountId: string): Promise<void> {
  await call(db().rpc('record_card_payment', { p_statement_id: id, p_amount: amount, p_date: date, p_account_id: accountId }))
}

/** Records a card bill payment. `id` is picked once for each payment, so that saving it again after a failure does not pay twice. */
export async function payCardBill(id: string, cardId: string, amount: string, date: string, accountId: string): Promise<void> {
  const { error } = await db().rpc('pay_card_bill', { p_id: id, p_card_id: cardId, p_amount: amount, p_date: date, p_account_id: accountId })
  if (!error) return
  if (!lacksSafePayments(error)) throw mapSupabaseError(error)
  await payStatement(await saveStatement({ cardId, statementDate: date, dueDate: date, totalDue: amount, minimumDue: '0' }), amount, date, accountId)
}

export async function updateCardPayment(id: string, amount: string, date: string, accountId: string): Promise<void> {
  const payment = await db().from('card_statement_payments').select('statement_id').eq('id', id).single()
  if (payment.error) throw mapSupabaseError(payment.error)
  const statement = await db().from('card_statements').select('total_due').eq('id', payment.data.statement_id).single()
  if (statement.error) throw mapSupabaseError(statement.error)
  const others = await db().from('card_statement_payments').select('amount').eq('statement_id', payment.data.statement_id).neq('id', id)
  if (others.error) throw mapSupabaseError(others.error)
  const otherPaid = (others.data ?? []).reduce((sum, row) => sum + parsePaise(String(row.amount)), 0n)
  if (parsePaise(amount) > parsePaise(String(statement.data.total_due)) - otherPaid) {
    throw new AppError('This is more than what is left of the card bill.')
  }
  const { error } = await db().from('card_statement_payments').update({ amount, payment_date: date, account_id: accountId }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}

/** A card purchase has no payment of its own, so confirming it is only a mark. */
export async function markCardPurchaseConfirmed(id: string, confirmed: boolean): Promise<void> {
  const { error } = await db().from('expenses').update({ to_confirm: !confirmed }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function listStatementRows(): Promise<{ id: string; cardId: string; statementDate: string; dueDate: string; totalDue: string; reference: string | null }[]> {
  const { data, error } = await everyRow(() => db().from('card_statements').select('id, card_id, statement_date, due_date, total_due'))
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({
    id: row.id,
    cardId: row.card_id,
    statementDate: row.statement_date,
    dueDate: row.due_date,
    totalDue: String(row.total_due),
    reference: null,
  }))
}

export async function deleteCardPayment(id: string): Promise<void> {
  const { error } = await db().from('card_statement_payments').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function listStatementPayments(): Promise<{ id: string; statementId: string; accountId: string; amount: string; paymentDate: string; updatedAt: string }[]> {
  const { data, error } = await everyRow(() => db().from('card_statement_payments').select('id, statement_id, account_id, amount, payment_date, updated_at'))
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({
    id: row.id,
    statementId: row.statement_id,
    accountId: row.account_id,
    amount: String(row.amount),
    paymentDate: row.payment_date,
    updatedAt: row.updated_at,
  }))
}

export async function deleteCard(id: string): Promise<void> {
  const { error } = await db().from('credit_cards').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}
