import type { SupabaseClient } from '@supabase/supabase-js'
import { AppError, mapSupabaseError } from '../errors'
import { getSupabase } from '../supabaseClient'

export function db(): SupabaseClient {
  const client = getSupabase()
  if (!client) throw new AppError('Ledger is not available right now. Please try again later.', 'config')
  return client
}

export async function call<T>(query: unknown): Promise<T> {
  const result = await (query as Promise<{ data: T | null; error: { message?: string; code?: string } | null }>)
  if (result.error) throw mapSupabaseError(result.error)
  return result.data as T
}

export type Rows<T> = { data: T[] | null; error: { message?: string; code?: string } | null }

/** Requests give back at most 1,000 rows at a time. */
export const PAGE = 1000

/**
 * Reads every row of a list that keeps growing, in the shape a single request gives back. `list` starts the same request
 * each time. It goes by id, so an entry added or deleted meanwhile cannot make another one be missed or counted twice.
 */
export async function everyRow<T extends { id: string } = any>(list: () => unknown): Promise<Rows<T>> {
  type Query = { order: (column: string) => Query; gt: (column: string, value: string) => Query; limit: (count: number) => PromiseLike<Rows<T>> }
  const rows: T[] = []
  for (;;) {
    const query = (list() as Query).order('id')
    const { data, error } = await (rows.length ? query.gt('id', rows[rows.length - 1].id) : query).limit(PAGE)
    if (error) return { data: null, error }
    rows.push(...(data ?? []))
    if ((data ?? []).length < PAGE) return { data: rows, error: null }
  }
}

/** Newest first, with rows that have no date before the rest. */
export const newestFirst = <T>(rows: T[], date: (row: T) => string | null) => rows.sort((left, right) => (date(right) ?? '9999').localeCompare(date(left) ?? '9999'))

export const text = (value: unknown) => value === null || value === undefined ? '' : String(value)
