import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { classifyAuthFailure } from '../src/domain/authRules'
import { signInBackend } from './signInBackend'

let backend: Awaited<ReturnType<typeof signInBackend>>
let asha = ''
const from = (address: string) => ({ 'x-forwarded-for': address })
const login = (username: string, password: string, address = '10.0.0.1', more: object = {}) => backend.send('username-login', { username, password, ...more }, from(address))
const signup = (username: string, address = '10.0.0.1') => backend.send('username-signup', { username, password: 'oldpass12', email: 'a@mail.test' }, from(address))
const rows = async (sql: string) => (await backend.db.query<Record<string, any>>(sql)).rows
const wrong = async (times: number, username: string, address: (i: number) => string) => {
  const statuses = []
  for (let i = 0; i < times; i += 1) statuses.push((await login(username, 'wrong1234', address(i))).status)
  return statuses
}
const WRONG = { status: 401, error: 'Username or password is incorrect.' }
const REFUSED = { status: 429, code: 'too_many_tries', error: 'Too many tries.' }

beforeAll(async () => {
  backend = await signInBackend()
  asha = backend.sessions.get((await signup('asha')).access_token!)!
  await signup('ravi')
  await backend.db.query('update account_approvals set approved = true')
}, 60000)
afterAll(() => backend.db.close())
beforeEach(async () => { await backend.db.exec('delete from account_tries') })

describe('wrong passwords', () => {
  it('stop after ten from one place, whether or not the username exists', async () => {
    for (const username of ['asha', 'nobody_here']) {
      expect(await wrong(10, username, () => '10.0.0.1')).toEqual(Array(10).fill(401))
      expect(await login(username, 'oldpass12')).toEqual(REFUSED)
    }
    expect((await login('ravi', 'oldpass12')).access_token).toBeTruthy()
    expect((await login('asha', 'oldpass12', '10.0.0.2')).access_token).toBeTruthy()
    // Signing in elsewhere does not give the guesser ten more, and waiting does.
    expect(await login('asha', 'wrong1234')).toEqual(REFUSED)
    await backend.db.exec(`update account_tries set tried_at = tried_at - interval '16 minutes'`)
    expect((await login('asha', 'oldpass12')).access_token).toBeTruthy()
  })

  it('stop for one username from many places, and for many usernames from one place', async () => {
    expect(await wrong(41, 'asha', (i) => `10.1.0.${i}`)).toEqual([...Array(40).fill(401), 429])
    await backend.db.exec('delete from account_tries')
    await backend.db.exec(`insert into account_tries (kind, username, address) select 'sign_in', 'user' || i, '10.0.0.1' from generate_series(1, 99) i`)
    expect(await login('ravi', 'wrong1234')).toEqual(WRONG)
    expect(await login('ravi', 'oldpass12')).toEqual(REFUSED)
    expect((await login('ravi', 'oldpass12', '10.0.0.2')).access_token).toBeTruthy()
  })

  it('are forgotten once the right one is used', async () => {
    for (let round = 0; round < 3; round += 1) {
      await wrong(9, 'asha', () => '10.0.0.1')
      expect((await login('asha', 'oldpass12')).access_token).toBeTruthy()
    }
    expect(await rows('select * from account_tries')).toEqual([])
  })

  it('are limited when changing the email too, and never lock out a temporary password', async () => {
    for (let i = 0; i < 10; i += 1) await login('asha', 'wrong1234', '10.0.0.1', { email: 'x@mail.test' })
    expect(await login('asha', 'oldpass12', '10.0.0.1', { email: 'x@mail.test' })).toEqual(REFUSED)
    const [{ password }] = await rows(`select password from temporary_password('asha')`)
    expect(await login('asha', password)).toEqual({ status: 200, code: 'choose_password' })
    expect((await login('asha', password, '10.0.0.1', { new_password: 'oldpass12' })).access_token).toBeTruthy()
  })

  it('count a whole home network as one place', async () => {
    await wrong(10, 'asha', (i) => `2001:db8:0:1:${i}::5`)
    expect((await login('asha', 'oldpass12', '2001:db8:0:1::9')).status).toBe(429)
    expect((await login('asha', 'oldpass12', '2001:db8:0:2::9')).status).toBe(200)
    expect(new Set((await rows('select address from account_tries')).map((row) => row.address))).toEqual(new Set(['2001:db8:0:1']))
  })

  it('look the same for an unknown username, also with a new password', async () => {
    expect(await login('nobody_here', 'wrong1234')).toEqual(await login('asha', 'wrong1234'))
    const next = { new_password: 'newpass12' }
    expect(await login('nobody_here', 'wrong1234', '10.0.0.1', next)).toEqual(await login('asha', 'wrong1234', '10.0.0.1', next))
  })
})

