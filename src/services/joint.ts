import type { JointEntry, JointInvite, JointNote, JointStatus, Pays } from '../domain/joint'
import { mapSupabaseError } from './errors'
import { call, db } from './repository'

/** Null while joint accounts cannot be stored yet. Nothing about them shows then. */
export async function getJointStatus(): Promise<JointStatus | null> {
  const { data, error } = await db().rpc('joint_status')
  if (error && ['PGRST202', '42883'].includes((error as { code?: string }).code ?? '')) return null
  if (error) throw mapSupabaseError(error)
  return readStatus(data as RawStatus)
}

type CardInvite = Omit<JointInvite, 'account' | 'card'> & { /** The name of the card. */ card: string; pays: Pays; account: string | null }
type RawStatus = Omit<JointStatus, 'cardsSent'> & { cardsSent?: { id: string; card: string; username: string }[]; cardsReceived?: CardInvite[]; cardNotes?: (Omit<JointNote, 'account'> & { card: string })[] }

/** Accounts and cards come apart. The bell shows them together. */
function readStatus({ sent, received, notes, cardsSent, cardsReceived = [], cardNotes = [] }: RawStatus): JointStatus {
  return {
    sent,
    received: [...received, ...cardsReceived.map(({ card, pays, account, ...invite }): JointInvite => ({ ...invite, account: card, card: { pays, account } }))],
    notes: [...notes, ...cardNotes.map(({ card, ...note }): JointNote => ({ ...note, account: card }))].sort((left, right) => right.at.localeCompare(left.at)),
    cardsSent: cardsSent ?? null,
  }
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

/** Who pays the bill of a shared card, as the one who made the card chooses it. Anything else is the id of a joint account. */
export type Payer = 'owner' | 'partner' | (string & {})
const payerOf = (payer: Payer) => payer === 'owner' || payer === 'partner' ? { p_payer: payer, p_account: null } : { p_payer: 'account', p_account: payer }

export async function inviteCard(card: string, username: string, payer: Payer): Promise<void> {
  await call(db().rpc('invite_card', { p_card: card, p_username: username, ...payerOf(payer) }))
}

export async function setCardPayer(card: string, payer: Payer): Promise<void> {
  await call(db().rpc('set_card_payer', { p_card: card, ...payerOf(payer) }))
}

export async function stopCard(card: string): Promise<void> {
  await call(db().rpc('stop_card', { p_card: card }))
}

/** Everything on a shared card in a month, by both people, newest first. */
export async function listCardEntries(card: string, month: string): Promise<JointEntry[]> {
  return call<JointEntry[]>(db().rpc('card_entries', { p_card: card, p_month: month }))
}

/** What the other person already added to a shared card for the same amount around the same day, or null. */
export async function sameCardEntry(card: string, amount: string, on: string, payment: boolean): Promise<{ by: string; amount: string; on: string } | null> {
  return call(db().rpc('card_same_entry', { p_card: card, p_amount: amount, p_on: on, p_payment: payment }))
}
