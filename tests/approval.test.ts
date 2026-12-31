import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const [asha, ravi, newcomer, late] = ['1', '2', '3', '4'].map((digit) => `${digit.repeat(8)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(12)}`)
const mine = '20261231090000_account_approval.sql'
const db = new PGlite()
const run = (file: string) => db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))

async function as<T = Record<string, any>>(user: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(`select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`)
  try {
    return (await db.query<T>(sql, params)).rows
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`)
  }
}
const id = async (user: string, sql: string) => (await as<{ id: string }>(user, `${sql} returning id`))[0].id
const approve = (user: string, approved = true) => db.query('update account_approvals set approved = $2 where user_id = $1', [user, approved])
const names = async (sql: string) => (await db.query<{ name: string }>(sql)).rows.map((row) => row.name)
const status = async (user: string) => (await as(user, 'select family_status() as v'))[0].v
const tables = () => names(`select relname as name from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') order by 1`)

let snapshot = ''
/** Everything stored, to show that nothing was changed. */
async function everything(): Promise<string> {
  snapshot ||= (await tables()).map((table) => `select '${table}' as name, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as rows from ${table} t`).join(' union all ')
  return JSON.stringify((await db.query(snapshot)).rows)
}

let ids: string[]

beforeAll(async () => {
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema if not exists auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
  `)
  const earlier = readdirSync('supabase/migrations').sort().filter((file) => file < mine)
  for (const file of earlier.slice(0, 4)) await run(file)
  await expect(run(mine)).rejects.toThrow(/Run these files before this one, in this order: 20261218150000_people\.sql, .*20261230120000_recurring_frequencies\.sql/)
  await db.exec('rollback')
  for (const file of earlier.slice(4)) await run(file)
  await db.exec(`insert into auth.users values ('${asha}', 'a@x.y', '{"username":"asha"}'), ('${ravi}', 'r@x.y', '{"username":"ravi"}')`)
  await run(mine)
  await db.exec(`insert into auth.users values ('${newcomer}', 'n@x.y', '{"username":"newcomer"}'), ('${late}', 'l@x.y', '{"username":"late"}')`)
}, 60000)
afterAll(() => db.close())

describe('account approval', () => {
  it('approves the accounts that already exist, lists new ones as waiting, and approves nobody when run again', async () => {
    await run(mine)
    expect((await db.query('select username, approved from account_approvals order by username')).rows).toEqual([
      { username: 'asha', approved: true }, { username: 'late', approved: false }, { username: 'newcomer', approved: false }, { username: 'ravi', approved: true },
    ])
    expect(await as(asha, 'select account_approved() as v')).toEqual([{ v: true }])
    expect(await as(newcomer, 'select account_approved() as v')).toEqual([{ v: false }])
    expect(await as(asha, 'select username from profiles')).toEqual([{ username: 'asha' }])
  })

  it('lets nobody see or change who is approved', async () => {
    for (const user of [asha, newcomer]) {
      for (const sql of ['select * from account_approvals', 'update account_approvals set approved = true', 'delete from account_approvals', `insert into account_approvals (user_id, username, approved) values ('${user}', 'x', true)`]) {
        await expect(as(user, sql)).rejects.toThrow(/permission denied/)
      }
    }
    await db.exec('set role anon')
    try {
      await expect(db.query('select account_approved()')).rejects.toThrow(/permission denied/)
      await expect(db.query('select * from account_approvals')).rejects.toThrow(/permission denied/)
    } finally {
      await db.exec('reset role')
    }
  })

  it('has the approval rule on every table, so that a new table cannot miss it', async () => {
    const guarded = await names(`
      select tablename as name from pg_policies where schemaname = 'public' and permissive = 'RESTRICTIVE' and cmd = 'ALL' and roles = '{authenticated}'
      and qual ~ 'account_approved\\(\\)' and with_check ~ 'account_approved\\(\\)' order by 1`)
    expect(guarded).toEqual((await tables()).filter((name) => name !== 'account_approvals'))
  })

  it('shows an invite only once the invited account is approved, and never tells the sender it is waiting', async () => {
    await as(asha, `select invite_family('newcomer')`)
    const sent = (await status(asha)).sent
    expect(sent).toEqual({ id: expect.any(String), username: 'newcomer' })
    await expect(status(newcomer)).rejects.toThrow('Account not approved')
    for (const answer of [true, false]) await expect(as(newcomer, 'select answer_family_invite($1, $2)', [sent.id, answer])).rejects.toThrow('Account not approved')
    await expect(as(newcomer, `select invite_family('ravi')`)).rejects.toThrow('Account not approved')
    await approve(newcomer)
    expect((await status(newcomer)).received).toEqual([{ id: sent.id, name: 'asha', username: 'asha' }])
    // The sender is blocked before it is answered.
    await approve(asha, false)
    await expect(as(newcomer, 'select answer_family_invite($1, true)', [sent.id])).rejects.toThrow('This invite is no longer open')
    await approve(asha)
    await as(asha, 'select cancel_family_invite($1)', [sent.id])
  })
})

describe('everything, tried from an account that is not approved', () => {
  beforeAll(async () => {
    // Asha has data and is linked to Ravi, who shares with her. Then her approval is taken away.
    await approve(asha)
    const own = [
      await id(asha, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('SECRET bank', 'bank', 1000, '2026-01-01')`),
      await id(asha, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('SECRET card', 'X', 50000, 10, 28)`),
      await id(asha, `insert into savings_pots (name, target) values ('SECRET pot', 5000)`),
    ]
    own.push(await id(asha, `insert into expenses (name, amount, payment_method, billing_date, due_date, account_id) values ('SECRET food', 100, 'bank', '2026-02-10', '2026-02-10', '${own[0]}')`))
    const bank = await id(ravi, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('SECRET joint', 'bank', 1000, '2026-01-01')`)
    await as(asha, `select invite_family('ravi')`)
    await as(ravi, 'select answer_family_invite($1, true)', [(await status(ravi)).received[0].id])
    const share = await id(ravi, `insert into family_shares (account_id, access) values ('${bank}', 'add')`)
    await as(ravi, `insert into expenses (name, amount, payment_method, billing_date, due_date, account_id, added_by, added_by_name) values ('SECRET joint food', 10, 'bank', '2026-02-11', '2026-02-11', '${bank}', '${asha}', 'Asha')`)
    const entry = (await as<{ id: string }>(ravi, `select id from expenses where name = 'SECRET joint food'`))[0].id
    ids = [...own, bank, share, entry]
    expect(JSON.stringify(await as(asha, `select family_view('2026-02-01')`))).toContain('SECRET')
    await approve(asha, false)
  })

  it('reads and changes nothing in any table or view', async () => {
    const before = await everything()
    // A few tables refuse some changes to everyone.
    const attempt = (sql: string) => as(asha, sql).catch((error) => { if (/permission denied/.test(error.message)) return []; throw error })
    for (const table of (await tables()).filter((name) => !['account_approvals', 'family_links', 'family_payments'].includes(name))) {
      expect(await as(asha, `select * from ${table}`), table).toEqual([])
      const column = table === 'profiles' ? 'id' : 'user_id'
      expect(await attempt(`update ${table} set ${column} = ${column} returning 1`), table).toEqual([])
      expect(await attempt(`delete from ${table} returning 1`), table).toEqual([])
    }
    const views = await names(`select relname as name from pg_class where relnamespace = 'public'::regnamespace and relkind = 'v'`)
    expect(views.length).toBeGreaterThan(3)
    for (const view of views) expect(await as(asha, `select * from ${view}`), view).toEqual([])
    await expect(as(asha, `insert into people (name) values ('x')`)).rejects.toThrow(/row-level security/)
    await expect(as(asha, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('x', 'bank', 1, '2026-01-01')`)).rejects.toThrow(/row-level security/)
    expect(await everything()).toBe(before)
  })

  it('gets nothing from any function, and changes nothing with one', async () => {
    const { rows } = await db.query<{ name: string; types: string[] }>(`
      select p.proname as name, array(select format_type(t, null) from unnest(p.proargtypes) with ordinality u (t, n) order by n) as types
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype <> 'trigger'::regtype and has_function_privilege('authenticated', p.oid, 'execute')`)
    expect(rows.length).toBeGreaterThan(25)
    const calls = (value: string) => rows.map(({ name, types }) => `select ${name}(${types.map((type) => {
      const sample: Record<string, string> = { uuid: `'${value}'`, numeric: '5', integer: '5', date: `'2026-02-01'`, boolean: 'true', text: `'late'`, jsonb: `'{}'` }
      return `${sample[type] ?? 'null'}::${type}`
    }).join(', ')})::text as v`)
    /** What all the calls gave back. Each is undone, so that one does not hide what the next would do. */
    const attempt = async () => {
      const before = await everything()
      let given = ''
      let changed = 0
      for (const value of ids) {
        for (const call of calls(value)) {
          await db.exec('begin')
          try { given += JSON.stringify(await as(asha, call)) } catch { await db.exec('rollback'); continue }
          if (await everything() !== before) changed += 1
          await db.exec('rollback')
        }
      }
      return { given, changed }
    }
    const blocked = await attempt()
    expect(blocked.given).not.toMatch(/SECRET|ravi/)
    expect(blocked.changed).toBe(0)
    // The same calls do reach data once she is approved, so the check above means something.
    await approve(asha)
    const allowed = await attempt()
    expect(allowed.given).toMatch(/SECRET/)
    expect(allowed.changed).toBeGreaterThan(3)
    await approve(asha, false)
  }, 120000)

  it('gives everything back once approved again', async () => {
    await approve(asha)
    expect(await as(asha, 'select name from financial_accounts')).toEqual([{ name: 'SECRET bank' }])
    expect((await status(asha)).partner.username).toBe('ravi')
  })
})
