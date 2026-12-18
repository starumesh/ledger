// Auth still needs an email because GoTrue identifies users that way.
// This address is derived from the username. It is not a mailbox, it is never
// shown, and nothing is sent to it. The domain is reserved by RFC 2606.
export const INTERNAL_AUTH_DOMAIN = 'users.ledger.invalid'

const usernamePattern = /^[a-z0-9_]{3,30}$/

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase()
}

export function isUsername(value: string): boolean {
  return usernamePattern.test(normalizeUsername(value))
}

export function internalAuthEmail(username: string): string {
  return `${normalizeUsername(username)}@${INTERNAL_AUTH_DOMAIN}`
}
