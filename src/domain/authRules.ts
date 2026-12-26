import { isUsername } from './authIdentity'

export type RegistrationInput = {
  username: string
  password: string
  confirmPassword: string
  email: string
}

/** Checks only that it looks like an email. Whether it reaches the person cannot be known here. */
export function emailError(email: string): string | null {
  const value = email.trim()
  return value.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value) ? null : 'Enter a valid email address.'
}

export function passwordError(password: string): string | null {
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return 'Password must be at least 8 characters and include a letter and a number.'
  }
  return null
}

export function validateRegistration(input: RegistrationInput): string[] {
  const errors: string[] = []
  if (!isUsername(input.username)) errors.push('Username must be 3–30 letters, numbers, or underscores.')
  const email = emailError(input.email)
  if (email) errors.push(email)
  return [...errors, ...validateNewPassword(input.password, input.confirmPassword)]
}

export function validateNewPassword(password: string, confirmPassword: string): string[] {
  const errors: string[] = []
  const weak = passwordError(password)
  if (weak) errors.push(weak)
  if (password !== confirmPassword) errors.push('Password confirmation does not match.')
  return errors
}

export function validateHelpRequest(username: string, concern: string): string[] {
  const errors: string[] = []
  if (!isUsername(username)) errors.push('Enter your username.')
  if (!concern.trim()) errors.push('Tell us what went wrong.')
  return errors
}

export function validateUsernameLogin(username: string, password: string): string[] {
  const errors: string[] = []
  if (!isUsername(username)) errors.push('Enter your username.')
  if (!password) errors.push('Enter your password.')
  return errors
}

export type AuthFunctionBody = {
  access_token?: string
  refresh_token?: string
  error?: string
  message?: string
  msg?: string
  code?: string | number
} | null

export type AuthFailureCode = 'invalid_login' | 'unconfirmed' | 'too_many_tries' | 'robot_check' | 'temporary_expired' | 'password_changed' | 'gateway' | 'unavailable' | 'failed'

const OFFLINE_MESSAGE = 'Could not reach Ledger. Check your connection and try again.'
/** Replies from sign-up that are written for the person. Any other reply is not shown. */
const SHOWN_REPLY = /^(Enter a username and password\.|Username must be [^.]*\.|Password must be [^.]*\.|Enter a valid email address\.|Choose a password that is different from the temporary one\.|That password is too easy to guess\. Choose another one\.)$/

export function classifyAuthFailure(input: {
  status?: number | null
  payload?: AuthFunctionBody
  message?: string
  functionName?: 'username-login' | 'username-signup'
}): { code: AuthFailureCode; message: string } {
  const payload = input.payload
  const server = [payload?.error, payload?.message, payload?.msg].filter((part) => typeof part === 'string' && part.trim()).join(' ')
  const text = `${server} ${input.message ?? ''}`
  const status = input.status ?? null
  const signup = input.functionName === 'username-signup'
  const later = signup ? 'Accounts cannot be created right now. Please try again later.' : 'Sign-in is not available right now. Please try again later.'
  if (/email not confirmed/i.test(text)) return { code: 'unconfirmed', message: later }
  if (payload?.code === 'too_many_tries' || status === 429) {
    return { code: 'too_many_tries', message: signup ? 'Too many accounts are being created right now. Please try again in an hour.' : 'Too many tries. Wait a while, then try again.' }
  }
  if (payload?.code === 'robot_check') return { code: 'robot_check', message: 'We could not check that you are not a robot. Reload the page and try again.' }
  if (payload?.code === 'temporary_expired') return { code: 'temporary_expired', message: 'This temporary password no longer works. Go back and ask for help again.' }
  if (payload?.code === 'password_changed') return { code: 'password_changed', message: 'Your new password is saved. Go back and sign in with it.' }
  if (/invalid jwt|missing authorization header|unauthorized|jwt expired|invalid claim/i.test(text)) {
    return { code: 'gateway', message: later }
  }
  if (/failed to send a request/i.test(text)) return { code: 'unavailable', message: OFFLINE_MESSAGE }
  // An unknown username. The sign-in service answered this in its own way before it was updated.
  if (payload?.code === 'legacy_account') return { code: 'invalid_login', message: 'Username or password is incorrect.' }
  if (status === 404 || /not found|not configured/i.test(text)) return { code: 'unavailable', message: later }
  if (/username or password is incorrect|invalid login credentials/i.test(server)) {
    return { code: 'invalid_login', message: 'Username or password is incorrect.' }
  }
  if (status === 401 || status === 403) return { code: 'gateway', message: later }
  if (/account was created/i.test(server)) return { code: 'failed', message: 'Your account was created. Sign in to continue.' }
  const reply = payload?.error?.trim() ?? ''
  if (SHOWN_REPLY.test(reply)) return { code: 'failed', message: reply }
  return { code: 'failed', message: signup ? 'Could not create the account. Please try again.' : 'Could not sign in. Please try again.' }
}

// A missing session, including “email not confirmed”, is a failure. Signup never
// treats that response as a successful account that the user must verify.
export function signupSessionDecision(body: AuthFunctionBody, message?: string): 'session' | 'unconfirmed' | 'duplicate_username' | 'failed' {
  const text = `${body?.error ?? ''} ${message ?? ''}`
  if (/email not confirmed/i.test(text)) return 'unconfirmed'
  if (body?.access_token && body.refresh_token) return 'session'
  if (/already taken|already registered|already been registered|duplicate key|unique constraint/i.test(text)) return 'duplicate_username'
  return 'failed'
}

export function sessionAllowsApp(session: { userId?: string | null } | null): boolean {
  return Boolean(session?.userId)
}
