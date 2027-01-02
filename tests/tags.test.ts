import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { CategoryEntry } from '../src/domain/categories'
import { canHaveTag, visibleFields } from '../src/domain/ledger'
import { NO_TAG, entriesTagged, tagProblem, tagTotals } from '../src/domain/tags'

describe('tags in Insights', () => {
  const entry = (id: string, rupees: number, tagId: string | null): CategoryEntry => ({ id, day: '2027-01-05', amount: BigInt(rupees * 100), name: 'Clothes', notes: '', categoryId: null, person: null, accountId: null, cardId: null, tagId })
  const tags = [{ id: 'c', name: 'Child' }, { id: 'p', name: 'Parents' }, { id: 'h', name: 'Home' }]
  const entries = [entry('1', 10, 'p'), entry('2', 30, 'c'), entry('3', 5, 'c'), entry('4', 90, null)]

  it('lists the largest first, those without a tag last, and adds up to everything', () => {
    expect(tagTotals(entries, tags, '').map((row) => [row.name, row.amount])).toEqual([['Child', 3500n], ['Parents', 1000n], ['No tag', 9000n]])
  })

  it('keeps the one picked when it has nothing in the period', () => {
    expect(tagTotals(entries.slice(0, 1), tags, 'h').map((row) => row.name)).toEqual(['Parents', 'Home'])
    expect(tagTotals(entries.slice(0, 1), tags, NO_TAG).map((row) => row.name)).toEqual(['Parents', 'No tag'])
  })

  it('shows only the entries of the one picked', () => {
    const ids = (tag: string) => entriesTagged(entries, tag).map((item) => item.id)
    expect([ids(''), ids('c'), ids(NO_TAG), ids('h')]).toEqual([['1', '2', '3', '4'], ['2', '3'], ['4'], []])
  })

  it('takes a name of up to 40 characters', () => {
    expect([tagProblem(' '), tagProblem('a'.repeat(41)), tagProblem('a'.repeat(40))]).toEqual(['Enter a name.', 'Keep the tag to 40 characters or fewer.', ''])
  })
})

it('offers a tag only on what counts as spending', () => {
  expect(['Expense', 'Groceries', 'Card expense'].map((type) => [canHaveTag(type), visibleFields(type, 'pending').includes('tag')])).toEqual(Array(3).fill([true, true]))
  expect(['SIP', 'Salary', 'Transfer', 'Loan EMI', 'Card bill payment', 'Receivable', 'Refund'].filter((type) => canHaveTag(type) || visibleFields(type, 'pending').includes('tag'))).toEqual([])
})

