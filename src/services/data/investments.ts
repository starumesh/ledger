import type { EntryLinks, Investment } from '../../domain/investments'
import type { InvestmentHistory, InvestmentValue } from '../../domain/netWorth'
import { mapSupabaseError } from '../errors'
import { text, db, everyRow, PAGE, type Rows } from './client'
import { lacksRecurring } from './recurring'

export const toInvestment = (row: any): Investment => ({
  id: row.id,
  kind: row.kind,
  section: text(row.section),
  name: row.name,
  institution: text(row.institution),
  invested: String(row.invested),
  currentValue: row.current_value === null ? null : String(row.current_value),
  valuedOn: row.valued_on,
  valuedAt: row.valued_at,
  units: text(row.units),
  annualRate: text(row.annual_rate),
  monthlyAmount: text(row.monthly_amount),
  startedOn: text(row.started_on),
  maturesOn: text(row.matures_on),
  maturityAmount: text(row.maturity_amount),
  notes: text(row.notes),
  enabled: row.enabled,
})

/** Null while the database has not had the investments migration applied yet. */
export async function listInvestments(): Promise<Investment[] | null> {
  const { data, error } = await db().from('investments').select('id, kind, section, name, institution, invested, current_value, valued_on, valued_at, units, annual_rate, monthly_amount, started_on, matures_on, maturity_amount, notes, enabled').order('name')
  if (error && ['PGRST205', '42P01'].includes((error as { code?: string }).code ?? '')) {
    console.warn('Investments cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map(toInvestment)
}

/** Adds or changes a holding, and gives back its id. */
export async function saveInvestment(input: Omit<Investment, 'id' | 'valuedAt'> & { id?: string }): Promise<string> {
  const payload = {
    kind: input.kind,
    section: input.kind === 'other' ? input.section.trim() || null : null,
    name: input.name.trim(),
    institution: input.institution.trim() || null,
    invested: input.invested,
    current_value: input.currentValue,
    valued_on: input.valuedOn,
    units: input.units || null,
    annual_rate: input.annualRate || null,
    monthly_amount: input.monthlyAmount || null,
    started_on: input.startedOn || null,
    matures_on: input.maturesOn || null,
    maturity_amount: input.maturityAmount || null,
    notes: input.notes.trim() || null,
    enabled: input.enabled,
  }
  const { data, error } = input.id
    ? await db().from('investments').update(payload).eq('id', input.id).select('id').single()
    : await db().from('investments').insert(payload).select('id').single()
  if (error) throw mapSupabaseError(error)
  return data.id as string
}

export async function deleteInvestment(id: string): Promise<void> {
  const { error } = await db().from('investments').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

/** Which holding each linked entry belongs to. Read only once listInvestments has found the table. */
export async function listInvestmentLinks(): Promise<EntryLinks> {
  const read = (columns: string) => everyRow<{ id: string; investment_id: string; investment_included: boolean; created_at: string; to_confirm?: boolean }>(() => db().from('expenses').select(columns).not('investment_id', 'is', null))
  let expenses = await read('id, investment_id, investment_included, created_at, to_confirm')
  if (expenses.error && lacksRecurring(expenses.error)) expenses = await read('id, investment_id, investment_included, created_at')
  if (expenses.error) throw mapSupabaseError(expenses.error)
  const income = await everyRow(() => db().from('income_entries').select('id, investment_id, investment_included').not('investment_id', 'is', null))
  if (income.error) throw mapSupabaseError(income.error)
  return {
    expenses: new Map((expenses.data ?? []).map((row): [string, { investmentId: string; enteredAt: string; included: boolean }] => {
      // An entry that added itself says nothing about whether the money had moved by then.
      return [row.id, { investmentId: row.investment_id, enteredAt: row.to_confirm ? '' : row.created_at, included: row.investment_included }]
    })),
    income: new Map((income.data ?? []).map((row) => [row.id as string, { investmentId: row.investment_id as string, included: row.investment_included as boolean }])),
  }
}

export async function linkEntry(table: 'expense' | 'income', id: string, investmentId: string | null, included: boolean): Promise<void> {
  const { error } = await db().from(table === 'expense' ? 'expenses' : 'income_entries').update({ investment_id: investmentId, investment_included: investmentId !== null && included }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}

type KeptValue = { investment_id: string; invested: number; current_value: number | null; valued_on: string; valued_at: string }

/** These have no id of their own, so they go by date and holding. */
async function everyValue(): Promise<Rows<KeptValue>> {
  const rows: KeptValue[] = []
  for (;;) {
    const { data, error } = await db().from('investment_values').select('investment_id, invested, current_value, valued_on, valued_at').order('valued_on').order('investment_id').range(rows.length, rows.length + PAGE - 1)
    if (error) return { data: null, error }
    rows.push(...(data ?? []))
    if ((data ?? []).length < PAGE) return { data: rows, error: null }
  }
}

/** The values kept for each holding over time. Null while the database cannot keep them yet. */
export async function listInvestmentHistory(): Promise<InvestmentHistory | null> {
  const kept = await everyValue()
  if (kept.error && ['PGRST205', '42P01'].includes((kept.error as { code?: string }).code ?? '')) {
    console.warn('Past investment values cannot be stored:', kept.error)
    return null
  }
  if (kept.error) throw mapSupabaseError(kept.error)
  const closed = await db().from('investments').select('id, closed_on').not('closed_on', 'is', null)
  if (closed.error) throw mapSupabaseError(closed.error)
  const values = new Map<string, InvestmentValue[]>()
  for (const row of kept.data ?? []) {
    const value = { invested: String(row.invested), currentValue: row.current_value === null ? null : String(row.current_value), valuedOn: row.valued_on, valuedAt: row.valued_at }
    values.set(row.investment_id, [...(values.get(row.investment_id) ?? []), value])
  }
  return { values, closedOn: new Map((closed.data ?? []).map((row) => [row.id as string, row.closed_on as string])) }
}