describe('new accounts', () => {
  it('are limited for one place and in all', async () => {
    await backend.db.exec(`insert into account_tries (kind, address) select 'sign_up', '10.0.0.1' from generate_series(1, 20)`)
    expect(await signup('meera')).toEqual(REFUSED)
    expect((await signup('meera', '10.0.0.2')).status).toBe(200)
    await backend.db.exec(`insert into account_tries (kind, address) select 'sign_up', '10.2.0.' || i from generate_series(1, 279) i`)
    expect(await signup('kiran', '10.0.0.3')).toEqual(REFUSED)
    expect(await rows(`select 1 from profiles where username = 'kiran'`)).toEqual([])
  })

  it('cannot take a username that is in use', async () => {
    expect(await signup('ASHA')).toEqual({ status: 409, error: 'That username is already taken.' })
  })
})

describe('the internal sign-in address', () => {
  it('cannot be worked out from the username, and an older one is replaced at the next sign-in', async () => {
    expect([...backend.users.keys()].filter((email) => /asha|ravi/.test(email))).toEqual([])
    const [before, user] = [...backend.users].find(([, item]) => item.id === asha)!
    backend.users.delete(before)
    backend.users.set('asha@users.ledger.invalid', user)
    await backend.db.query(`update auth.users set email = 'asha@users.ledger.invalid' where id = '${asha}'`)
    await login('asha', 'wrong1234')
    expect(backend.users.has('asha@users.ledger.invalid')).toBe(true)
    const { access_token } = await login('asha', 'oldpass12')
    expect(backend.users.has('asha@users.ledger.invalid')).toBe(false)
    expect(backend.sessions.has(access_token!)).toBe(true)
    expect((await login('asha', 'oldpass12')).access_token).toBeTruthy()
  })

  it('cannot be changed by the person, who can still change their settings', async () => {
    const as = async (sql: string) => {
      await backend.db.exec(`select set_config('request.jwt.claim.sub', '${asha}', false); set role authenticated;`)
      try { return (await backend.db.query(sql)).affectedRows } finally { await backend.db.exec('reset role') }
    }
    for (const sql of [`update profiles set email = 'x@users.ledger.invalid'`, 'update profiles set id = gen_random_uuid()', 'delete from profiles']) await expect(as(sql)).rejects.toThrow(/permission denied/)
    expect(await as(`update profiles set username = 'asha', display_name = 'Asha', preferred_currency = 'INR', timezone = 'Asia/Kolkata'`)).toBe(1)
  })
})

describe('the database file', () => {
  const file = 'supabase/migrations/20261231160000_sign_in_limits.sql'

  it('gives people who are not signed in nothing, and can be run twice', async () => {
    // The project's defaults hand every new table to them. This harness does the same.
    await backend.db.exec('grant select on people to anon')
    await backend.db.exec(readFileSync(file, 'utf8'))
    expect(await rows(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p', 'v', 'm') and has_table_privilege('anon', oid, 'select, insert, update, delete, truncate')`)).toEqual([])
    for (const role of ['anon', 'authenticated'] as const) for (const [name, args] of [['start_sign_in', { p_username: 'asha', p_address: '' }], ['sign_in_worked', { p_username: 'asha', p_address: '' }], ['start_sign_up', { p_address: '' }]] as const) {
      expect((await backend.rpc(role, name, args, asha)).error?.message).toMatch(/permission denied/)
    }
  })

  it('can be run after the sign-in functions are deployed', async () => {
    await backend.db.exec('drop function start_sign_in(text, text); drop function sign_in_worked(text, text); drop function start_sign_up(text)')
    expect((await login('asha', 'oldpass12')).access_token).toBeTruthy()
    expect((await signup('later')).access_token).toBeTruthy()
    await backend.db.exec(readFileSync(file, 'utf8'))
  })
})

it('tells the person in plain words', () => {
  const reply = { status: 429, payload: { code: 'too_many_tries', error: 'Too many tries.' } }
  expect(classifyAuthFailure({ ...reply, functionName: 'username-login' }).message).toBe('Too many tries. Wait a while, then try again.')
  expect(classifyAuthFailure({ ...reply, functionName: 'username-signup' }).message).toBe('Too many accounts are being created right now. Please try again in an hour.')
  expect(classifyAuthFailure({ status: 404, payload: { code: 'legacy_account', error: 'x' }, functionName: 'username-login' }).message).toBe('Username or password is incorrect.')
})
