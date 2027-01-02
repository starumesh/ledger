import type { ImportResult } from '../../domain/backup'
import { AppError, mapSupabaseError } from '../errors'
import { call, db } from './client'

/** Whether a whole ledger can be downloaded and imported yet. Until then neither is offered. */
export async function canBackUp(): Promise<boolean> {
  const { error } = await db().rpc('backup_sections')
  if (error) console.warn('Backups are not available:', error)
  return !error
}

/** Everything in the ledger, ready to be saved as a file. */
export const readBackup = (): Promise<string> => call<string>(db().rpc('ledger_backup'))

/** Adds what the file has and the ledger does not. With `save` false it only says what that would be. */
export async function importBackup(file: string, save: boolean): Promise<ImportResult> {
  const { data, error } = await db().rpc('import_backup', { p_file: file, p_save: save })
  if (error && /^(22|23)/.test(error.code ?? '')) {
    console.error('Importing a backup failed:', error)
    throw new AppError('Part of this file is missing or has been changed, so nothing was added. Try another copy of it, or another backup.', error.code)
  }
  if (error) throw mapSupabaseError(error)
  return { sameLedger: data.same_ledger, inUse: data.in_use, added: data.added, kept: data.kept }
}
