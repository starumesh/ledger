import type { Transfer } from '../../domain/monthCards'
import { mapSupabaseError } from '../errors'
import { db, everyRow } from './client'

export const toTransfer = (row: any): Transfer => ({ id: row.id, from: row.from_account_id, to: row.to_account_id, amount: String(row.amount), movedOn: row.moved_on, notes: row.notes ?? '', updatedAt: row.updated_at })

/** Null while they cannot be stored yet. */
export async function listTransfers(): Promise<Transfer[] | null> {
  const { data, error } = await everyRow(() => db().from('account_transfers').select('*'))
  if (error && ['PGRST205', '42P01'].includes((error as { code?: string }).code ?? '')) {
    console.warn('Transfers cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map(toTransfer)
}

/** Adds it, or changes the one with the same id. Trying again after a failure does not add it twice. */
export async function saveTransfer(transfer: Omit<Transfer, 'updatedAt'> & { keepPrivate?: boolean }): Promise<void> {
  const { error } = await db().from('account_transfers').upsert({ id: transfer.id, from_account_id: transfer.from, to_account_id: transfer.to, amount: transfer.amount, moved_on: transfer.movedOn, notes: transfer.notes.trim() || null, ...(transfer.keepPrivate === undefined ? {} : { family_private: transfer.keepPrivate }) })
  if (error) throw mapSupabaseError(error)
}

export async function deleteTransfer(id: string): Promise<void> {
  const { error } = await db().from('account_transfers').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}
