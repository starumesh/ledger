import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

const user = '11111111-1111-1111-1111-111111111111'
const other = '22222222-2222-2222-2222-222222222222'
const id = (letter: string) => `${letter.repeat(8)}-0000-0000-0000-000000000000`
const [bank, wallet, theirs] = [id('a'), id('b'), id('c')]
let db: PGlite

const one = async <T>(sql: string): Promise<T> => (await db.query<{ value: T }>(sql)).rows[0].value
const actAs = (who: string) => db.exec(`select set_config('request.jwt.claim.sub', '${who}', false)`)
const cash = (day: string) => one<string>(`select cash_position('${day}')::text as value`)
const move = (from: string, to: string, amount: number, day: string) => db.exec(`insert into account_transfers (from_account_id, to_account_id, amount, moved_on) values ('${from}', '${to}', ${amount}, '${day}')`)

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`)
  const files = readdirSync('supabase/migrations').sort()
  for (const file of [...files, files[files.length - 1]]) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  await db.exec(`
    grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
    alter table account_approvals alter approved set default true;
    insert into auth.users values ('${user}', 'a@example.com', '{"username":"usera","display_name":"A"}'), ('${other}', 'b@example.com', '{"username":"userb","display_name":"B"}');
    set role authenticated;`)
  await actAs(other)
  await db.exec(`insert into financial_accounts (id, name, kind, opening_balance, opening_on) values ('${theirs}', 'Theirs', 'bank', 0, '2030-01-01')`)
  await actAs(user)
}, 60000)

beforeEach(async () => {
  await actAs(user)
  await db.exec(`delete from account_transfers; delete from statement_uploads; delete from financial_accounts;
    insert into financial_accounts (id, name, kind, opening_balance, opening_on) values ('${bank}', 'Bank', 'bank', 1000, '2030-01-01'), ('${wallet}', 'Paytm', 'wallet', 50, '2030-01-01')`)
})

describe('moving money between accounts', () => {
  it('changes both balances and no total', async () => {
    const report = () => one(`select month_report('2030-01-01') as value`)
    const before = await report()
    await move(bank, wallet, 200, '2030-01-10')
    expect(await cash('2030-01-31')).toBe('1050.00')
    expect(await report()).toEqual(before)
    expect(await one(`select account_activity('2030-01-31') as value`)).toEqual([
      { account_id: bank, kind: 'moved-out', amount: 200, day: '2030-01-10' }, { account_id: wallet, kind: 'moved-in', amount: 200, day: '2030-01-10' },
    ])
  })

  it('leaves the cash total when it goes to an account that is switched off', async () => {
    await move(bank, wallet, 200, '2030-01-10')
    await db.exec(`update financial_accounts set enabled = false where id = '${wallet}'`)
    expect(await cash('2030-01-09')).toBe('1000.00')
    expect(await cash('2030-01-10')).toBe('800.00')
  })

  it('explains what a bank statement shows', async () => {
    await move(bank, wallet, 200, '2030-01-10')
    await db.exec(`insert into statement_uploads (account_id, month, spent, received) values ('${bank}', '2030-01-01', 300, 0)`)
    expect(await cash('2030-01-31')).toBe('950.00')
  })

  it('refuses the same account twice, nothing at all, and an account of someone else', async () => {
    await expect(move(bank, bank, 5, '2030-01-10')).rejects.toThrow()
    await expect(move(bank, wallet, 0, '2030-01-10')).rejects.toThrow()
    await expect(move(bank, theirs, 5, '2030-01-10')).rejects.toThrow()
    await move(bank, wallet, 5, '2030-01-10')
    await actAs(other)
    expect(await one(`select count(*)::int as value from account_transfers`)).toBe(0)
  })

  it('keeps an account that has transfers from being deleted', async () => {
    await move(bank, wallet, 5, '2030-01-10')
    await expect(db.exec(`delete from financial_accounts where id = '${wallet}'`)).rejects.toMatchObject({ code: '23503' })
  })
})

describe('kinds of account', () => {
  it('takes what an overdraft owes off the total, and never counts its limit', async () => {
    await db.exec(`insert into financial_accounts (name, kind, opening_balance, opening_on, overdraft_limit) values ('OD', 'overdraft', -300, '2030-01-01', 5000)`)
    expect(await cash('2030-01-31')).toBe('750.00')
    const rows = await one<{ name: string; overdraft_limit: number | null }[]>('select account_rows() as value')
    expect(rows.map((row) => [row.name, row.overdraft_limit])).toEqual([['Bank', null], ['OD', 5000], ['Paytm', null]])
  })

  it('knows pockets, and refuses kinds it does not know', async () => {
    const add = (kind: string) => db.exec(`insert into financial_accounts (name, kind, opening_on) values ('X', '${kind}', '2030-01-01')`)
    for (const kind of ['cash', 'upi', 'pocket']) await add(kind)
    await expect(add('debit')).rejects.toThrow()
  })
})
