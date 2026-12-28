import { CARD_EMI, emiSpan, isCardEmi, type CardEmi } from '../../domain/cardEmi'
import { occurrences } from '../../domain/recurring'
import { addDays } from '../../domain/reminders'
import { todayIso } from '../../lib/format'
import { mapSupabaseError } from '../errors'
import { db } from './client'
import { addRecurringEntries, changeRecurring, listRecurring } from './recurring'

let hasCardEmis = false

/** Whether card EMIs can be stored yet. Until then they cannot be added. */
export async function canStoreCardEmis(): Promise<boolean> {
  if (hasCardEmis) return true
  const { error } = await db().from('recurring_rules').select('emi_left').limit(1)
  if (error) console.warn('Card EMIs cannot be stored:', error)
  hasCardEmis = !error
  return hasCardEmis
}

export const listCardEmis = async (): Promise<CardEmi[]> => ((await listRecurring()) ?? []).filter(isCardEmi)

/** Adds an EMI to a card. Its entries start with the first bill after today. */
export async function addCardEmi(input: { card: { id: string; billingDay: number }; name: string; amount: string; months: number; left: string }): Promise<void> {
  const { first, end } = emiSpan(input.card.billingDay, input.months, todayIso())
  const { error } = await db().from('recurring_rules').insert({
    kind: 'expense',
    cadence: 'monthly',
    start_date: first,
    end_date: end,
    day_of_month: input.card.billingDay,
    added_through: addDays(first, -1),
    name: CARD_EMI,
    amount: input.amount,
    card_id: input.card.id,
    payment_method: 'credit_card',
    notes: input.name.trim(),
    emi_left: input.left,
    emi_months: input.months,
  })
  if (error) throw mapSupabaseError(error)
  await addRecurringEntries()
}

/** Changes an EMI from its next bill on. */
export async function changeCardEmi(emi: CardEmi, input: { name: string; amount: string; months: number; left: string }): Promise<void> {
  const endDate = occurrences(emi, addDays(todayIso(), 1), '9999-12-31', input.months)[input.months - 1]
  await changeRecurring({ ...emi, notes: input.name.trim(), amount: input.amount, endDate, emi: { left: input.left, months: input.months } })
}
