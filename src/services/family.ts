import type { FamilyItem, FamilyStatus, Share, ShareKind } from '../domain/family'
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

export async function inviteFamily(username: string): Promise<void> {
  await call(db().rpc('invite_family', { p_username: username }))
}

export async function cancelInvite(id: string): Promise<void> {
  await call(db().rpc('cancel_family_invite', { p_invite: id }))
}

export async function answerInvite(id: string, accept: boolean): Promise<void> {
  await call(db().rpc('answer_family_invite', { p_invite: id, p_accept: accept }))
}

export async function stopFamily(): Promise<void> {
  await call(db().rpc('stop_family'))
}

/** What both people share for a month. Null once they no longer share. */
export async function loadFamilyMonth(month: string): Promise<FamilyItem[] | null> {
  return (await call<{ items: FamilyItem[] } | null>(db().rpc('family_view', { p_month: month })))?.items ?? null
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
