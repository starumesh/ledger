import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { internalAuthEmail, normalizeUsername } from '../src/domain/authIdentity'
import { sessionAllowsApp, signupSessionDecision, validateRegistration, validateUsernameLogin } from '../src/domain/authRules'
import { mapSupabaseError } from '../src/services/errors'

describe('auth validation', () => {
  it('rejects a short password and a mismatched confirmation', () => {
    const errors = validateRegistration({ username: 'StarUmesh', password: 'secret12', confirmPassword: 'secret13', email: 'a@b.test' })
    expect(errors).toContain('Password confirmation does not match.')
    expect(validateRegistration({ username: 'ab', password: 'short', confirmPassword: 'other', email: '' }).length).toBeGreaterThan(1)
    expect(validateUsernameLogin('good_name', '')).toContain('Enter your password.')
    expect(validateUsernameLogin('good_name', 'secret')).toEqual([])
  })

  it('normalizes a username into a stable internal auth email', () => {
    expect(normalizeUsername(' StarUmesh ')).toBe('starumesh')
    expect(internalAuthEmail('StarUmesh')).toBe('starumesh@users.ledger.invalid')
    expect(internalAuthEmail('starumesh')).toBe(internalAuthEmail('StarUmesh'))
  })

  it('does not treat email-not-confirmed as a successful signup', () => {
    expect(signupSessionDecision({ error: 'Email not confirmed' })).toBe('unconfirmed')
    expect(signupSessionDecision(null, 'Email not confirmed')).toBe('unconfirmed')
    expect(signupSessionDecision({ access_token: 'a', refresh_token: 'b', error: 'Email not confirmed' })).toBe('unconfirmed')
    expect(signupSessionDecision({ access_token: 'a', refresh_token: 'b' })).toBe('session')
    expect(signupSessionDecision({ error: 'That username is already taken.' })).toBe('duplicate_username')
    const mapped = mapSupabaseError({ message: 'Email not confirmed' })
    expect(mapped.code).toBe('session_missing')
    expect(mapped.message).not.toMatch(/confirm your email/i)
    expect(mapSupabaseError({ message: 'Invalid login credentials' }).message).toMatch(/Username or password/)
    expect(mapSupabaseError({ message: 'User already registered' }).code).toBe('duplicate_username')
  })

  it('keeps the app closed without a user id', () => {
    expect(sessionAllowsApp(null)).toBe(false)
    expect(sessionAllowsApp({ userId: '' })).toBe(false)
    expect(sessionAllowsApp({ userId: 'user-1' })).toBe(true)
  })

  it('does not keep a reset screen or a confirm-email success path in the client', () => {
    const auth = readFileSync('src/views/authViews.tsx', 'utf8')
    const app = readFileSync('src/App.tsx', 'utf8')
    const repository = readFileSync('src/services/repository.ts', 'utf8')
    expect(auth).not.toMatch(/Forgot password|Reset password|Confirm the email|confirm_email/i)
    expect(app).not.toMatch(/#\/reset|PASSWORD_RECOVERY/)
    expect(repository).not.toMatch(/confirm_email|resetPasswordForEmail|username_available|auth\.signUp/)
  })
})
