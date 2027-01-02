import { total, type CategoryEntry } from './categories'

/** Who an expense was for, such as Child. Person / Vendor says who was paid. */
export type Tag = { id: string; name: string }

/** Stands for the entries without a tag. */
export const NO_TAG = 'none'

const MAX_NAME = 40

export const sameName = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase()

/** What is wrong with the name of a tag, or ''. */
export function tagProblem(name: string): string {
  if (!name.trim()) return 'Enter a name.'
  return [...name.trim()].length > MAX_NAME ? `Keep the tag to ${MAX_NAME} characters or fewer.` : ''
}

/** The entries of one tag, or all of them for ''. */
export function entriesTagged(entries: CategoryEntry[], tagId: string): CategoryEntry[] {
  if (!tagId) return entries
  return entries.filter((entry) => (entry.tagId ?? NO_TAG) === tagId)
}

export type TagTotal = Tag & { amount: bigint }

/** What was spent for each tag, the largest first and entries without one last. `picked` is listed even without spending. */
export function tagTotals(entries: CategoryEntry[], tags: Tag[], picked: string): TagTotal[] {
  const rows = tags
    .map((tag) => ({ ...tag, own: entriesTagged(entries, tag.id) }))
    .filter((tag) => tag.own.length > 0 || tag.id === picked)
    .map(({ own, ...tag }) => ({ ...tag, amount: total(own) }))
    .sort((left, right) => left.amount === right.amount ? left.name.localeCompare(right.name) : left.amount > right.amount ? -1 : 1)
  const rest = entriesTagged(entries, NO_TAG)
  return rest.length > 0 || picked === NO_TAG ? [...rows, { id: NO_TAG, name: 'No tag', amount: total(rest) }] : rows
}
