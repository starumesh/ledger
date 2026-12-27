import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { classifyAuthFailure, validateHelpRequest, validateRegistration } from '../src/domain/authRules'
import { signInBackend } from './signInBackend'

let backend: Awaited<ReturnType<typeof signInBackend>>
let asha = ''
const file = 'supabase/migrations/20261231120000_account_help.sql'
const login = (body: object) => backend.send('username-login', body)
const rows = async (sql: string) => (await backend.db.query<Record<string, any>>(sql)).rows
const makeTemporary = async (username = 'asha') => (await rows(`select * from temporary_password('${username}')`))[0]

beforeAll(async () => {
  backend = await signInBackend()
  const created = await backend.send('username-signup', { username: 'Asha', password: 'oldpass12', email: ' Asha@Mail.test ' })
  expect(created.access_token).toBeTruthy()
  asha = backend.sessions.get(created.access_token!)!
  await backend.db.query('update account_approvals set approved = true')
}, 60000)
afterAll(() => backend.db.close())

describe('contact emails', () => {
  it('is required to create an account, and is kept apart from the sign-in address', async () => {
    const without = await backend.send('username-signup', { username: 'ravi', password: 'oldpass12' })
    expect(without).toEqual({ status: 400, error: 'Enter a valid email address.' })
    expect(await rows('select e.email, p.email as internal from account_emails e join profiles p on p.id = e.user_id')).toEqual([{ email: 'asha@mail.test', internal: expect.stringMatching(/^[0-9a-f-]{36}@users\.ledger\.invalid$/) }])
    expect(validateRegistration({ username: 'ravi', password: 'oldpass12', confirmPassword: 'oldpass12', email: 'nope' })).toEqual(['Enter a valid email address.'])
  })

  it('shows the owner only a hidden form, and nobody else anything', async () => {
    expect((await backend.rpc('authenticated', 'my_account_email', {}, asha)).data).toBe('a•••@mail.test')
    expect((await backend.rpc('authenticated', 'my_account_email', {}, crypto.randomUUID())).error?.message).toBe('Account not approved')
    expect((await backend.rpc('anon', 'my_account_email')).error?.message).toMatch(/permission denied/)
  })

  it('changes only with the right password, and leaves no extra session', async () => {
    const before = backend.sessions.size
    expect((await login({ username: 'asha', password: 'wrong1234', email: 'thief@mail.test' })).status).toBe(401)
    const temporary = await makeTemporary()
    expect((await login({ username: 'asha', password: temporary.password, email: 'thief@mail.test' })).status).toBe(401)
    expect(await login({ username: 'asha', password: 'oldpass12', email: 'new@mail.test' })).toEqual({ status: 200, code: 'email_saved' })
    expect(await rows('select email from account_emails')).toEqual([{ email: 'new@mail.test' }])
    expect(backend.sessions.size).toBe(before)
  })
})

describe('asking for help', () => {
  const ask = (username: string, concern = 'Forgot it') => backend.rpc('anon', 'ask_for_help', { p_username: username, p_concern: concern })
  beforeEach(async () => { await backend.db.exec('delete from help_requests') })

  it('answers the same for every username, and keeps three a day for each account', async () => {
    const answers = [await ask('nobody_here'), await ask('ASHA '), await ask('asha'), await ask('asha'), await ask('asha')]
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1)
    expect(answers[0].error).toBeNull()
    expect(await rows('select username, concern, email, status from help_requests')).toEqual(Array(3).fill({ username: 'asha', concern: 'Forgot it', email: 'new@mail.test', status: 'new' }))
    await backend.db.exec(`update help_requests set requested_at = now() - interval '25 hours'`)
    await ask('asha')
    expect(await rows('select count(*)::int as n from help_requests')).toEqual([{ n: 4 }])
  })

  it('shows the email saved on the account now', async () => {
    await ask('asha')
    await login({ username: 'asha', password: 'oldpass12', email: 'latest@mail.test' })
    expect(await rows('select email from help_requests')).toEqual([{ email: 'latest@mail.test' }])
  })

  it('needs a username and a concern', async () => {
    expect((await ask('asha', '  ')).error?.message).toBe('Enter what went wrong')
    expect(validateHelpRequest('a', ' ')).toEqual(['Enter your username.', 'Tell us what went wrong.'])
  })
})

