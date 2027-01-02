import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { INVESTED_NAMES } from '../src/domain/investments'

const db = new PGlite()
const [asha, ravi] = ['1', '2'].map((digit) => [8, 4, 4, 4, 12].map((length) => digit.repeat(length)).join('-'))
const added = '20270120090000_category_spending.sql'
const paidIn = `array[${INVESTED_NAMES.map((name) => `'${name.replaceAll("'", "''")}'`).join(',')}]`

const as = (user: string) => db.exec(`reset role; select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`)
const one = async <T = any>(sql: string): Promise<T> => Object.values((await db.query<Record<string, T>>(sql)).rows[0] ?? {})[0]
const category = (name: string, kind = 'expense') => one<string>(`insert into categories (name, kind) values ('${name}', '${kind}') returning id`)
const expense = (fields: Record<string, string | number | boolean>) => {
  const row = { name: 'Entry', amount: 100, payment_method: 'upi', billing_date: '2027-02-10', due_date: '2027-02-10', ...fields }
  return one<string>(`insert into expenses (${Object.keys(row)}) values (${Object.values(row).map((value) => `'${value}'`)}) returning id`)
}
const spending = async (start = '2027-02-01', end = '2027-02-28') => (await one(`select category_spending('${start}', '${end}', ${paidIn})`)).entries as { id: string; name: string; day: string; amount: number; category_id: string | null }[]
const status = (month: string, without = 'null') => one<{ name: string; names: string[]; limit: number; spent: number }[]>(`select category_limit_status('${month}', ${paidIn}, ${without})`)
const limit = (id: string, month: string, amount: number | null) => db.exec(`insert into category_limits (category_id, from_month, amount) values ('${id}', '${month}', ${amount})`)
const categoryOf = (table: string, id: string) => one(`select category_id from ${table} where id = '${id}'`)

beforeAll(async () => {
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
  `)
  for (const name of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${name}`, 'utf8'))
  // Running the file twice is harmless.
  await db.exec(readFileSync(`supabase/migrations/${added}`, 'utf8'))
  await db.exec(`insert into auth.users values ('${asha}', 'a@x.y', '{"username":"asha"}'), ('${ravi}', 'r@x.y', '{"username":"ravi"}'); update account_approvals set approved = true;`)
}, 60000)
afterAll(() => db.close())
beforeEach(async () => {
  await db.exec('reset role; delete from expenses; delete from income_entries; delete from recurring_rules; delete from category_limits; delete from categories; delete from credit_cards; delete from financial_accounts;')
  await as(asha)
})

describe('what counts as spending', () => {
  it('counts an unpaid bill on its own date and a card purchase on the day it was bought', async () => {
    const card = await one(`insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('Card', 'Bank', 100000, 15, 5) returning id`)
    await expense({ name: 'Bill', billing_date: '2027-02-28', due_date: '2027-03-09' })
    await expense({ name: 'Bought', payment_method: 'credit_card', card_id: card, purchase_date: '2027-02-20', billing_date: '2027-03-15', due_date: '2027-04-05' })
    await expense({ name: 'Bought in March', payment_method: 'credit_card', card_id: card, purchase_date: '2027-03-01', billing_date: '2027-03-15', due_date: '2027-04-05' })
    expect((await spending()).map((entry) => [entry.name, entry.day])).toEqual([['Bill', '2027-02-28'], ['Bought', '2027-02-20']])
  })

  it('leaves out money invested and a repeat that is still to be confirmed', async () => {
    const rule = await one(`insert into recurring_rules (kind, cadence, start_date, name, payment_method, amount) values ('expense', 'monthly', '2027-02-10', 'Rent', 'upi', 100) returning id`)
    await expense({ name: 'SIP' })
    await expense({ name: 'Kept', category_id: await category('SIP') })
    const waiting = await expense({ name: 'Rent', recurring_rule_id: rule, to_confirm: true })
    expect(await spending()).toEqual([])
    await db.exec(`update expenses set to_confirm = false where id = '${waiting}'`)
    expect((await spending()).map((entry) => entry.name)).toEqual(['Rent'])
  })
})

describe('limits', () => {
  it('keeps earlier months as they were, and stops from the month it is removed', async () => {
    const food = await category('Food')
    await limit(food, '2027-01-01', 1000)
    await limit(food, '2027-03-01', 2000)
    await limit(food, '2027-05-01', null)
    await expense({ category_id: food, amount: 300 })
    const limits = async (month: string) => (await status(month)).map((row) => [row.limit, row.spent])
    expect([await limits('2026-12-01'), await limits('2027-02-01'), await limits('2027-04-01'), await limits('2027-06-01')]).toEqual([[], [[1000, 300]], [[2000, 0]], []])
  })

  it('leaves out the entry that is being edited', async () => {
    const food = await category('Food')
    await limit(food, '2027-02-01', 1000)
    await expense({ category_id: food, amount: 300 })
    const edited = await expense({ category_id: food, amount: 50 })
    expect((await status('2027-02-01', `'${edited}'`))[0].spent).toBe(300)
  })

  it('takes only the first day of a month and an amount above zero', async () => {
    const food = await category('Food')
    await expect(limit(food, '2027-02-02', 10)).rejects.toThrow()
    await expect(limit(food, '2027-02-01', 0)).rejects.toThrow()
  })
})

