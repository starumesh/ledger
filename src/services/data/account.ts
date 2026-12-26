import type { Session } from '@supabase/supabase-js'
import { normalizeUsername } from '../../domain/authIdentity'
import { classifyAuthFailure, signupSessionDecision, type AuthFunctionBody } from '../../domain/authRules'
import { AppError, mapSupabaseError } from '../errors'
import { supabaseSignedOut, supabaseWithToken } from '../supabaseClient'
import { db } from './client'

export type Profile = {
  id: string
  username: string
  email: string
  displayName: string
  preferredCurrency: string
  timezone: string
}

export async function currentSession(): Promise<Session | null> {
  const { data, error } = await db().auth.getSession()
  if (error) throw mapSupabaseError(error)
  return data.session
}

export function watchSession(onChange: (session: Session | null, event: string) => void): () => void {
  const { data } = db().auth.onAuthStateChange((event, session) => onChange(session, event))
  return () => data.subscription.unsubscribe()
}

async function invokeAuth(name: 'username-signup' | 'username-login', body: Record<string, string>, client = db()): Promise<{ payload: AuthFunctionBody; message?: string; status: number | null }> {
  const { data, error } = await client.functions.invoke(name, { body })
  let payload: AuthFunctionBody = data && typeof data === 'object' ? { ...(data as AuthFunctionBody) } : null
  const context = (error as { context?: { status?: number; clone?: () => { json: () => Promise<AuthFunctionBody>; text: () => Promise<string> } } } | null)?.context
  const status = typeof context?.status === 'number' ? context.status : null
  if (context?.clone) {
    const copy = context.clone()
    try {
      const parsed = await copy.json()
      if (parsed && typeof parsed === 'object') payload = { ...(payload ?? {}), ...parsed }
    } catch {
      try {
        const text = await context.clone().text()
        if (text.trim()) payload = { ...(payload ?? {}), message: text.trim().slice(0, 300) }
      } catch {
        // A non-JSON gateway body is classified from the status instead.
      }
    }
  }
  return { payload, message: error?.message, status }
}

/** Whether the account may use the app yet. Every account may while approvals cannot be stored. */
export async function accountApproved(client = db()): Promise<boolean> {
  const { data, error } = await client.rpc('account_approved')
  if (error && ['PGRST202', '42883'].includes(error.code)) {
    console.warn('Approvals cannot be checked:', error)
    return true
  }
  if (error) throw mapSupabaseError(error)
  return data === true
}

/** `choose_password` means a temporary password was used, so nobody is signed in until a new one is chosen. */
export type SignInResult = 'signed_in' | 'waiting' | 'choose_password'

/** Signs the person in, unless their account still waits for approval. Then nothing is kept on the device. */
async function enter(payload: AuthFunctionBody): Promise<SignInResult> {
  const client = supabaseWithToken(payload?.access_token ?? '')
  if (client && !await accountApproved(client)) return 'waiting'
  localStorage.removeItem(EMAIL_LATER)
  await establishSession(payload)
  return 'signed_in'
}

function establishSession(payload: AuthFunctionBody): Promise<void> {
  return db().auth.setSession({
    access_token: payload?.access_token ?? '',
    refresh_token: payload?.refresh_token ?? '',
  }).then(({ error }) => {
    if (error) throw mapSupabaseError(error)
  })
}

export async function signUp(input: { username: string; password: string; email: string }): Promise<SignInResult> {
  const username = normalizeUsername(input.username)
  const { payload, message, status } = await invokeAuth('username-signup', { username, password: input.password, email: input.email.trim() })
  const decision = signupSessionDecision(payload, message)
  if (decision === 'duplicate_username') throw new AppError('That username is already taken.', 'duplicate_username')
  if (decision === 'session') return enter(payload)
  const failure = classifyAuthFailure({ status, payload, message, functionName: 'username-signup' })
  console.error('Sign-in failed:', { status, code: payload?.code, error: payload?.error, message: payload?.message ?? message })
  throw new AppError(failure.message, failure.code === 'unconfirmed' ? 'session_missing' : failure.code)
}

