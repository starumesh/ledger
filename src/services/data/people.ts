import { call, db } from './client'
import { mapSupabaseError } from '../errors'

/** What whoever runs this ledger sees on the People screen. */
export type PeopleScreen = {
  waiting: { id: string; username: string; since: string }[]
  help: { id: string; username: string; concern: string; email: string | null; status: string; since: string; admin: boolean }[]
  accounts: { id: string; username: string; since: string; approved: boolean; admin: boolean }[]
  /** Every account that was ever approved. `accounts` holds at most 100 of them. */
  total: number
}

export type PeopleWaiting = { accounts: number; help: number }

/** What needs an answer on the People screen, or null for everyone who does not run this ledger. */
export async function peopleWaiting(): Promise<PeopleWaiting | null> {
  const { data, error } = await db().rpc('people_waiting')
  if (error && ['PGRST202', '42883'].includes(error.code)) return null
  if (error) throw mapSupabaseError(error)
  return data
}

export async function peopleScreen(search: string): Promise<PeopleScreen> {
  return call<PeopleScreen>(db().rpc('people_screen', { p_search: search }))
}

export async function setAccountApproved(id: string, approved: boolean): Promise<void> {
  await call(db().rpc('set_account_approved', { p_user: id, p_approved: approved }))
}

/** Deletes an account that was never approved. */
export async function declineAccount(id: string): Promise<void> {
  await call(db().rpc('decline_account', { p_user: id }))
}

export async function closeHelpRequest(id: string): Promise<void> {
  await call(db().rpc('close_help_request', { p_request: id }))
}
