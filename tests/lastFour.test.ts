import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { savedDigits, typedDigits, withDigits } from '../src/domain/lastFour'

describe('the last 4 digits', () => {
  it('follow the name when there are any', () => {
    expect([withDigits({ name: 'HDFC', lastFour: '0042' }), withDigits({ name: 'HDFC', lastFour: null }), withDigits({ name: 'HDFC' })]).toEqual(['HDFC ••0042', 'HDFC', 'HDFC'])
  })

  it('never keep more of a number that is typed or pasted whole', () => {
    expect(['43', '4321', '4111 1111 1111 4321', 'XX-0042', 'abc'].map(typedDigits)).toEqual(['43', '4321', '4321', '0042', ''])
  })

  it('are stored whole or not at all', () => {
    expect(['', '0042', '42'].map(savedDigits)).toEqual([null, '0042', undefined])
  })
})

const db = new PGlite()
const [asha, ravi] = ['1', '2'].map((digit) => `${digit.repeat(8)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(12)}`)
async function as<T = Record<string, any>>(user: string, sql: string): Promise<T[]> {
  await db.exec(`select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`)
  try {
    return (await db.query<T>(sql)).rows
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`)
  }
}
const loan = async (user = asha) => (await as(user, 'select loan_overview() as v'))[0].v[0]

beforeAll(async () => {
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
  `)
  for (const name of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${name}`, 'utf8'))
  await db.exec(readFileSync('supabase/migrations/20270103090000_last_four_digits.sql', 'utf8'))
  await db.exec(readFileSync('supabase/migrations/20270106090000_loan_account.sql', 'utf8'))
  await db.exec(`insert into auth.users values ('${asha}', 'a@x.y', '{"username":"asha"}'), ('${ravi}', 'r@x.y', '{"username":"ravi"}'); update account_approvals set approved = true;`)
}, 60000)
afterAll(() => db.close())

describe('the account a loan is paid from', () => {
  it('is kept, changed, left alone by an older page, and only ever one of your own', async () => {
    const account = async (user: string) => (await as(user, `insert into financial_accounts (name, kind, opening_on) values ('Bank', 'bank', current_date) returning id`))[0].id
    const [bank, theirs] = [await account(asha), await account(ravi)]
    const add = (from: string) => as(asha, `select add_loan('Home', 'Bank', 100000, 0, 5000, current_date, null, current_date, null, '${from}') as id`)
    await expect(add(theirs)).rejects.toThrow(/foreign key/)
    const [{ id }] = await add(bank)
    expect(await loan()).toMatchObject({ accountId: bank })
    await as(asha, `select change_loan('${id}', 'Home', 'Bank', 5000, 0, null, current_date, null)`)
    expect(await loan()).toMatchObject({ accountId: bank })
    await as(asha, `delete from financial_accounts where id = '${bank}'`)
    expect(await loan()).toMatchObject({ accountId: null, name: 'Home' })
    await as(asha, 'delete from loans')
  })
})

describe('storing them', () => {
  it('takes 4 digits and nothing longer', async () => {
    const insert = (digits: string) => as(asha, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day, last_four) values ('Card', 'Bank', 0, 1, 1, ${digits})`)
    for (const wrong of [`'432'`, `'4111111111114321'`, `'43a1'`, `''`]) await expect(insert(wrong)).rejects.toThrow(/check constraint/)
    await insert(`'0042'`)
    await insert('null')
    const [{ v }] = await as(asha, 'select card_overview() as v')
    expect(v.map((card: { lastFour: string | null }) => card.lastFour).sort()).toEqual(['0042', null])
  })

  it('keeps them with a loan, and leaves them alone when an older page saves it', async () => {
    const [{ id }] = await as(asha, `select add_loan('Car', 'Bank', 100000, 0, 5000, current_date, null, current_date, '7788') as id`)
    expect(await loan()).toMatchObject({ lastFour: '7788', name: 'Car' })
    await as(asha, `select change_loan('${id}', 'Car 2', 'Bank', 5000, 0, null, current_date)`)
    expect(await loan()).toMatchObject({ lastFour: '7788', name: 'Car 2' })
    await expect(as(ravi, `select change_loan('${id}', 'Mine', 'Bank', 5000, 0, null, current_date, '1111')`)).rejects.toThrow(/Active loan not found/)
    await as(asha, `select change_loan('${id}', 'Car 2', 'Bank', 5000, 0, null, current_date, null)`)
    expect(await loan()).toMatchObject({ lastFour: null })
  })
})
