/** A card, account or loan. `lastFour` is null when none were entered, and missing while they cannot be stored yet. */
export type Numbered = { name: string; lastFour?: string | null }

/** The name with its last 4 digits, so that two with the same name can be told apart. */
export const withDigits = ({ name, lastFour }: Numbered): string => lastFour ? `${name} ••${lastFour}` : name

/** The same list without the digits, for Family, where they never show. */
export const withoutDigits = <T extends Numbered>(list: T[]): T[] => list.map((item) => ({ ...item, lastFour: null }))

/** What stays in the field while typing. A whole number pasted in keeps only its last 4 digits. */
export const typedDigits = (text: string): string => text.replace(/\D/g, '').slice(-4)

/** Digits as they are stored: null for a blank field, and undefined when there are fewer than 4. */
export function savedDigits(text: string): string | null | undefined {
  if (!text) return null
  return /^\d{4}$/.test(text) ? text : undefined
}
