import type { Pot, PotBook, PotMove } from '../../domain/pots'
import { mapSupabaseError } from '../errors'
import { localDay } from '../../lib/format'
import { db, PAGE, call } from './client'

async function listPotMoves(): Promise<PotMove[]> {
  const moves: PotMove[] = []
  for (;;) {
    const { data, error } = await db().from('pot_moves').select('id, pot_id, kind, account_id, amount, other_pot_id, investment_name, created_at')
      .order('created_at', { ascending: false }).order('id').range(moves.length, moves.length + PAGE - 1)
    if (error) throw mapSupabaseError(error)
    moves.push(...(data ?? []).map((row): PotMove => ({
      id: row.id,
      potId: row.pot_id,
      kind: row.kind,
      accountId: row.account_id,
      amount: String(row.amount),
      otherPotId: row.other_pot_id,
      investmentName: row.investment_name ?? '',
      on: localDay(row.created_at),
    })))
    if ((data ?? []).length < PAGE) return moves
  }
}

/** Null while savings pots cannot be stored yet. */
export async function listPots(): Promise<PotBook | null> {
  const { data, error } = await db().from('savings_pots').select('id, name, icon, target, target_date, status, keep_saving, ended_at, created_at').order('created_at')
  if (error && ['PGRST205', '42P01'].includes((error as { code?: string }).code ?? '')) {
    console.warn('Savings pots cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  const [moves, linked] = await Promise.all([listPotMoves(), db().from('investments').select('id, pot_id').not('pot_id', 'is', null)])
  if (linked.error) throw mapSupabaseError(linked.error)
  return {
    pots: (data ?? []).map((row): Pot => ({
      id: row.id,
      name: row.name,
      icon: row.icon,
      target: String(row.target),
      targetDate: row.target_date ?? '',
      status: row.status,
      keepSaving: row.keep_saving,
      createdOn: localDay(row.created_at),
      endedOn: row.ended_at ? localDay(row.ended_at) : '',
    })),
    moves,
    links: new Map((linked.data ?? []).map((row) => [row.id as string, row.pot_id as string])),
  }
}

export async function savePot(input: Omit<Pot, 'id' | 'createdOn' | 'endedOn' | 'status'> & { id?: string; status: 'saving' | 'achieved' }): Promise<void> {
  const payload = {
    name: input.name.trim(),
    icon: input.icon,
    target: input.target,
    target_date: input.targetDate || null,
    status: input.status,
    keep_saving: input.keepSaving,
  }
  const { error } = input.id ? await db().from('savings_pots').update(payload).eq('id', input.id) : await db().from('savings_pots').insert(payload)
  if (error) throw mapSupabaseError(error)
}

/** Answers what to do with a pot that has reached its target, or takes that answer back. */
export async function setPotStatus(id: string, status: 'saving' | 'achieved', keepSaving: boolean): Promise<void> {
  const { error } = await db().from('savings_pots').update({ status, keep_saving: keepSaving, ended_at: status === 'achieved' ? new Date().toISOString() : null }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function closePot(id: string): Promise<void> {
  await call(db().rpc('close_pot', { p_pot: id }))
}

export async function deletePot(id: string): Promise<void> {
  const { error } = await db().from('savings_pots').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

/** Use setMoneyAside in potData.ts, which first checks that the account holds the money. */
export async function recordSetAside(potId: string, accountId: string, amount: string): Promise<void> {
  await call(db().rpc('set_aside', { p_pot: potId, p_account: accountId, p_amount: amount }))
}

/** Takes money out of a pot, or moves it to another one when `toPotId` is given. */
export async function takeFromPot(potId: string, accountId: string, amount: string, options: { toPotId?: string; reduced?: boolean } = {}): Promise<void> {
  await call(db().rpc('take_from_pot', { p_pot: potId, p_account: accountId, p_amount: amount, p_to: options.toPotId ?? null, p_reduced: options.reduced ?? false }))
}

/** Sets which pot investments count towards. Each one belongs to a single pot, so this takes it out of any other. */
export async function linkInvestmentsToPot(ids: string[], potId: string | null): Promise<void> {
  if (!ids.length) return
  const { error } = await db().from('investments').update({ pot_id: potId }).in('id', ids)
  if (error) throw mapSupabaseError(error)
}
