import type { Cadence, RecurringMarks, RecurringRule } from '../../domain/recurring'
import { mapSupabaseError } from '../errors'
import { currentMonthStart, localDay, todayIso } from '../../lib/format'
import { call, db, everyRow } from './client'
import { listCategories, saveCategory } from './setup'

/** True for a failure that only means recurring entries cannot be stored yet. */
export function lacksRecurring(error: { code?: string }): boolean {
  return ['42703', '42883', 'PGRST202', 'PGRST204'].includes(error.code ?? '')
}

/** Adds the entries that are due to appear, through the end of next month. Safe to call at any time. */
export async function addRecurringEntries(): Promise<void> {
  await call(db().rpc('add_recurring_entries', { p_today: todayIso() }))
}

let hasFrequencies = false

/** Whether entries can also repeat every 3, 6 or 12 months. Until then only the earlier choices are shown. */
export async function canChooseFrequency(): Promise<boolean> {
  if (hasFrequencies) return true
  const { error } = await db().rpc('recurring_cadences')
  if (error) console.warn('How often entries repeat cannot be chosen:', error)
  hasFrequencies = !error
  return hasFrequencies
}

/** Null while recurring entries cannot be stored yet. */
export async function listRecurring(): Promise<RecurringRule[] | null> {
  // Every column, because those of card EMIs are missing until their migration has been applied.
  const { data, error } = await db().from('recurring_rules').select('*').order('name')
  if (error && lacksRecurring(error)) {
    console.warn('Recurring entries cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row): RecurringRule => ({
    id: row.id,
    kind: row.kind,
    cadence: row.cadence,
    startDate: row.start_date,
    endDate: row.end_date,
    dayOfMonth: row.day_of_month,
    name: row.name,
    amount: String(row.amount),
    notes: row.notes,
    accountId: row.account_id,
    cardId: row.card_id,
    investmentId: row.investment_id,
    enabled: row.enabled,
    startsPrivate: row.private_on ? row.family_private : undefined,
    emi: row.emi_left ? { left: String(row.emi_left), months: row.emi_months, since: localDay(row.created_at) } : null,
  }))
}

/** Null while recurring entries cannot be stored yet. */
export async function listRecurringMarks(): Promise<RecurringMarks | null> {
  const [expenses, income] = await Promise.all((['expenses', 'income_entries'] as const).map((table) => everyRow<{ id: string; to_confirm: boolean }>(() => db().from(table).select('id, to_confirm').not('recurring_rule_id', 'is', null))))
  const error = expenses.error ?? income.error
  if (error && lacksRecurring(error)) {
    console.warn('Recurring entries cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  const marks = (rows: { id: string; to_confirm: boolean }[] | null) => new Map((rows ?? []).map((row) => [row.id, row.to_confirm]))
  return { expenses: marks(expenses.data), income: marks(income.data) }
}

/** Makes a saved entry repeat from its own date, up to the end date if there is one. */
export async function repeatEntry(table: 'expense' | 'income', id: string, cadence: Cadence, endDate: string): Promise<void> {
  if (cadence !== 'monthly') return void await call(db().rpc('repeat_entry_every', { p_kind: table, p_id: id, p_cadence: cadence, p_end: endDate || null, p_today: todayIso() }))
  await call(db().rpc('repeat_entry', { p_kind: table, p_id: id, p_end: endDate || null, p_today: todayIso() }))
}

/** Adds a payment that repeats. Its entries start from its first payment, or from this month when that is further back. */
export async function addRepeating(input: { type: string; notes: string; investmentId?: string; amount: string; cadence: Cadence; firstPayment: string; dayOfMonth?: number; endDate: string; accountId: string | null; cardId: string | null }): Promise<void> {
  const wanted = input.type.toLowerCase()
  // Everyone starts with a category called Subscriptions, while the entry type is Subscription.
  const findCategory = async () => (await listCategories()).find((item) => item.kind === 'expense' && [wanted, `${wanted}s`].includes(item.name.trim().toLowerCase()))
  let category = await findCategory()
  if (!category) {
    await saveCategory({ name: input.type, kind: 'expense', enabled: true })
    category = await findCategory()
  }
  const from = input.firstPayment > currentMonthStart() ? input.firstPayment : currentMonthStart()
  const { error } = await db().from('recurring_rules').insert({
    kind: 'expense',
    cadence: input.cadence,
    start_date: input.firstPayment,
    end_date: input.endDate || null,
    day_of_month: input.dayOfMonth ?? Number(input.firstPayment.slice(8, 10)),
    added_through: new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10),
    name: input.type,
    amount: input.amount,
    category_id: category?.id ?? null,
    account_id: input.cardId ? null : input.accountId,
    card_id: input.cardId,
    payment_method: input.cardId ? 'credit_card' : 'bank',
    notes: input.notes.trim() || null,
    investment_id: input.investmentId ?? null,
  })
  if (error) throw mapSupabaseError(error)
  await addRecurringEntries()
}

/** Changes a recurring entry, and what it has added from today on that is not confirmed yet. `next` is set when it moves to other dates. */
export async function changeRecurring(rule: Pick<RecurringRule, 'id' | 'cadence' | 'amount' | 'dayOfMonth' | 'notes' | 'accountId' | 'cardId' | 'investmentId' | 'endDate' | 'enabled' | 'emi'> & { next?: string | null }): Promise<void> {
  // Saved first, so that the entries added again below belong to the right investment.
  const { error } = await db().from('recurring_rules').update({ investment_id: rule.investmentId, ...(rule.emi ? { emi_left: rule.emi.left, emi_months: rule.emi.months } : {}) }).eq('id', rule.id)
  if (error) throw mapSupabaseError(error)
  await call(db().rpc(rule.next ? 'change_recurring_every' : 'change_recurring', {
    ...(rule.next ? { p_cadence: rule.cadence, p_next: rule.next } : {}),
    p_rule_id: rule.id, p_amount: rule.amount, p_day: rule.dayOfMonth, p_notes: rule.notes ?? '', p_account_id: rule.accountId, p_card_id: rule.cardId,
    p_end: rule.endDate, p_enabled: rule.enabled, p_today: todayIso(),
  }))
}

/** Whether new entries of it start private in Family. Those there are keep their own lock. */
export async function startPrivate(id: string, on: boolean): Promise<void> {
  const { error } = await db().from('recurring_rules').update({ family_private: on }).eq('id', id).select('id').single()
  if (error) throw mapSupabaseError(error)
}

export async function removeRecurring(id: string): Promise<void> {
  await call(db().rpc('remove_recurring', { p_rule_id: id, p_today: todayIso() }))
}

/** Deletes an entry and gives back a way to restore it exactly as it was. */
export async function skipEntry(table: 'expense' | 'income', id: string): Promise<() => Promise<void>> {
  const name = table === 'expense' ? 'expenses' : 'income_entries'
  const { data, error } = await db().from(name).select('*').eq('id', id).single()
  if (error) throw mapSupabaseError(error)
  const removed = await db().from(name).delete().eq('id', id)
  if (removed.error) throw mapSupabaseError(removed.error)
  return async () => {
    const restored = await db().from(name).insert(data)
    if (restored.error) throw mapSupabaseError(restored.error)
  }
}
