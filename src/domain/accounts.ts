import type { IconName } from '../components/icons'
import type { Joint } from './joint'

/** 'bank' is what is shown as Savings. 'upi' is only for accounts that already have it, because UPI holds no money of its own. */
export type AccountKind = 'bank' | 'overdraft' | 'pocket' | 'wallet' | 'cash' | 'upi'

export const ACCOUNT_TYPES: { id: AccountKind; label: string; icon: IconName; hint: string }[] = [
  { id: 'bank', label: 'Savings', icon: 'bank', hint: 'A normal bank account. Debit card and UPI payments come out of it.' },
  { id: 'overdraft', label: 'Overdraft', icon: 'bank', hint: 'A bank account that can go below zero. What you owe on it lowers your cash and net worth.' },
  { id: 'pocket', label: 'Pocket', icon: 'bag', hint: 'Money kept apart inside a bank app, with its own balance. A savings pot only tracks a goal, so use this when the bank really holds the money apart.' },
  { id: 'wallet', label: 'Wallet', icon: 'wallet', hint: 'A prepaid balance, such as Paytm or Amazon Pay.' },
  { id: 'cash', label: 'Cash', icon: 'receipt', hint: 'Notes and coins you keep.' },
  { id: 'upi', label: 'UPI', icon: 'phone', hint: 'UPI moves money out of a bank account. Choose Savings if this is one.' },
]

export const accountType = (kind: AccountKind) => ACCOUNT_TYPES.find((type) => type.id === kind) ?? ACCOUNT_TYPES[0]

/** The types to choose from. `newer` is false while the database only knows the first ones. */
export function accountTypesFor(current: AccountKind, newer: boolean) {
  return ACCOUNT_TYPES.filter((type) => type.id === current || type.id === 'bank' || type.id === 'cash' || (newer && type.id !== 'upi'))
}

/** Only these have a number that tells them apart. */
export const hasDigits = (kind: AccountKind): boolean => kind === 'bank' || kind === 'overdraft' || kind === 'upi'

/**
 * The account a payment comes from until one is chosen. One kept for a purpose of its own, or a joint one, is only used when
 * there is no other, so that nobody spends from a joint account without meaning to.
 */
export function usualAccount<T extends { kind: AccountKind; enabled: boolean; joint?: Joint | null }>(accounts: T[]): T | undefined {
  const all = accounts.filter((account) => account.enabled)
  const own = all.filter((account) => !account.joint)
  const open = own.length ? own : all
  return open.find((account) => account.kind === 'bank' || account.kind === 'cash' || account.kind === 'upi') ?? open[0]
}

/** What an overdraft owes and what is left of its limit, in paise. Null while it owes nothing. */
export function overdraftUse(balance: bigint, limit: bigint | null): { owed: bigint; left: bigint | null } | null {
  if (balance >= 0n) return null
  const owed = -balance
  return { owed, left: limit === null ? null : limit > owed ? limit - owed : 0n }
}
