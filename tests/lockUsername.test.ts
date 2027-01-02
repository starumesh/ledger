import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { updateProfile } from '../src/services/data/account'
import { signInBackend } from './signInBackend'

const saved = vi.hoisted(() => [] as object[])
vi.mock('../src/services/supabaseClient', () => {
  const client = {
    from: () => ({
      select: () => ({ single: async () => ({ data: { id: 'me', username: 'asha', email: '', display_name: 'Asha', preferred_currency: 'INR', timezone: 'Asia/Kolkata' }, error: null }) }),
      update: (values: object) => { saved.push(values); return { eq: async () => ({ error: null }) } },
    }),
  }
  return { getSupabase: () => client }
})

let backend: Awaited<ReturnType<typeof signInBackend>>
const ids: Record<string, string> = {}
const names = async () => (await backend.db.query<{ username: string }>('select username from profiles order by username')).rows.map((row) => row.username)
const as = async (name: string, sql: string) => {
  await backend.db.exec(`select set_config('request.jwt.claim.sub', '${ids[name]}', false); set role authenticated;`)
  try { return (await backend.db.query(sql)).affectedRows } finally { await backend.db.exec('reset role') }
}

beforeAll(async () => {
  backend = await signInBackend()
  for (const username of ['asha', 'ravi']) {
    const { access_token } = await backend.send('username-signup', { username, password: 'oldpass12', email: 'a@mail.test' })
    ids[username] = backend.sessions.get(access_token!)!
  }
  await backend.db.query('update account_approvals set approved = true')
}, 60000)
afterAll(() => backend.db.close())

describe('a username', () => {
  it('belongs to one account only, whatever its capitals', async () => {
    expect((await backend.send('username-signup', { username: ' Ravi ', password: 'oldpass12', email: 'b@mail.test' })).status).toBe(409)
    // Two people who sign up at the same moment both pass the check above, so the database has to refuse the second.
    await expect(backend.db.query(`insert into auth.users values (gen_random_uuid(), 'x@users.ledger.invalid', '{"username":"RAVI"}')`)).rejects.toThrow(/profiles_username_lower_idx/)
    expect(await names()).toEqual(['asha', 'ravi'])
  })

  it('cannot be changed by the person, not even to one that is free', async () => {
    for (const next of ['meera', 'ASHA']) await expect(as('asha', `update profiles set username = '${next}'`)).rejects.toThrow('A username cannot be changed')
    expect(await names()).toEqual(['asha', 'ravi'])
  })

  it('does not stop other settings from being saved, also by an app from before this', async () => {
    expect(await as('asha', `update profiles set display_name = 'Asha R'`)).toBe(1)
    expect(await as('asha', `update profiles set username = 'asha', display_name = 'Asha'`)).toBe(1)
  })

  it('can still be corrected by whoever runs the ledger, also after running the file twice', async () => {
    await backend.db.exec(readFileSync('supabase/migrations/20270123090000_lock_usernames.sql', 'utf8'))
    await backend.db.query(`update profiles set username = 'asha_r' where username = 'asha'`)
    expect(await names()).toEqual(['asha_r', 'ravi'])
    await expect(as('ravi', `update profiles set username = 'asha'`)).rejects.toThrow('A username cannot be changed')
  })

  it('is not sent when the profile is saved', async () => {
    await updateProfile({ displayName: ' Asha ', preferredCurrency: 'inr', timezone: 'Asia/Kolkata' })
    expect(saved).toEqual([{ display_name: 'Asha', preferred_currency: 'INR', timezone: 'Asia/Kolkata' }])
  })
})
