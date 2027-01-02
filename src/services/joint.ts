import type { JointEntry, JointStatus } from '../domain/joint'
import { mapSupabaseError } from './errors'
import { call, db } from './repository'

/** Null while joint accounts cannot be stored yet. Nothing about them shows then. */
export async function getJointStatus(): Promise<JointStatus | null> {
  const { data, error } = await db().rpc('joint_status')
  if (error && ['PGRST202', '42883'].includes((error as { code?: string }).code ?? '')) return null
  if (error) throw mapSupabaseError(error)
  return data as JointStatus
}

export async function inviteJoint(account: string, username: string): Promise<void> {
  await call(db().rpc('invite_joint', { p_account: account, p_username: username }))
}

export async function cancelJointInvite(id: string): Promise<void> {
  await call(db().rpc('cancel_joint_invite', { p_invite: id }))
}

export async function answerJointInvite(id: string, accept: boolean): Promise<void> {
  await call(db().rpc('answer_joint_invite', { p_invite: id, p_accept: accept }))
}

export async function stopJoint(account: string): Promise<void> {
  await call(db().rpc('stop_joint', { p_account: account }))
}

export async function jointNotesSeen(ids: string[]): Promise<void> {
  await call(db().rpc('joint_notes_seen', { p_ids: ids }))
}

/** Everything on a joint account in a month, by both people, newest first. */
export async function listJointEntries(account: string, month: string): Promise<JointEntry[]> {
  return call<JointEntry[]>(db().rpc('joint_entries', { p_account: account, p_month: month }))
}

/** What the other person already added to a joint account for the same amount around the same day, or null. */
export async function sameJointEntry(account: string, amount: string, on: string, income: boolean): Promise<{ by: string; amount: string; on: string } | null> {
  return call(db().rpc('joint_same_entry', { p_account: account, p_amount: amount, p_on: on, p_income: income }))
}
