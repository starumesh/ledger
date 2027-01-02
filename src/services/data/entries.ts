import { formatPaise, parsePaise } from '../../domain/money'
import { lacksPurchaseDate, mapSupabaseError } from '../errors'
import { everyRow, db, newestFirst, call } from './client'

export type ExpenseRow = {
  id: string
  name: string
  categoryId: string | null
  categoryName: string
  accountId: string | null
  cardId: string | null
  personName: string | null
  amount: string
  amountPaid: string
  paymentMethod: string
  /** Undefined until the card purchase date migration has been applied. */
  purchaseDate?: string | null
  billingDate: string
  dueDate: string | null
  paymentDate: string | null
  notes: string | null
  status: string
  createdAt: string
  updatedAt: string
  ledgerKind: string | null
  recurringRuleId: string | null
}

export type IncomeRow = {
  id: string
  source: string
  description: string | null
  categoryId: string | null
  categoryName: string
  accountId: string | null
  expectedAmount: string
  actualAmount: string | null
  expectedDate: string
  actualDate: string | null
  notes: string | null
  status: string
  updatedAt: string
  ledgerKind: string | null
}

export const toExpense = (row: any): ExpenseRow => ({
  id: row.id,
  name: row.name,
  categoryId: row.category_id,
  categoryName: row.category_name,
  accountId: row.account_id,
  cardId: row.card_id,
  personName: row.person_name ?? null,
  amount: String(row.amount),
  amountPaid: String(row.amount_paid),
  paymentMethod: row.payment_method,
  purchaseDate: row.purchase_date,
  billingDate: row.billing_date,
  dueDate: row.due_date,
  paymentDate: row.payment_date,
  notes: row.notes,
  status: row.derived_status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  ledgerKind: row.ledger_kind ?? null,
  recurringRuleId: row.recurring_rule_id ?? null,
})

export async function listExpenses(): Promise<ExpenseRow[]> {
  const { data, error } = await everyRow(() => db().from('expenses_v').select('*'))
  if (error) throw mapSupabaseError(error)
  return newestFirst(data ?? [], (row) => row.due_date).map(toExpense)
}

let saveNote = ''

/** What the last save had to leave out, in words for the person. Reading it clears it. */
export function takeSaveNote(): string {
  const note = saveNote
  saveNote = ''
  return note
}

/** True for a failure that only means an entry and its payment cannot be saved in one step yet. */
export function lacksSafePayments(error: { code?: string } | null): boolean {
  return error !== null && ['PGRST202', '42883'].includes(error.code ?? '')
}

export async function saveExpense(input: {
  id?: string
  /** For a new entry, an id picked once, so that saving it again after a failure does not add it twice. */
  newId?: string
  name: string
  categoryId: string | null
  accountId: string | null
  cardId: string | null
  personName?: string | null
  amount: string
  paymentMethod: string
  purchaseDate?: string
  billingDate: string
  dueDate: string
  notes: string
  ledgerKind?: string | null
  /** Leave out to keep the saved link, or while the database has no investments yet. */
  investmentId?: string | null
  /** True when the holding's figures already include this money. */
  investmentIncluded?: boolean
  /** What it came from in Coming up, which is taken off that list in the same step. Only for a new entry. */
  planId?: string
  /** Set when that is in the list of the other person in Family. */
  planIsTheirs?: boolean
  /** Who it was for. Leave out to keep what is saved, or while the database has no tags yet. */
  tagId?: string | null
  /** Keeps it out of Family. Leave out to keep what is saved. */
  keepPrivate?: boolean
  /** Pays what is left of it, in the same step. */
  paid?: { on: string; accountId: string }
}): Promise<string> {
  const payload = {
    name: input.name.trim(),
    category_id: input.categoryId,
    account_id: input.paymentMethod === 'credit_card' ? null : input.accountId,
    card_id: input.paymentMethod === 'credit_card' ? input.cardId : null,
    person_name: input.personName?.trim() || null,
    amount: input.amount,
    payment_method: input.paymentMethod,
    billing_date: input.billingDate,
    due_date: input.dueDate || null,
    notes: input.notes.trim() || null,
    ...(input.investmentId === undefined ? {} : { investment_id: input.investmentId, investment_included: Boolean(input.investmentId && input.investmentIncluded) }),
    ...(input.keepPrivate === undefined ? {} : { family_private: input.keepPrivate }),
    ...(input.tagId === undefined ? {} : { tag_id: input.tagId }),
  }
  const step = {
    p_id: input.id ?? input.newId ?? crypto.randomUUID(), p_entry: { ...payload, ...(input.purchaseDate ? { purchase_date: input.purchaseDate } : {}) },
    p_paid_on: input.paid?.on ?? null, p_account_id: input.paid?.accountId ?? null,
  }
  if (input.planId) return call<string>(db().rpc(input.planIsTheirs ? 'add_family_plan' : 'add_planned_expense', { p_plan: input.planId, ...step }))
  const saved = await db().rpc('save_expense', { p_new: !input.id, ...step })
  if (!lacksSafePayments(saved.error)) {
    if (saved.error) throw mapSupabaseError(saved.error)
    return saved.data as string
  }
  // Until the database has that step, the entry and its payment are saved one after the other.
  const write = async (row: typeof payload & { purchase_date?: string }) => input.id
    ? db().from('expenses').update(row).eq('id', input.id).select('id').single()
    : db().from('expenses').insert(row).select('id').single()
  let { data, error } = await write(input.purchaseDate ? { ...payload, purchase_date: input.purchaseDate } : payload)
  // The entry is kept rather than lost, and the person is told what was left out.
  const dropped = Boolean(error && input.purchaseDate && lacksPurchaseDate(error))
  if (dropped) {
    console.warn('Purchase date not stored:', error)
    ;({ data, error } = await write(payload))
  }
  if (error || !data) throw mapSupabaseError(error ?? {})
  if (dropped) saveNote = 'The entry was saved, but its purchase date was not. It is listed in the month of its card bill.'
  if (input.paid) {
    const before = await listRecordedPayments('expense', data.id)
    const left = parsePaise(input.amount) - before.reduce((sum, payment) => sum + parsePaise(payment.amount), 0n)
    if (left > 0n) await payExpense(data.id, formatPaise(left), input.paid.on, input.paid.accountId)
  }
  return data.id as string
}

