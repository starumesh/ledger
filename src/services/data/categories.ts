import type { CategoryEntry, CategoryLimit, LimitStatus } from '../../domain/categories'
import { INVESTED_NAMES } from '../../domain/investments'
import { parsePaise } from '../../domain/money'
import { mapSupabaseError } from '../errors'
import { call, db } from './client'

const paise = (value: unknown) => parsePaise(String(value ?? 0))

/** Null while the database cannot answer yet. */
async function ask(name: string, args: Record<string, unknown>): Promise<any> {
  const { data, error } = await db().rpc(name, args)
  if (error && ['PGRST202', '42883'].includes(error.code)) {
    console.warn('Spending by category is not available:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return data
}

export type CategorySpending = {
  entries: CategoryEntry[]
  /** What statements show beyond the entries, which belongs to no category. */
  unlisted: { day: string; amount: bigint }[]
}

export async function categorySpending(start: string, end: string): Promise<CategorySpending | null> {
  const data = await ask('category_spending', { p_start: start, p_end: end, p_paid_in: INVESTED_NAMES })
  return data && {
    entries: data.entries.map((row: any): CategoryEntry => ({ id: row.id, day: row.day, amount: paise(row.amount), name: row.name, notes: row.notes ?? '', categoryId: row.category_id, person: row.person, accountId: row.account_id, cardId: row.card_id, tagId: row.tag_id ?? null })),
    unlisted: data.unlisted.map((row: any) => ({ day: row.day, amount: paise(row.amount) })),
  }
}

/** The categories with a limit in a month, given as its first day, and what was spent in each. `without` leaves out an entry that is being edited. */
export async function limitStatus(month: string, without: string | null = null): Promise<LimitStatus[]> {
  const data = await ask('category_limit_status', { p_month: month, p_paid_in: INVESTED_NAMES, p_without: without })
  return (data ?? []).map((row: any): LimitStatus => ({ id: row.id, name: row.name, names: row.names, limit: paise(row.limit), spent: paise(row.spent) }))
}

export async function listLimits(): Promise<CategoryLimit[]> {
  const { data, error } = await db().from('category_limits').select('category_id, from_month, amount').order('from_month')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({ categoryId: row.category_id, fromMonth: row.from_month, amount: row.amount === null ? null : paise(row.amount) }))
}

/** Sets the limit from a month on. Earlier months keep theirs. A null amount takes it away. */
export async function saveLimit(categoryId: string, fromMonth: string, amount: string | null): Promise<void> {
  const { error } = await db().from('category_limits').upsert({ category_id: categoryId, from_month: fromMonth, amount }, { onConflict: 'category_id,from_month' })
  if (error) throw mapSupabaseError(error)
}

/** The category last used with each person or vendor, by their name in lower case. */
export async function personCategories(): Promise<Record<string, string>> {
  return (await ask('person_categories', { p_paid_in: INVESTED_NAMES })) ?? {}
}

export async function setEntryCategory(ids: string[], categoryId: string): Promise<void> {
  await call(db().rpc('set_entry_category', { p_ids: ids, p_category: categoryId }))
}

export async function renameCategory(id: string, name: string): Promise<void> {
  await call(db().rpc('rename_category', { p_id: id, p_name: name }))
}

export async function mergeCategory(from: string, into: string): Promise<void> {
  await call(db().rpc('merge_category', { p_from: from, p_into: into }))
}

/** Turns a merged category back into one of its own, for someone who adds its name again. Its earlier entries stay where they went. */
export async function restoreCategory(id: string): Promise<void> {
  const { error } = await db().from('categories').update({ merged_into: null, enabled: true }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}
