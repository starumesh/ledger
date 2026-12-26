const usernamePattern = /^[a-z0-9_]{3,30}$/

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase()
}

export function isUsername(value: string): boolean {
  return usernamePattern.test(normalizeUsername(value))
}
