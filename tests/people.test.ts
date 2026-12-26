import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { signInBackend } from './signInBackend'
import { waitingText } from '../src/views/people'

let backend: Awaited<ReturnType<typeof signInBackend>>
const ids: Record<string, string> = {}
const PASSWORD = 'oldpass12'
const rows = async (sql: string) => (await backend.db.query<Record<string, any>>(sql)).rows
const as = (name: string, fn: string, args = {}) => backend.rpc('authenticated', fn, args, ids[name])
const login = (body: object) => backend.send('username-login', body)
const ask = async (username: string) => {
  await backend.rpc('anon', 'ask_for_help', { p_username: username, p_concern: 'Forgot it' })
  return (await rows(`select id from help_requests where username = '${username}' order by requested_at desc limit 1`))[0].id as string
}
const ONLY = 'Only for the person who runs this ledger'

beforeAll(async () => {
  backend = await signInBackend()
  for (const username of ['owner', 'asha', 'ravi', 'spam', 'late']) {
    const made = await backend.send('username-signup', { username, password: PASSWORD, email: `${username}@mail.test` })
    ids[username] = backend.sessions.get(made.access_token!)!
  }
  await backend.db.exec(`update account_approvals set approved = true where username in ('asha', 'ravi'); select make_admin('Owner')`)
}, 60000)
afterAll(() => backend.db.close())

describe('the People screen', () => {
  it('is only for whoever runs the ledger', async () => {
    const request = await ask('ravi')
    const calls: [string, object][] = [['people_screen', { p_search: '' }], ['set_account_approved', { p_user: ids.spam, p_approved: true }], ['decline_account', { p_user: ids.spam }], ['close_help_request', { p_request: request }]]
    const before = JSON.stringify([await rows('select * from account_approvals order by user_id'), await rows('select * from help_requests')])
    // Asha is approved, and spam is not.
    for (const name of ['asha', 'spam']) {
      for (const [fn, args] of calls) expect((await as(name, fn, args)).error?.message, fn).toBe(ONLY)
      expect((await as(name, 'people_waiting')).data).toBeNull()
      for (const fn of ['make_admin', 'is_admin', 'runs_ledger', 'help_with_password']) expect(await rows(`select 1 from pg_proc where proname = '${fn}' and (has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('anon', oid, 'execute'))`)).toEqual([])
    }
    for (const [fn, args] of calls) expect((await backend.rpc('anon', fn, args as Record<string, unknown>)).error?.message, fn).toMatch(/permission denied/)
    expect(JSON.stringify([await rows('select * from account_approvals order by user_id'), await rows('select * from help_requests')])).toBe(before)
    for (const role of ['authenticated', 'anon']) expect(await rows(`select 1 from pg_class where relname = 'account_admins' and has_table_privilege('${role}', oid, 'select, insert, update, delete')`)).toEqual([])
  })

  it('lists who waits, and lets them in, declines them or blocks them', async () => {
    expect((await as('owner', 'people_waiting')).data).toEqual({ accounts: 2, help: 1 })
    const screen = (await as('owner', 'people_screen', { p_search: '' })).data as any
    expect(screen.waiting.map((item: any) => item.username)).toEqual(['spam', 'late'])
    expect(screen.help).toEqual([expect.objectContaining({ username: 'ravi', concern: 'Forgot it', email: 'ravi@mail.test', status: 'new', admin: false })])
    expect(screen.accounts.map((item: any) => [item.username, item.approved, item.admin])).toEqual([['asha', true, false], ['owner', true, true], ['ravi', true, false]])
    expect(((await as('owner', 'people_screen', { p_search: ' ASH' })).data as any).accounts).toHaveLength(1)
    // % and _ are looked for as they are.
    expect(((await as('owner', 'people_screen', { p_search: '%' })).data as any).accounts).toEqual([])

    expect((await as('owner', 'decline_account', { p_user: ids.spam })).error).toBeNull()
    expect(await rows(`select 1 from auth.users where id = '${ids.spam}'`)).toEqual([])
    expect((await as('owner', 'set_account_approved', { p_user: ids.late, p_approved: true })).error).toBeNull()
    expect((await as('late', 'account_approved')).data).toBe(true)
    expect((await as('owner', 'people_waiting')).data).toEqual({ accounts: 0, help: 1 })

    // A blocked account is not one that never got in.
    await as('owner', 'set_account_approved', { p_user: ids.late, p_approved: false })
    expect((await as('late', 'account_approved')).data).toBe(false)
    expect((await as('owner', 'people_waiting')).data).toEqual({ accounts: 0, help: 1 })
    expect((await as('owner', 'decline_account', { p_user: ids.late })).error?.message).toBe('Account not found')
    expect((await as('owner', 'set_account_approved', { p_user: ids.owner, p_approved: false })).error?.message).toBe('That account runs this ledger')
  })

  it('never deletes an account that has entries, even one blocked before first approvals were kept', async () => {
    await as('owner', 'set_account_approved', { p_user: ids.late, p_approved: true })
    await backend.db.exec(`insert into financial_accounts (user_id, name, kind, opening_balance, opening_on) values ('${ids.late}', 'Bank', 'bank', 1, '2026-01-01');
      update account_approvals set approved = false where username = 'late'; update account_approvals set first_approved_at = null where username = 'late'`)
    expect((await as('owner', 'decline_account', { p_user: ids.late })).error?.message).toBe('That account has entries')
  })

  it('is taken away with the approval', async () => {
    await backend.db.exec(`update account_approvals set approved = false where username = 'owner'`)
    expect((await as('owner', 'people_screen', { p_search: '' })).error?.message).toBe(ONLY)
    expect((await login({ username: 'owner', password: PASSWORD, help_request: await ask('ravi') })).code).toBeUndefined()
    await backend.db.exec(`update account_approvals set approved = true where username = 'owner'`)
  })

  it('makes a temporary password only with the password of whoever runs the ledger', async () => {
    const request = (await rows(`select id from help_requests where username = 'ravi' limit 1`))[0].id
    expect((await login({ username: 'owner', password: 'wrong1234', help_request: request })).status).toBe(401)
    expect(await login({ username: 'asha', password: PASSWORD, help_request: request })).toEqual({ status: 409, error: 'Could not make a temporary password.' })
    const sessions = backend.sessions.size
    const reply = await login({ username: 'owner', password: PASSWORD, help_request: request }) as any
    expect(reply).toEqual({ status: 200, code: 'password_made', made: { username: 'ravi', email: 'ravi@mail.test', password: expect.stringMatching(/^(\w{4}-){3}\w{4}$/), until: expect.any(String) } })
    expect(backend.sessions.size).toBe(sessions)
    expect((await login({ username: 'ravi', password: reply.made.password })).code).toBe('choose_password')
    expect((await login({ username: 'ravi', password: reply.made.password, new_password: 'brandnew1' })).access_token).toBeTruthy()
    // Nobody who runs the ledger can be taken over this way, and a closed request is no use.
    expect((await login({ username: 'owner', password: PASSWORD, help_request: await ask('owner') })).status).toBe(409)
    const closed = await ask('asha')
    await as('owner', 'close_help_request', { p_request: closed })
    expect((await login({ username: 'owner', password: PASSWORD, help_request: closed })).status).toBe(409)
  })

  it('says what waits in plain words', () => {
    expect(waitingText({ accounts: 1, help: 0 })).toBe('1 account to approve')
    expect(waitingText({ accounts: 2, help: 1 })).toBe('2 accounts to approve and 1 request for help')
    expect(waitingText({ accounts: 0, help: 0 })).toBe('')
  })

  it('can run again without approving or changing anyone', async () => {
    const before = await rows('select * from account_approvals order by user_id')
    await backend.db.exec(readFileSync('supabase/migrations/20261231200000_admin.sql', 'utf8'))
    expect(await rows('select * from account_approvals order by user_id')).toEqual(before)
  })
})

