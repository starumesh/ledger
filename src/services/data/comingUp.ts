import type { Outlook, OutlookRule, Planned } from '../../domain/comingUp'
import { mapSupabaseError } from '../errors'
import { todayIso } from '../../lib/format'
import { call, db, text } from './client'
import { deleteExpense } from './entries'
import { getProfile } from './account'

const toRow = (plan: Planned) => ({ id: plan.id, note: plan.note.trim(), month: plan.month, day: plan.day, category: plan.category.trim() || null, amount: plan.amount || null, put_off: plan.putOff, ...(plan.isPrivate === undefined ? {} : { family_private: plan.isPrivate }) })

/** Null while the list cannot be stored yet. Every column, because the private mark is missing until its migration has been applied. */
export async function listPlanned(): Promise<Planned[] | null> {
  const { data, error } = await db().from('planned_expenses').select('*').order('month').order('id')
  if (error && ['PGRST205', '42P01'].includes((error as { code?: string }).code ?? '')) {
    console.warn('Coming up cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row): Planned => ({ id: row.id, note: row.note, month: row.month, day: row.day, category: text(row.category), amount: text(row.amount), putOff: row.put_off, isPrivate: row.family_private }))
}

/** Adds it, or changes the one with the same id. Trying again after a failure does not add it twice. */
export async function savePlanned(plan: Planned): Promise<void> {
  const { error } = await db().from('planned_expenses').upsert(toRow(plan))
  if (error) throw mapSupabaseError(error)
}

export async function putOffPlanned(id: string, putOff: boolean): Promise<void> {
  const { error } = await db().from('planned_expenses').update({ put_off: putOff }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function deletePlanned(id: string): Promise<void> {
  const { error } = await db().from('planned_expenses').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

/** Takes back adding something to the ledger. The entry goes first, so the money is never counted twice. */
export async function returnPlanned(plan: Planned, expenseId: string): Promise<void> {
  await deleteExpense(expenseId)
  // The database gives the other person's back to them.
  if (!plan.theirs) await savePlanned(plan)
}

/** What the months ahead bring before anything in the list is counted. */
export async function comingUpOutlook(): Promise<Outlook> {
  const data = await call<Omit<Outlook, 'rules'> & { rules: Record<string, any>[] }>(db().rpc('coming_up_outlook', { p_today: todayIso() }))
  return {
    ...data,
    rules: data.rules.map((row): OutlookRule => ({
      kind: row.kind, cadence: row.cadence, startDate: row.start_date, endDate: row.end_date, dayOfMonth: row.day_of_month, amount: String(row.amount),
      addedThrough: row.added_through, billingDay: row.billing_day, dueDay: row.due_day,
    })),
  }
}

/** Sets what the person spends in a usual month on things that are not entered ahead. */
export async function saveEverydaySpending(amount: string): Promise<void> {
  const profile = await getProfile()
  const { error } = await db().from('dashboard_preferences').update({ everyday_spending: amount }).eq('user_id', profile.id)
  if (error) throw mapSupabaseError(error)
}
