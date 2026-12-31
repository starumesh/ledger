import type { IconName } from '../components/icons'
import { monthEnd } from './monthCards'

export type FamilyPerson = { name: string; username: string }
export type FamilyInvite = FamilyPerson & { id: string }

export type FamilyStatus = {
  partner: FamilyPerson | null
  /** An invite that is still open. It looks the same whether or not the username exists. */
  sent: { id: string; username: string } | null
  received: FamilyInvite[]
}

export type ShareKind = 'account' | 'card' | 'loan' | 'pot' | 'bill'

/** How one item is shared. Months are first days, such as 2027-01-01. Null from shares everything, and null to has no end. */
export type Share = { id: string; kind: ShareKind; itemId: string; access: 'view' | 'add'; from: string | null; to: string | null; showBalance: boolean }

/** A savings pot that one of the two shares, as both of them see it. */
export type FamilyGoal = {
  kind: 'pot'
  share: string
  name: string
  icon: IconName
  mine: boolean
  open: boolean
  target: string
  targetDate: string | null
  /** What is saved. Null when that is not shared. */
  balance: string | null
  balanceOn: string
  canAdd: boolean
  addFrom: string | null
  addTo: string
  /** What the person who does not own it put towards it this month. */
  fromPartner: { id: string; amount: string; on: string; note: string }[]
}

/** The dates that can be chosen when adding to an item in a month. Null when none can, as in a month that has not started. */
export function addableDays(item: Pick<FamilyGoal, 'canAdd' | 'open' | 'addFrom' | 'addTo'>, monthKey: string): { first: string; last: string } | null {
  const first = `${monthKey}-01`
  const last = monthEnd(monthKey) < item.addTo ? monthEnd(monthKey) : item.addTo
  return item.canAdd && item.open && last >= first && (!item.addFrom || first >= item.addFrom) ? { first, last } : null
}