describe('deleting an account', () => {
  it('needs its own password, and takes everything with it', async () => {
    await backend.db.exec(`insert into financial_accounts (user_id, name, kind, opening_balance, opening_on) values ('${ids.asha}', 'Bank', 'bank', 1, '2026-01-01')`)
    const temporary = (await rows(`select * from temporary_password('asha')`))[0].password
    for (const password of ['wrong1234', temporary]) expect((await login({ username: 'asha', password, delete_account: true })).status).toBe(401)
    expect((await login({ username: 'asha', password: PASSWORD, delete_account: 'no' })).status).toBe(400)
    expect(await rows(`select 1 from profiles where username = 'asha'`)).toHaveLength(1)
    expect(await login({ username: 'asha', password: PASSWORD, delete_account: true })).toEqual({ status: 200, code: 'account_deleted' })
    const { rows: tables } = await backend.db.query<{ name: string }>(`select table_name as name from information_schema.columns c join pg_class p on p.relname = c.table_name and p.relkind = 'r' where table_schema = 'public' and column_name = 'user_id'`)
    expect(tables.length).toBeGreaterThan(15)
    for (const { name } of tables) expect(await rows(`select 1 from ${name} where user_id = '${ids.asha}'`), name).toEqual([])
    expect([...backend.sessions.values()]).not.toContain(ids.asha)
    expect((await login({ username: 'asha', password: PASSWORD })).status).toBe(401)
  })

  it('is refused for whoever runs the ledger', async () => {
    expect(await login({ username: 'owner', password: PASSWORD, delete_account: true })).toEqual({ status: 409, code: 'runs_ledger', error: 'This account runs the ledger.' })
  })
})