describe('renaming and merging', () => {
  it('moves entries and repeats, takes away the old limit, and sends later entries along', async () => {
    const [food, groceries, income] = [await category('Food'), await category('Groceries'), await category('Food', 'income')]
    await limit(groceries, '2027-02-01', 10)
    await limit(food, '2027-02-01', 500)
    const earlier = await expense({ category_id: groceries })
    const rule = await one(`insert into recurring_rules (kind, cadence, start_date, name, payment_method, amount, category_id) values ('expense', 'monthly', '2027-02-10', 'Milk', 'upi', 100, '${groceries}') returning id`)
    await db.exec(`select merge_category('${groceries}', '${food}')`)
    const later = await expense({ category_id: groceries })
    expect([await categoryOf('expenses', earlier), await categoryOf('recurring_rules', rule), await categoryOf('expenses', later)]).toEqual([food, food, food])
    expect(await status('2027-02-01')).toEqual([expect.objectContaining({ name: 'Food', limit: 500, spent: 200, names: expect.arrayContaining(['Food', 'Groceries']) })])
    await expect(db.exec(`select merge_category('${food}', '${income}')`)).rejects.toThrow('Category not found')
    await expect(db.exec(`select merge_category('${food}', '${food}')`)).rejects.toThrow('Category not found')
    await expect(db.exec(`select merge_category('${food}', '${groceries}')`)).rejects.toThrow('Category not found')
  })

  it('merges on, so that an entry under the first name still arrives', async () => {
    const [first, second, third] = [await category('A'), await category('B'), await category('C')]
    await db.exec(`select merge_category('${first}', '${second}'); select merge_category('${second}', '${third}')`)
    expect(await categoryOf('expenses', await expense({ category_id: first }))).toBe(third)
  })

  it('keeps the earlier name for new entries, and can go back to it', async () => {
    const food = await category('Food')
    await category('Fuel')
    await db.exec(`select rename_category('${food}', ' Eating ')`)
    const old = await one<string>(`select id from categories where name = 'Food'`)
    expect(await categoryOf('expenses', await expense({ category_id: old }))).toBe(food)
    await expect(db.exec(`select rename_category('${food}', 'fuel')`)).rejects.toThrow('Category name is taken')
    await db.exec(`select rename_category('${food}', 'Food')`)
    expect((await db.query(`select name, merged_into from categories where id = '${food}' or merged_into = '${food}' order by name`)).rows).toEqual([{ name: 'Eating', merged_into: food }, { name: 'Food', merged_into: null }])
  })
})

describe('sorting entries', () => {
  it('sorts a repeat with its entry, but keeps a category that the repeat already has', async () => {
    const [food, fuel] = [await category('Food'), await category('Fuel')]
    const rule = (own: string) => one<string>(`insert into recurring_rules (kind, cadence, start_date, name, payment_method, amount, category_id) values ('expense', 'monthly', '2027-02-10', 'Milk', 'upi', 100, ${own}) returning id`)
    const [without, sorted] = [await rule('null'), await rule(`'${fuel}'`)]
    const entries = [await expense({ recurring_rule_id: without }), await expense({ recurring_rule_id: sorted })]
    await db.exec(`select set_entry_category(array['${entries.join("','")}']::uuid[], '${food}')`)
    expect((await spending()).map((entry) => entry.category_id)).toEqual([food, food])
    expect([await categoryOf('recurring_rules', without), await categoryOf('recurring_rules', sorted)]).toEqual([food, fuel])
  })

  it('remembers the category last used for a person, in any case', async () => {
    const [food, fuel, sip] = [await category('Food'), await category('Fuel'), await category('SIP')]
    await expense({ person_name: 'Ravi', category_id: food })
    await expense({ person_name: 'ravi ', category_id: fuel, billing_date: '2027-02-11' })
    await expense({ person_name: 'Broker', category_id: sip })
    expect(await one(`select person_categories(${paidIn})`)).toEqual({ ravi: 'Fuel' })
  })
})

describe('other people', () => {
  it('cannot see or change a limit, a category or an entry', async () => {
    const [food, fuel] = [await category('Food'), await category('Fuel')]
    await limit(food, '2027-02-01', 500)
    const entry = await expense({ category_id: food, person_name: 'Dev' })
    await as(ravi)
    const own = await category('Food')
    expect([await status('2027-02-01'), await spending(), await one(`select person_categories(${paidIn})`), await one('select count(*)::int from category_limits')]).toEqual([[], [], {}, 0])
    await expect(limit(food, '2027-03-01', 1)).rejects.toThrow()
    for (const sql of [`merge_category('${food}', '${fuel}')`, `merge_category('${own}', '${food}')`, `rename_category('${food}', 'Mine')`, `set_entry_category(array['${entry}']::uuid[], '${food}')`]) await expect(db.exec(`select ${sql}`)).rejects.toThrow('Category not found')
    await db.exec(`select set_entry_category(array['${entry}']::uuid[], '${own}')`)
    await as(asha)
    expect(await categoryOf('expenses', entry)).toBe(food)
    await db.exec('reset role; set role anon')
    await expect(db.exec(`select * from category_limits`)).rejects.toThrow('permission denied')
    await expect(spending()).rejects.toThrow('permission denied')
  })
})
