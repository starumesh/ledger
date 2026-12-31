import type { FamilyGoal, FamilyStatus, Share, ShareKind } from '../domain/family'
import type { FamilyLedger, FamilyMonth } from '../domain/familyLedger'
import { mapSupabaseError } from './errors'
import { call, db, everyRow } from './repository'

const COLUMNS: Record<ShareKind, string> = { account: 'account_id', card: 'card_id', loan: 'loan_id', pot: 'pot_id', bill: 'rule_id' }

/** Null while sharing cannot be stored yet. */
export async function getFamilyStatus(): Promise<FamilyStatus | null> {
  const { data, error } = await db().rpc('family_status')
  if (error && ['PGRST202', '42883'].includes((error as { code?: string }).code ?? '')) {
    console.warn('Sharing cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return data as FamilyStatus
}

export async function inviteFamily(username: string, everything: boolean): Promise<void> {
  await call(db().rpc('invite_family', { p_username: username }))
  await agreeFamily(everything)
}

export async function cancelInvite(id: string): Promise<void> {
  await call(db().rpc('cancel_family_invite', { p_invite: id }))
}

export async function answerInvite(id: string, accept: boolean, everything = false): Promise<void> {
  await call(db().rpc('answer_family_invite', { p_invite: id, p_accept: accept }))
  if (accept) await agreeFamily(everything)
}

export async function stopFamily(): Promise<void> {
  await call(db().rpc('stop_family'))
}

/** Says that the person has read how Family shares. An invite says it before it is sent or accepted. */
export async function agreeFamily(everything: boolean): Promise<void> {
  const { error } = await db().rpc('agree_family_ledger', { p_everything: everything })
  // Until the database can share everything, only what is chosen is shared.
  if (error?.code === 'PGRST202') return void await call(db().rpc('agree_family_ledger'))
  if (error) throw mapSupabaseError(error)
}

/** Whether the person shares everything. Null while the database cannot do that, or when they share with nobody. */
export async function sharesEverything(): Promise<boolean | null> {
  const { data, error } = await db().rpc('my_family_everything')
  if (error?.code === 'PGRST202') return null
  if (error) throw mapSupabaseError(error)
  return data as boolean | null
}

export async function shareEverything(on: boolean): Promise<void> {
  await call(db().rpc('set_family_everything', { p_on: on }))
}

/** Confirms a repeating entry as paid by one of the two, from an account or card of theirs, in the ledger of whoever paid. */
export async function confirmPaidBy(id: string, byMe: boolean, source: string): Promise<void> {
  await call(db().rpc('confirm_paid_by', { p_id: id, p_by_me: byMe, p_item: source }))
}

export async function undoConfirmPaid(id: string): Promise<void> {
  await call(db().rpc('undo_confirm_paid', { p_id: id }))
}

/** The ledger of both for a month. Null once they no longer share. */
export async function loadFamilyLedger(month: string): Promise<FamilyMonth | null> {
  const data = await call<(Omit<FamilyMonth, 'ledger'> & Partial<FamilyLedger>) | null>(db().rpc('family_ledger', { p_month: month }))
  if (!data) return null
  const { first, agreed, partnerAgreed, ...ledger } = data
  return { first, agreed, partnerAgreed, ledger: ledger.entries ? ledger as FamilyLedger : null }
}

/** The savings pots both people share, as of a month. Null once they no longer share. */
export async function loadFamilyGoals(month: string): Promise<FamilyGoal[] | null> {
  return call<FamilyGoal[] | null>(db().rpc('family_goals', { p_month: month }))
}

export async function changeFamilyEntry(id: string, entry: { type: string; note: string; amount: string; on: string }): Promise<void> {
  await call(db().rpc('change_family_entry', { p_id: id, p_type: entry.type, p_note: entry.note, p_amount: entry.amount, p_on: entry.on }))
}

/** Notes that the person paid the other's bill or EMI. */
export async function payFamilyBill(id: string, payment: { amount: string; on: string; note: string }): Promise<void> {
  await call(db().rpc('pay_family_bill', { p_id: id, p_amount: payment.amount, p_on: payment.on, p_note: payment.note }))
}

/** Confirms a repeating entry of the other person, in their ledger. */
export async function confirmFamilyEntry(id: string): Promise<void> {
  await call(db().rpc('confirm_family_entry', { p_id: id }))
}

export async function undoFamilyConfirm(id: string): Promise<void> {
  await call(db().rpc('undo_family_confirm', { p_id: id }))
}

export async function removeFamilyPayment(id: string): Promise<void> {
  await call(db().rpc('remove_family_payment', { p_id: id }))
}

/** Where the entries that can be private are kept. */
export type PrivateTable = 'expenses' | 'income_entries' | 'receivables' | 'account_transfers'

/** Whether an entry is kept private from the other person. False for one that is not saved yet. */
export async function isPrivateEntry(table: PrivateTable, id: string): Promise<boolean> {
  const { data, error } = await db().from(table).select('family_private').eq('id', id).maybeSingle()
  if (error) throw mapSupabaseError(error)
  return Boolean(data?.family_private)
}

/** Whether an expense was paid as it was added, which keeps it out of Family, and whether it is private as well. */
export async function whyHidden(id: string): Promise<{ asPaid: boolean; isPrivate: boolean }> {
  const { data, error } = await db().from('expenses').select('paid_when_added, family_private').eq('id', id).maybeSingle()
  // The database has no shared ledger yet, so there is nothing to keep out of it.
  if (error?.code === '42703') return { asPaid: false, isPrivate: false }
  // Anything else stops the change, because it could show something that was hidden.
  if (error) throw mapSupabaseError(error)
  return { asPaid: Boolean(data?.paid_when_added), isPrivate: Boolean(data?.family_private) }
}

/** Puts that back, for a payment that was taken back by mistake. */
export async function hideAsPaid(id: string): Promise<void> {
  const { error } = await db().from('expenses').update({ paid_when_added: true }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function addFamilyEntry(share: string, entry: { income: boolean; type: string; note: string; amount: string; on: string }): Promise<void> {
  await call(db().rpc('add_family_entry', { p_share: share, p_income: entry.income, p_type: entry.type, p_note: entry.note, p_amount: entry.amount, p_on: entry.on }))
}

export async function removeFamilyEntry(id: string): Promise<void> {
  await call(db().rpc('remove_family_entry', { p_id: id }))
}

/** What the person signed in shares. */
export async function listShares(): Promise<Share[]> {
  const { data, error } = await db().from('family_shares').select('id, account_id, card_id, loan_id, pot_id, rule_id, access, from_month, to_month, show_balance')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row): Share => {
    const kind = (Object.keys(COLUMNS) as ShareKind[]).find((item) => row[COLUMNS[item] as keyof typeof row])!
    return { id: row.id, kind, itemId: row[COLUMNS[kind] as keyof typeof row] as string, access: row.access, from: row.from_month, to: row.to_month, showBalance: row.show_balance }
  })
}

export async function addShare(share: Omit<Share, 'id'>): Promise<string> {
  const { data, error } = await db().from('family_shares').insert({ [COLUMNS[share.kind]]: share.itemId, access: share.access, from_month: share.from, to_month: share.to, show_balance: share.showBalance }).select('id').single()
  if (error) throw mapSupabaseError(error)
  return data.id as string
}

/** Fails when the share is gone, as it is once the other person has stopped sharing. */
export async function changeShare(share: Share): Promise<void> {
  const { error } = await db().from('family_shares').update({ access: share.access, from_month: share.from, to_month: share.to, show_balance: share.showBalance }).eq('id', share.id).select('id').single()
  if (error) throw mapSupabaseError(error)
}

export async function removeShare(id: string): Promise<void> {
  const { error } = await db().from('family_shares').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

/** Who added each entry that the owner did not add, by the entry's line in the ledger. Empty while sharing cannot be stored yet. */
export async function listAddedBy(): Promise<Map<string, string>> {
  const [expenses, income] = await Promise.all((['expenses', 'income_entries'] as const).map((table) => everyRow<{ id: string; added_by_name: string }>(() => db().from(table).select('id, added_by_name').not('added_by_name', 'is', null))))
  if (expenses.error || income.error) {
    console.warn('Who added an entry could not be read:', expenses.error ?? income.error)
    return new Map()
  }
  return new Map([
    ...(expenses.data ?? []).map((row): [string, string] => [`expense-${row.id}`, row.added_by_name]),
    ...(income.data ?? []).map((row): [string, string] => [`income-${row.id}`, row.added_by_name]),
  ])
}