describe('temporary passwords', () => {
  it('opens nothing by itself, works once, and ends every other session', async () => {
    await backend.rpc('anon', 'ask_for_help', { p_username: 'asha', p_concern: 'Forgot it' })
    let made = await makeTemporary('ASHA')
    // About 1 in 100 has no number. Choosing that one again is refused for having no number, before it is compared.
    while (!/\d/.test(made.password)) made = await makeTemporary('ASHA')
    expect(made).toMatchObject({ username: 'asha', send_to: 'latest@mail.test', password: expect.stringMatching(/^([a-km-np-z2-9]{4}-){3}[a-km-np-z2-9]{4}$/) })
    expect((made.works_until.getTime() - Date.now()) / 3600000).toBeCloseTo(24, 1)
    expect(JSON.stringify(await rows('select * from temporary_passwords'))).not.toContain(made.password)

    // The old password still works, and signing in with the temporary one gives no session.
    const other = await login({ username: 'asha', password: 'oldpass12' })
    expect(other.access_token).toBeTruthy()
    const typed = made.password.toUpperCase().replaceAll('-', ' ')
    expect(await login({ username: 'asha', password: typed })).toEqual({ status: 200, code: 'choose_password' })

    // Choices that are refused do not use it up.
    expect((await login({ username: 'asha', password: typed, new_password: 'short' })).status).toBe(400)
    expect((await login({ username: 'asha', password: typed, new_password: made.password })).error).toMatch(/different from the temporary/)
    backend.refuse.weak = true
    expect((await login({ username: 'asha', password: typed, new_password: 'password1' })).error).toMatch(/too easy to guess/)
    backend.refuse.weak = false
    expect((await login({ username: 'asha', password: 'oldpass12', new_password: 'newpass34' })).code).toBe('temporary_expired')

    const [first, second] = await Promise.all(['newpass34', 'newpass56'].map((next) => login({ username: 'asha', password: typed, new_password: next })))
    const [won, lost] = first.access_token ? [first, second] : [second, first]
    expect(lost).toMatchObject({ status: 401, code: 'temporary_expired' })
    expect(backend.sessions.has(other.access_token!)).toBe(false)
    expect([...backend.sessions.keys()]).toEqual([won.access_token])
    expect((await login({ username: 'asha', password: 'oldpass12' })).status).toBe(401)
    expect((await login({ username: 'asha', password: typed })).status).toBe(401)
    expect(await rows('select status from help_requests')).toEqual([{ status: 'done' }])
    expect(await rows('select * from temporary_passwords')).toEqual([])
  })

  it('ends after 24 hours, and a newer one replaces it', async () => {
    const [old, next] = [await makeTemporary(), await makeTemporary()]
    expect((await login({ username: 'asha', password: old.password })).status).toBe(401)
    expect((await login({ username: 'asha', password: next.password })).code).toBe('choose_password')
    await backend.db.exec(`update temporary_passwords set expires_at = now() - interval '1 second'`)
    expect((await login({ username: 'asha', password: next.password })).status).toBe(401)
    expect((await login({ username: 'asha', password: next.password, new_password: 'newpass78' })).code).toBe('temporary_expired')
  })

  it('says so when no email is saved', async () => {
    await backend.db.exec('delete from account_emails')
    expect((await makeTemporary()).send_to).toMatch(/^No email saved/)
    await expect(makeTemporary('nobody')).rejects.toThrow('No account has the username nobody')
  })
})

describe('who can reach any of this', () => {
  it('keeps the tables closed to the app', async () => {
    for (const role of ['anon', 'authenticated']) {
      for (const table of ['account_emails', 'help_requests', 'temporary_passwords']) {
        expect(await rows(`select has_table_privilege('${role}', '${table}', 'select, insert, update, delete') as v`), `${role} ${table}`).toEqual([{ v: false }])
      }
    }
  })

  it('opens each function only to who needs it', async () => {
    const callable = async (role: string) => (await rows(`
      select proname from pg_proc where pronamespace = 'public'::regnamespace and has_function_privilege('${role}', oid, 'execute')
      and proname in ('copy_email_to_help_requests', 'ask_for_help', 'my_account_email', 'save_account_email', 'temporary_password_hash', 'temporary_password_works', 'use_temporary_password', 'finish_temporary_password', 'temporary_password') order by 1`)).map((row) => row.proname)
    expect(await callable('anon')).toEqual(['ask_for_help'])
    expect(await callable('authenticated')).toEqual(['my_account_email'])
    expect(await callable('service_role')).toEqual(['finish_temporary_password', 'save_account_email', 'temporary_password_works', 'use_temporary_password'])
  })

  it('can be run again without losing anything', async () => {
    await backend.rpc('service_role', 'save_account_email', { p_user: asha, p_email: 'kept@mail.test' })
    await backend.db.exec(readFileSync(file, 'utf8'))
    expect(await rows('select email from account_emails')).toEqual([{ email: 'kept@mail.test' }])
  })

  it('explains an expired password in plain words', () => {
    expect(classifyAuthFailure({ status: 401, payload: { error: 'x', code: 'temporary_expired' }, functionName: 'username-login' }).message).toMatch(/ask for help again/)
  })
})
