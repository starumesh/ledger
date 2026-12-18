import { isUsername } from './authIdentity'

export type RegistrationInput = {
  username: string
  password: string
  confirmPassword: string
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
  const password = passwordError(input.password)
  if (password) errors.push(password)
  if (input.password !== input.confirmPassword) errors.push('Password confirmation does not match.')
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

export type AuthFailureCode = 'invalid_login' | 'unconfirmed' | 'legacy_account' | 'gateway' | 'unavailable' | 'failed'

const LEGACY_MESSAGE = 'No account uses this username with the current sign-in. Create the account again.'
const GATEWAY_MESSAGE = 'Sign-in could not reach the function. In the Supabase dashboard, turn Verify JWT off for username-login and username-signup.'
const UNCONFIRMED_MESSAGE = 'This sign-in is blocked because the auth user is not confirmed. Turn Confirm email off, then create the account again.'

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
  const name = input.functionName === 'username-signup' ? 'username-signup' : 'username-login'
  if (/email not confirmed/i.test(text)) return { code: 'unconfirmed', message: UNCONFIRMED_MESSAGE }
  if (/legacy_account|create the account again|before username sign-in|no account uses this username/i.test(server)) {
    return { code: 'legacy_account', message: LEGACY_MESSAGE }
  }
  if (/invalid jwt|missing authorization header|unauthorized|jwt expired|invalid claim/i.test(text)) {
    return { code: 'gateway', message: GATEWAY_MESSAGE }
  }
  if (status === 404 || /not found|failed to send a request/i.test(text)) {
    return { code: 'unavailable', message: `${name === 'username-signup' ? 'Account creation' : 'Username sign-in'} is not deployed yet. Deploy the ${name} function.` }
  }
  if (/not configured/i.test(text)) {
    return { code: 'unavailable', message: `${name === 'username-signup' ? 'Account creation' : 'Username sign-in'} is not configured on the server.` }
  }
  if (/username or password is incorrect|invalid login credentials/i.test(server)) {
    return { code: 'invalid_login', message: 'Username or password is incorrect.' }
  }
  if (status === 401 || status === 403) return { code: 'gateway', message: GATEWAY_MESSAGE }
  if (server && !/edge function returned a non-2xx/i.test(server)) return { code: 'failed', message: server }
  if (status) return { code: 'failed', message: `The ${name} function returned HTTP ${status}.` }
  return { code: 'failed', message: input.functionName === 'username-signup' ? 'Could not create the account.' : 'Could not sign in.' }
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
