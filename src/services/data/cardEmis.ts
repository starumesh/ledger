import { CARD_EMI, emiSpan, isCardEmi, type CardEmi } from '../../domain/cardEmi'
import { occurrences } from '../../domain/recurring'
import { addDays } from '../../domain/reminders'
import { todayIso } from '../../lib/format'
import { mapSupabaseError } from '../errors'
import { db } from './client'
import { addRecurringEntries, changeRecurring, listRecurring } from './recurring'

let hasLoanSource = false

/** Whether what a loan is paid from can be stored yet: an account, or a card for a card EMI. The account came last. */
export async function canStoreLoanSource(): Promise<boolean> {
  if (hasLoanSource) return true
  const { error } = await db().from('loans').select('account_id').limit(1)
  if (error) console.warn('What a loan is paid from cannot be stored:', error)
  hasLoanSource = !error
  return hasLoanSource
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