describe('tags that are stored', () => {
  const db = new PGlite()
  const [asha, ravi] = ['1', '2'].map((digit) => [8, 4, 4, 4, 12].map((length) => digit.repeat(length)).join('-'))
  const as = (user: string) => db.exec(`reset role; select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`)
  const one = async <T = any>(sql: string): Promise<T> => Object.values((await db.query<Record<string, T>>(sql)).rows[0] ?? {})[0]
  const tag = (name: string) => one<string>(`insert into tags (name) values ('${name}') returning id`)
  const save = async (fields: object, id = crypto.randomUUID(), isNew = true) => {
    const row = { name: 'Fees', amount: 100, payment_method: 'bank', billing_date: '2027-02-10', due_date: '2027-02-10', ...fields }
    await db.query('select save_expense($1, $2, $3, null, null)', [id, isNew, JSON.stringify(row)])
    return id
  }
  const tagOf = (id: string) => one(`select tag_id from expenses where id = '${id}'`)
  const repeats = async () => (await db.query<{ on: string; tag_id: string | null }>(`select recurring_on::text as on, tag_id from expenses where recurring_rule_id is not null order by recurring_on`)).rows.map((row) => row.tag_id)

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
    await db.exec(readFileSync('supabase/migrations/20270121090000_expense_tags.sql', 'utf8'))
    await db.exec(`insert into auth.users values ('${asha}', 'a@x.y', '{"username":"asha"}'), ('${ravi}', 'r@x.y', '{"username":"ravi"}'); update account_approvals set approved = true;`)
  }, 60000)
  afterAll(() => db.close())
  beforeEach(async () => {
    await db.exec('reset role; delete from expenses; delete from recurring_rules; delete from tags;')
    await as(asha)
  })

  it('saves, changes, keeps and clears the tag of an entry, and gives it to Insights', async () => {
    const [child, parents] = [await tag('Child'), await tag('Parents')]
    const id = await save({ tag_id: child })
    expect(await tagOf(id)).toBe(child)
    expect((await one(`select category_spending('2027-02-01', '2027-02-28', '{}')`)).entries.map((entry: any) => entry.tag_id)).toEqual([child])
    await save({ tag_id: parents }, id, false)
    await save({ amount: 200 }, id, false)
    expect(await tagOf(id)).toBe(parents)
    await save({ tag_id: null }, id, false)
    expect(await tagOf(id)).toBeNull()
  })

  it('takes one tag of a name, in any case', async () => {
    await tag('Child')
    await expect(tag(' child ')).rejects.toThrow('tags_user_name')
    await expect(tag(' ')).rejects.toThrow()
  })

  it('keeps the entries and repeats of a deleted tag', async () => {
    const child = await tag('Child')
    const id = await save({ tag_id: child })
    await db.query(`select repeat_entry('expense', $1, null, '2027-02-11')`, [id])
    expect(await repeats()).toEqual([child, child])
    await db.exec(`delete from tags where id = '${child}'`)
    expect(await repeats()).toEqual([null, null])
    expect(await one('select tag_id from recurring_rules')).toBeNull()
  })

  it('adds no tag to an entry that an import brings back without one', async () => {
    const child = await tag('Child')
    const id = await save({ tag_id: child })
    await db.query(`select repeat_entry('expense', $1, null, '2027-02-11')`, [id])
    const addAgain = async () => {
      await db.exec(`reset role; create temp table kept as select * from expenses where recurring_on = '2027-03-10'; update kept set tag_id = null; delete from expenses where recurring_on = '2027-03-10'; insert into expenses select * from kept; drop table kept;`)
      return (await repeats()).at(-1)
    }
    expect(await addAgain()).toBe(child)
    await db.exec(`select set_config('ledger.importing', 'on', false)`)
    try { expect(await addAgain()).toBeNull() } finally { await db.exec(`select set_config('ledger.importing', '', false)`) }
  })

  it('gives a later tag to the next entries of a repeat, and leaves confirmed and earlier ones', async () => {
    const [child, parents] = [await tag('Child'), await tag('Parents')]
    const id = await save({})
    await db.query(`select repeat_entry('expense', $1, null, '2027-02-11')`, [id])
    await db.exec(`select add_recurring_entries('2027-03-11')`)
    expect(await repeats()).toEqual([null, null, null])
    const march = await one<string>(`select id from expenses where recurring_on = '2027-03-10'`)
    await save({ billing_date: '2027-03-10', due_date: '2027-03-10', tag_id: child }, march, false)
    expect(await repeats()).toEqual([null, child, child])
    await db.exec(`update expenses set to_confirm = false where recurring_on = '2027-04-10'`)
    await db.exec(`select add_recurring_entries('2027-04-11')`)
    await save({ billing_date: '2027-03-10', due_date: '2027-03-10', tag_id: parents }, march, false)
    expect(await repeats()).toEqual([null, parents, child, parents])
  })

  it('puts an entry back without a tag that was deleted since', async () => {
    const child = await tag('Child')
    await db.exec(`delete from tags`)
    expect(await tagOf(await save({ tag_id: child }))).toBeNull()
  })

  it('belongs to one person', async () => {
    const child = await tag('Child')
    const id = await save({ tag_id: child })
    await as(ravi)
    expect(await one('select count(*)::int from tags')).toBe(0)
    expect(await tagOf(await save({ tag_id: child }))).toBeNull()
    await db.exec(`update tags set name = 'Mine'; delete from tags;`)
    await tag('Child')
    await as(asha)
    expect([await one('select name from tags'), await tagOf(id)]).toEqual(['Child', child])
  })
})