export async function deleteExpense(id: string): Promise<void> {
  const { error } = await db().from('expenses').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function payExpense(id: string, amount: string, date: string, accountId: string): Promise<void> {
  await call(db().rpc('record_expense_payment', { p_expense_id: id, p_amount: amount, p_date: date, p_account_id: accountId }))
}

export async function listExpensePayments(): Promise<{ expenseId: string; accountId: string; amount: string; paymentDate: string; recordedAt: string }[]> {
  const { data, error } = await everyRow(() => db().from('expense_payments').select('id, expense_id, account_id, amount, payment_date, created_at'))
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({
    expenseId: row.expense_id,
    accountId: row.account_id,
    amount: String(row.amount),
    paymentDate: row.payment_date,
    recordedAt: row.created_at,
  }))
}

export type RecordedPayment = { id: string; accountId: string; amount: string; paymentDate: string; notes: string }

/** The payments saved against one expense, or the repayments saved against one receivable. */
export async function listRecordedPayments(kind: 'expense' | 'receivable', id: string): Promise<RecordedPayment[]> {
  const { data, error } = kind === 'expense'
    ? await db().from('expense_payments').select('id, account_id, amount, payment_date').eq('expense_id', id)
    : await db().from('receivable_repayments').select('id, account_id, amount, payment_date, notes').eq('receivable_id', id)
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({ id: row.id, accountId: row.account_id, amount: String(row.amount), paymentDate: row.payment_date, notes: 'notes' in row ? String(row.notes ?? '') : '' }))
}

export async function deleteRecordedPayments(kind: 'expense' | 'receivable', ids: string[]): Promise<void> {
  if (!ids.length) return
  const { error } = await db().from(kind === 'expense' ? 'expense_payments' : 'receivable_repayments').delete().in('id', ids)
  if (error) throw mapSupabaseError(error)
}

export const toIncome = (row: any): IncomeRow => ({
  id: row.id,
  source: row.source,
  description: row.description,
  categoryId: row.category_id,
  categoryName: row.category_name,
  accountId: row.account_id,
  expectedAmount: String(row.expected_amount),
  actualAmount: row.actual_amount === null ? null : String(row.actual_amount),
  expectedDate: row.expected_date,
  actualDate: row.actual_date,
  notes: row.notes,
  status: row.derived_status,
  updatedAt: row.updated_at,
  ledgerKind: row.ledger_kind ?? null,
})

export async function listIncome(): Promise<IncomeRow[]> {
  const { data, error } = await everyRow(() => db().from('income_v').select('*'))
  if (error) throw mapSupabaseError(error)
  return newestFirst(data ?? [], (row) => row.expected_date).map(toIncome)
}

export async function saveIncome(input: {
  id?: string
  source: string
  description: string
  categoryId: string | null
  accountId: string | null
  expectedAmount: string
  expectedDate: string
  notes: string
  status: 'expected' | 'received' | 'delayed'
  actualAmount: string | null
  actualDate: string | null
  ledgerKind?: string | null
  /** Leave out to keep the saved link, or while the database has no investments yet. */
  investmentId?: string | null
  /** True when the holding's figures already include this money. */
  investmentIncluded?: boolean
  /** Keeps it out of Family. Leave out to keep what is saved. */
  keepPrivate?: boolean
}): Promise<string> {
  const payload = {
    ...(input.keepPrivate === undefined ? {} : { family_private: input.keepPrivate }),
    source: input.source.trim(),
    description: input.description.trim() || null,
    category_id: input.categoryId,
    account_id: input.accountId,
    expected_amount: input.expectedAmount,
    expected_date: input.expectedDate,
    notes: input.notes.trim() || null,
    status: input.status,
    actual_amount: input.status === 'received' ? input.actualAmount : null,
    actual_date: input.status === 'received' ? input.actualDate : null,
    ...(input.investmentId === undefined ? {} : { investment_id: input.investmentId, investment_included: Boolean(input.investmentId && input.investmentIncluded) }),
  }
  const { data, error } = input.id
    ? await db().from('income_entries').update(payload).eq('id', input.id).select('id').single()
    : await db().from('income_entries').insert(payload).select('id').single()
  if (error || !data) throw mapSupabaseError(error ?? {})
  return data.id as string
}

export async function deleteIncome(id: string): Promise<void> {
  const { error } = await db().from('income_entries').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

/** Marks expected income as received, or as expected again when `received` is null. */
export async function settleIncome(id: string, accountId: string | null, received: { amount: string; date: string } | null): Promise<void> {
  const { error } = await db().from('income_entries').update({ status: received ? 'received' : 'expected', actual_amount: received?.amount ?? null, actual_date: received?.date ?? null, account_id: accountId }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}