export async function signInWithUsername(username: string, password: string): Promise<SignInResult> {
  const { payload, message, status } = await invokeAuth('username-login', {
    username: normalizeUsername(username),
    password,
  })
  if (signupSessionDecision(payload, message) === 'session') return enter(payload)
  if (payload?.code === 'choose_password') return 'choose_password'
  const failure = classifyAuthFailure({ status, payload, message, functionName: 'username-login' })
  console.error('Sign-in failed:', { status, code: payload?.code, error: payload?.error, message: payload?.message ?? message })
  throw new AppError(failure.message, failure.code === 'unconfirmed' ? 'session_missing' : failure.code)
}

/** Swaps a temporary password for a new one and signs in with it. Every other device is signed out. */
export async function chooseNewPassword(username: string, temporary: string, password: string): Promise<SignInResult> {
  const { payload, message, status } = await invokeAuth('username-login', { username: normalizeUsername(username), password: temporary, new_password: password })
  if (signupSessionDecision(payload, message) === 'session') return enter(payload)
  const failure = classifyAuthFailure({ status, payload, message, functionName: 'username-login' })
  console.error('Choosing a password failed:', { status, code: payload?.code, error: payload?.error, message: payload?.message ?? message })
  throw new AppError(failure.code === 'failed' && failure.message.startsWith('Could not') ? 'Your new password could not be saved. Please try again.' : failure.message, failure.code)
}

export async function askForHelp(username: string, concern: string): Promise<void> {
  const client = supabaseSignedOut() ?? db()
  const { error } = await client.rpc('ask_for_help', { p_username: normalizeUsername(username), p_concern: concern.trim() })
  if (!error) return
  const mapped = mapSupabaseError(error)
  throw mapped.code === 'network' ? mapped : new AppError('Your request could not be sent. Please try again later.', mapped.code)
}

/** Remembers that someone put off adding an email, until they next sign in. */
const EMAIL_LATER = 'ledger-email-later'

export const emailPutOff = () => localStorage.getItem(EMAIL_LATER) === 'yes'

export const putOffEmail = () => localStorage.setItem(EMAIL_LATER, 'yes')

/** The person's own contact email with most of it hidden, '' when none is saved, or null while emails cannot be stored yet. */
export async function getAccountEmail(): Promise<string | null> {
  const { data, error } = await db().rpc('my_account_email')
  if (error && ['PGRST202', '42883'].includes(error.code)) return null
  if (error) throw mapSupabaseError(error)
  return data ?? ''
}

export async function saveAccountEmail(username: string, password: string, email: string): Promise<void> {
  const { payload, message, status } = await invokeAuth('username-login', { username: normalizeUsername(username), password, email: email.trim() }, supabaseSignedOut() ?? db())
  if (payload?.code === 'email_saved') return
  const failure = classifyAuthFailure({ status, payload, message, functionName: 'username-login' })
  console.error('Saving the email failed:', { status, code: payload?.code, error: payload?.error, message: payload?.message ?? message })
  if (failure.code === 'invalid_login') throw new AppError('That password is not correct.', failure.code)
  const shown = failure.code === 'too_many_tries' || (failure.code === 'failed' && failure.message === 'Enter a valid email address.')
  throw new AppError(shown ? failure.message : 'Your email could not be saved. Please try again later.', failure.code)
}

/** Signs this device out if the account was signed out everywhere, as choosing a new password does. */
export async function checkStillSignedIn(): Promise<void> {
  await db().auth.getUser()
}

export async function signOut(): Promise<void> {
  const { error } = await db().auth.signOut()
  if (error) throw mapSupabaseError(error)
}

export async function getProfile(): Promise<Profile> {
  const { data, error } = await db().from('profiles').select('id, username, email, display_name, preferred_currency, timezone').single()
  if (error) throw mapSupabaseError(error)
  return {
    id: data.id,
    username: data.username,
    email: data.email,
    displayName: data.display_name ?? data.username,
    preferredCurrency: data.preferred_currency,
    timezone: data.timezone,
  }
}

export async function updateProfile(input: { username: string; displayName: string; preferredCurrency: string; timezone: string }): Promise<void> {
  const { error } = await db().from('profiles').update({
    username: input.username.trim().toLowerCase(),
    display_name: input.displayName.trim(),
    preferred_currency: input.preferredCurrency.trim().toUpperCase(),
    timezone: input.timezone.trim(),
  }).eq('id', (await getProfile()).id)
  if (error) throw mapSupabaseError(error)
}
