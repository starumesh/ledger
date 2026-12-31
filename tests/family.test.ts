import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const [asha, ravi, stranger] = ['1', '2', '3'].map((digit) => `${digit.repeat(8)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(12)}`)
const db = new PGlite()

async function as<T = Record<string, unknown>>(user: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(`select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`)
  try {
    return (await db.query<T>(sql, params)).rows
  } finally {
    await db.exec('reset role;')
  }
}
const one = async (user: string, sql: string, params: unknown[] = []) => (await as<{ v: any }>(user, sql, params))[0]?.v
const id = (user: string, sql: string) => one(user, `${sql} returning id as v`) as Promise<string>
const status = (user: string) => one(user, 'select family_status() as v')
/** What family_view works out for someone. Only the database itself can ask for it. Clients get its savings pots from family_goals. */
const viewed = async (user: string, month: string) => {
  await db.exec(`select set_config('request.jwt.claim.sub', '${user}', false)`)
  return (await db.query<{ v: any }>('select family_view($1::date) as v', [`${month}-01`])).rows[0].v
}
const view = async (user: string, month: string) => (await viewed(user, month))?.items
const only = async (user: string, month: string) => { const items = await view(user, month); expect(items).toHaveLength(1); return items[0] }
const add = (user: string, share: string, extra: { income?: boolean; type?: string; amount?: number; on?: string; note?: string } = {}) =>
  as(user, 'select add_family_entry($1, $2, $3, $4, $5, $6::date)', [share, extra.income ?? false, extra.type ?? 'Groceries', extra.note ?? '', extra.amount ?? 100, extra.on ?? '2026-02-10'])

/** Asha's records. Everything in them that is not shared has the word SECRET in it. */
let own: Record<string, string>

beforeAll(async () => {
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema if not exists auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
  `)
  for (const file of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  // Running it twice is harmless.
  await db.exec(readFileSync('supabase/migrations/20261230090000_family_view.sql', 'utf8'))
  // That brings back two functions that the approval file changes, so it has to follow.
  for (const file of ['20261231090000_account_approval.sql', '20270107090000_entered_card_bills.sql', '20270108090000_account_types_and_transfers.sql', '20270109090000_family_ledger.sql', '20270110090000_family_everything.sql']) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  // New accounts here are approved. tests/approval.test.ts covers the ones that are not.
  await db.exec('alter table account_approvals alter approved set default true;')
}, 60000)
afterAll(() => db.close())

async function link() {
  await as(asha, `select invite_family('ravi')`)
  await as(ravi, `select answer_family_invite($1, true)`, [(await status(ravi)).received[0].id])
}
const share = (user: string, column: string, item: string, extra = '') => id(user, `insert into family_shares (${column}${extra ? `, ${extra.split('=')[0]}` : ''}) values ('${item}'${extra ? `, ${extra.split('=')[1]}` : ''})`)

beforeEach(async () => {
  await db.exec(`
    select set_config('request.jwt.claim.sub', '', false);
    delete from auth.users;
    insert into auth.users values ('${asha}', 'a@x.y', '{"username":"asha","display_name":"Asha"}'), ('${ravi}', 'r@x.y', '{"username":"ravi","display_name":"Ravi"}'), ('${stranger}', 's@x.y', '{"username":"mallory"}');
  `)
  const bank = await id(asha, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('Joint bank', 'bank', 1000, '2025-12-01')`)
  const secretBank = await id(asha, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('SECRET bank', 'bank', 9000, '2025-12-01')`)
  const card = await id(asha, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('Family card', 'X', 50000, 10, 28)`)
  const secretCard = await id(asha, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('SECRET card', 'X', 50000, 10, 28)`)
  const loan = await one(asha, `select create_loan('Home', 'SECRET lender', 'SECRET number', 'home', 12000, 0, '2026-01-01', 12, 1000, '2026-01-05') as v`)
  const pot = await id(asha, `insert into savings_pots (name, target) values ('Trip', 5000)`)
  const secretPot = await id(asha, `insert into savings_pots (name, target) values ('SECRET pot', 5000)`)
  const rent = await id(asha, `insert into recurring_rules (kind, cadence, start_date, name, amount, account_id, payment_method, added_through) values ('expense', 'monthly', '2026-01-05', 'Rent', 700, '${secretBank}', 'bank', '2026-12-31')`)
  own = { bank, secretBank, card, secretCard, loan, pot, secretPot, rent }
  const spend = async (name: string, amount: number, day: string, account = bank, extra = '') => {
    const expense = await id(asha, `insert into expenses (name, amount, payment_method, billing_date, due_date, account_id, person_name${extra && ', recurring_rule_id, recurring_on'}) values ('${name}', ${amount}, 'bank', '${day}', '${day}', '${account}', 'SECRET person'${extra && `, '${extra}', '${day}'`})`)
    await as(asha, `select record_expense_payment('${expense}', ${amount}, '${day}', '${account}')`)
  }
  await spend('SECRET january', 100, '2026-01-31')
  await spend('Food', 200, '2026-02-01')
  await spend('Fuel', 50, '2026-03-31')
  await spend('SECRET spend', 5, '2026-02-02', secretBank)
  await spend('Rent', 700, '2026-02-05', secretBank, rent)
  const buy = (name: string, amount: number, bought: string, bill: string, due: string, on = card) => as(asha, `insert into expenses (name, amount, payment_method, card_id, purchase_date, billing_date, due_date) values ('${name}', ${amount}, 'credit_card', '${on}', '${bought}', '${bill}', '${due}')`)
  await buy('SECRET old', 900, '2026-01-20', '2026-02-10', '2026-02-28')
  await buy('Shoes', 300, '2026-02-05', '2026-02-10', '2026-02-28')
  await buy('Books', 40, '2026-02-15', '2026-03-10', '2026-03-28')
  await buy('SECRET buy', 77, '2026-02-15', '2026-03-10', '2026-03-28', secretCard)
  await as(asha, `with s as (insert into card_statements (card_id, statement_date, due_date, total_due, minimum_due) values ('${secretCard}', '2026-02-20', '2026-02-20', 77, 0) returning id) select 1 from s`)
  await as(asha, `select record_card_payment((select id from card_statements), 77, '2026-02-20', '${bank}')`)
  await as(asha, `select record_installment_payment((select id from loan_installments where due_date = '2026-02-05'), 1000, '2026-02-05', 'emi', '${bank}')`)
  await as(asha, `select set_aside('${pot}', '${secretBank}', 1500)`)
  await as(asha, `select set_aside('${secretPot}', '${secretBank}', 333)`)
  await as(asha, `insert into investments (kind, name, invested, current_value, pot_id) values ('fd', 'SECRET fd', 400, 500, '${pot}')`)
})

describe('inviting', () => {
  it('shares nothing until the other person accepts', async () => {
    await as(asha, `select invite_family('  RAVI ')`)
    await share(asha, 'account_id', own.bank)
    expect((await status(ravi)).received).toMatchObject([{ name: 'Asha', username: 'asha' }])
    for (const user of [asha, ravi, stranger]) expect(await viewed(user, '2026-02')).toBeNull()
    expect((await status(asha)).partner).toBeNull()
    await as(ravi, `select answer_family_invite($1, true)`, [(await status(ravi)).received[0].id])
    expect((await status(asha)).partner).toEqual({ name: 'Ravi', username: 'ravi' })
    expect((await status(ravi)).partner).toEqual({ name: 'Asha', username: 'asha' })
    // Something ticked before the link existed is not shared by it.
    expect(await view(ravi, '2026-02')).toEqual([])
  })

  it('looks the same for a username that exists, does not exist, or said no', async () => {
    const shape = async () => { const { sent, ...rest } = await status(asha); return { ...rest, sent: { ...sent, id: typeof sent.id, username: '' } } }
    await as(asha, `select invite_family('nobody_here')`)
    const missing = await shape()
    await as(asha, `select cancel_family_invite($1)`, [(await status(asha)).sent.id])
    await as(asha, `select invite_family('ravi')`)
    expect(await shape()).toEqual(missing)
    await as(ravi, `select answer_family_invite($1, false)`, [(await status(ravi)).received[0].id])
    expect(await shape()).toEqual(missing)
    expect((await status(ravi)).received).toEqual([])
    for (const table of ['family_links', 'family_payments']) await expect(as(asha, `select * from ${table}`)).rejects.toThrow(/permission denied/)
  })

  it('lets only the invited person answer, once, and only while it is open', async () => {
    await as(asha, `select invite_family('ravi')`)
    const invite = (await status(asha)).sent.id
    for (const user of [asha, stranger]) await expect(as(user, `select answer_family_invite($1, true)`, [invite])).rejects.toThrow('no longer open')
    await as(stranger, `select cancel_family_invite($1)`, [invite])
    expect((await status(ravi)).received).toHaveLength(1)
    await as(asha, `select cancel_family_invite($1)`, [invite])
    await expect(as(ravi, `select answer_family_invite($1, true)`, [invite])).rejects.toThrow('no longer open')
    await as(asha, `select invite_family('ravi')`)
    await db.exec(`update family_links set created_at = now() - interval '31 days'`)
    expect((await status(ravi)).received).toEqual([])
    expect((await status(asha)).sent).toBeNull()
  })

  it('is for two people only', async () => {
    await link()
    await as(stranger, `select invite_family('ravi')`)
    await expect(as(ravi, `select answer_family_invite($1, true)`, [(await status(ravi)).received[0].id])).rejects.toThrow('already sharing')
    await expect(as(asha, `select invite_family('mallory')`)).rejects.toThrow('already sharing')
    await expect(as(stranger, `select invite_family('mallory')`)).rejects.toThrow('invite yourself')
    await expect(as(stranger, `select invite_family('asha')`)).rejects.toThrow('earlier invite')
  })
})

describe('what the other person can read', () => {
  beforeEach(link)

  it('gives out nothing by default, and never opens the tables themselves', async () => {
    expect(await view(ravi, '2026-02')).toEqual([])
    await share(asha, 'account_id', own.bank, `access='add'`)
    for (const table of ['financial_accounts', 'expenses', 'expense_payments', 'credit_cards', 'loans', 'savings_pots', 'pot_moves', 'family_shares', 'recurring_rules', 'expenses_v']) {
      expect(await one(ravi, `select count(*)::int as v from ${table}`), table).toBe(0)
    }
    expect(await one(ravi, 'select count(*)::int as v from profiles')).toBe(1)
    expect(await viewed(stranger, '2026-02')).toBeNull()
  })

  it('names only the shared items, whatever is shared', async () => {
    for (const [column, item] of [['account_id', own.bank], ['card_id', own.card], ['loan_id', own.loan], ['pot_id', own.pot], ['rule_id', own.rent]]) {
      await as(asha, `insert into family_shares (${column}, from_month, access, show_balance) values ('${item}', '2026-02-01', 'add', ${column !== 'loan_id'})`)
    }
    const seen = await view(ravi, '2026-02')
    expect(seen.map((item: any) => item.name).sort()).toEqual(['Family card', 'Home', 'Joint bank', 'Rent', 'Trip'])
    const text = JSON.stringify(seen)
    expect(text).not.toContain('SECRET')
    for (const hidden of [own.secretBank, own.secretCard, own.secretPot, own.bank, own.card]) expect(text).not.toContain(hidden)
  })

  it('keeps to the chosen months, on both edges', async () => {
    const row = await share(asha, 'account_id', own.bank)
    const types = async (month: string) => (await view(ravi, month)).flatMap((item: any) => item.entries.map((entry: any) => entry.type))
    expect(await types('2026-01')).toEqual(['SECRET january'])
    await as(asha, `update family_shares set from_month = '2026-02-01' where id = '${row}'`)
    expect(await view(ravi, '2026-01')).toEqual([])
    expect((await types('2026-02')).sort()).toEqual(['Food', 'Other payment', 'Other payment'])
    expect(await types('2026-03')).toEqual(['Fuel'])
    await as(asha, `update family_shares set to_month = '2026-02-01' where id = '${row}'`)
    expect(await view(ravi, '2026-03')).toEqual([])
    expect(await types('2026-02')).toHaveLength(3)
  })

  it('hides a balance unless it is shared, and then it is the same figure the owner has', async () => {
    const row = await share(asha, 'account_id', own.bank)
    expect((await only(ravi, '2026-02')).balance).toBeNull()
    await as(asha, `update family_shares set show_balance = true, from_month = '2026-02-01' where id = '${row}'`)
    await as(asha, `insert into statement_uploads (account_id, month, spent, received) values ('${own.bank}', '2026-02-01', 1300, 60)`)
    await as(asha, `insert into account_transfers (from_account_id, to_account_id, amount, moved_on, notes) values ('${own.bank}', '${own.secretBank}', 10, '2026-02-20', 'SECRET move')`)
    await as(asha, `update financial_accounts set enabled = false where id = '${own.secretBank}'`)
    for (const month of ['2026-02', '2026-03']) {
      const end = month === '2026-02' ? '2026-02-28' : '2026-03-31'
      expect((await only(ravi, month)).balance).toBe(await one(asha, `select cash_position_base('${end}')::text as v`))
    }
    // Opening, less what was spent, less what only the statement shows as spent, plus what only it shows as received.
    // The transfer explains part of what the statement shows as spent.
    expect((await only(ravi, '2026-02')).balance).toBe((1000 - 100 - 200 - 77 - 1000 - 23 + 60).toFixed(2))
    const moved = (await only(ravi, '2026-02')).entries.find((entry: any) => entry.type === 'Transfer')
    expect(moved).toMatchObject({ note: '', amount: '10.00', income: false, covered: true, removable: false })
    expect(JSON.stringify(await view(ravi, '2026-02'))).not.toContain('SECRET')
  })

  it('does not give away a bill that reaches back before the shared months', async () => {
    const row = await share(asha, 'card_id', own.card, `from_month='2026-02-01'`)
    const february = await only(ravi, '2026-02')
    expect(february.billHidden).toBe(true)
    expect(february.purchases.map((item: any) => item.type)).toEqual(['Books', 'Shoes'])
    expect((await only(ravi, '2026-03')).billHidden).toBe(false)
    // It stays hidden when there is nothing earlier, so that this says nothing either way.
    await as(asha, `delete from expenses where name = 'SECRET old'`)
    expect((await only(ravi, '2026-02')).billHidden).toBe(true)
    await as(asha, `update family_shares set from_month = null where id = '${row}'`)
    expect((await only(ravi, '2026-02')).billHidden).toBe(false)
  })

  it('shows what is owed on a card and saved only when asked to, and never what is owed on a loan', async () => {
    const loan = await share(asha, 'loan_id', own.loan)
    const card = await share(asha, 'card_id', own.card)
    const pot = await share(asha, 'pot_id', own.pot)
    const month = new Date().toISOString().slice(0, 7)
    const balances = async () => Object.fromEntries((await view(ravi, month)).map((item: any) => [item.kind, item.balance]))
    expect(await balances()).toEqual({ loan: null, card: null, pot: null })
    await as(asha, `update family_shares set show_balance = true where id in ('${card}', '${pot}')`)
    await expect(as(asha, `update family_shares set show_balance = true where id = '${loan}'`)).rejects.toThrow(/family_shares_loan_private/)
    expect(await balances()).toEqual({ loan: null, card: '1240.00', pot: '2000.00' })
    expect(await one(asha, `select loan_outstanding('${own.loan}', current_date)::text as v`)).toBe('11000.00')
  })

  it('names a card or loan on a shared account only when that is shared too', async () => {
    await share(asha, 'account_id', own.bank)
    await share(asha, 'loan_id', own.loan)
    const account = (await view(ravi, '2026-02')).find((item: any) => item.kind === 'account')
    expect(account.entries.map((entry: any) => entry.type).sort()).toEqual(['Food', 'Home EMI', 'Other payment'])
  })

  it('shows both people the same thing', async () => {
    await share(asha, 'account_id', own.bank, `from_month='2026-02-01'`)
    const plain = (item: any) => ({ ...item, mine: null, canAdd: null })
    expect(plain(await only(asha, '2026-02'))).toEqual(plain(await only(ravi, '2026-02')))
    expect(await view(asha, '2026-01')).toEqual([])
  })
})

describe('sharing settings', () => {
  beforeEach(link)

  it('lets nobody share, change or remove what belongs to someone else', async () => {
    await expect(share(ravi, 'account_id', own.bank)).rejects.toThrow(/foreign key/)
    const row = await share(asha, 'account_id', own.bank)
    for (const change of [`update family_shares set access = 'add', show_balance = true`, 'delete from family_shares']) {
      expect(await as(ravi, `${change} where id = '${row}' returning id`)).toEqual([])
    }
    // A row made out in someone else's name becomes the maker's own, and then fails because the item is not theirs.
    await expect(as(ravi, `insert into family_shares (user_id, card_id) values ('${asha}', '${own.card}')`)).rejects.toThrow(/foreign key/)
  })

  it('takes effect straight away when something is no longer shared', async () => {
    const row = await share(asha, 'account_id', own.bank, `access='add'`)
    expect(await view(ravi, '2026-02')).toHaveLength(1)
    await as(asha, `delete from family_shares where id = '${row}'`)
    expect(await view(ravi, '2026-02')).toEqual([])
    await expect(add(ravi, row)).rejects.toThrow('no longer add')
  })

  it.each([['the owner', asha], ['the partner', ravi]])('stops everything when %s leaves, and each keeps their own ledger', async (_, leaver) => {
    const row = await share(asha, 'account_id', own.bank, `access='add'`)
    await add(ravi, row)
    const before = await one(asha, 'select count(*)::int as v from expenses')
    await as(leaver, 'select stop_family()')
    for (const user of [asha, ravi]) {
      expect(await viewed(user, '2026-02')).toBeNull()
      expect((await status(user)).partner).toBeNull()
    }
    await expect(add(ravi, row)).rejects.toThrow('no longer add')
    expect(await one(asha, 'select count(*)::int as v from expenses')).toBe(before)
    // Joining again starts with nothing shared.
    await link()
    expect(await view(ravi, '2026-02')).toEqual([])
  })
})

describe('adding to a shared item', () => {
  beforeEach(link)

  it('needs add access, a date in the shared months, and a real amount', async () => {
    const row = await share(asha, 'account_id', own.bank)
    await expect(add(ravi, row)).rejects.toThrow('no longer add')
    await as(asha, `update family_shares set access = 'add', from_month = '2026-02-01', to_month = '2026-02-01'`)
    await expect(add(stranger, row)).rejects.toThrow('no longer add')
    await expect(add(asha, row)).rejects.toThrow('no longer add')
    for (const on of ['2026-01-31', '2026-03-01']) await expect(add(ravi, row, { on })).rejects.toThrow('outside the months')
    await expect(add(ravi, row, { on: '2999-01-01' })).rejects.toThrow('up to today')
    for (const amount of [0, -5, 0.001]) await expect(add(ravi, row, { amount })).rejects.toThrow('must be positive')
    await expect(add(ravi, row, { type: ' ' })).rejects.toThrow('what this is for')
    await add(ravi, row, { on: '2026-02-28' })
  })

  it('puts account and card entries in the owner\'s ledger, marked with who added them', async () => {
    const bank = await share(asha, 'account_id', own.bank, `access='add'`)
    const card = await share(asha, 'card_id', own.card, `access='add'`)
    const before = Number(await one(asha, `select cash_position_base('2026-02-28')::text as v`))
    await add(ravi, bank, { amount: 60, note: 'Milk' })
    await add(ravi, bank, { amount: 25, income: true, type: 'Refund' })
    await add(ravi, card, { amount: 90, type: 'Shopping', on: '2026-02-11' })
    expect(Number(await one(asha, `select cash_position_base('2026-02-28')::text as v`))).toBe(before - 35)
    expect(await as(asha, `select name, amount::text, billing_date::text as bill, due_date::text as due, added_by_name as by from expenses where added_by is not null order by amount`)).toEqual([
      { name: 'Groceries', amount: '60.00', bill: '2026-02-10', due: '2026-02-10', by: 'Ravi' }, { name: 'Shopping', amount: '90.00', bill: '2026-03-10', due: '2026-03-28', by: 'Ravi' }])
    // Nothing of it counts in the other person's own ledger.
    expect(await one(ravi, 'select (select count(*) from expenses) + (select count(*) from income_entries) + (select count(*) from expense_payments) as v')).toBe(0)
    const entry = (await view(ravi, '2026-02')).find((item: any) => item.kind === 'account').entries.find((item: any) => item.note === 'Milk')
    expect(entry).toMatchObject({ addedBy: 'Ravi', removable: true })
    await as(ravi, 'select remove_family_entry($1)', [entry.removeId])
    expect(await one(asha, `select count(*)::int as v from expenses where notes = 'Milk'`)).toBe(0)
  })

  it('lets a person take back only what they added, while they can still add', async () => {
    const row = await share(asha, 'account_id', own.bank, `access='add'`)
    const food = await one(asha, `select id as v from expenses where name = 'Food'`)
    await expect(as(ravi, 'select remove_family_entry($1)', [food])).rejects.toThrow('no longer remove')
    await add(ravi, row)
    const added = await one(asha, `select id as v from expenses where added_by is not null`)
    await expect(as(stranger, 'select remove_family_entry($1)', [added])).rejects.toThrow('no longer remove')
    await as(asha, `update family_shares set access = 'view'`)
    await expect(as(ravi, 'select remove_family_entry($1)', [added])).rejects.toThrow('no longer remove')
  })

  it('shows a bill that does not come every month only in the months it is due', async () => {
    const rule = await id(asha, `insert into recurring_rules (kind, cadence, start_date, name, notes, amount, account_id, payment_method, added_through) values ('expense', 'yearly', '2026-02-20', 'Insurance', 'Term plan', 9000, '${own.bank}', 'bank', '2026-12-31')`)
    await as(asha, `insert into expenses (name, amount, payment_method, billing_date, due_date, account_id, recurring_rule_id, recurring_on) values ('Insurance', 9000, 'bank', '2026-02-20', '2026-02-20', '${own.bank}', '${rule}', '2026-02-20')`)
    await share(asha, 'rule_id', rule, "from_month='2026-01-01'")
    expect(await only(ravi, '2026-02')).toMatchObject({ name: 'Term plan', dues: [{ dueDate: '2026-02-20', amount: '9000.00', paid: '0.00', settled: false }], payments: [] })
    for (const month of ['2026-01', '2026-03']) expect(await only(ravi, month)).toMatchObject({ dues: [], payments: [] })
  })

  it('only notes who paid towards a loan, bill or goal, and changes neither ledger', async () => {
    const month = new Date().toISOString().slice(0, 7)
    const report = () => one(asha, `select month_report('2026-02-01') as v`)
    const before = await report()
    for (const [column, item] of [['loan_id', own.loan], ['rule_id', own.rent], ['pot_id', own.pot]]) {
      await as(asha, `insert into family_shares (${column}, access, show_balance) values ('${item}', 'add', ${column !== 'loan_id'})`)
    }
    for (const item of await view(ravi, month)) await add(ravi, item.share, { amount: 250, on: `${month}-01`, note: 'Half' })
    expect(await report()).toEqual(before)
    for (const user of [asha, ravi]) expect((await view(user, month)).map((item: any) => item.fromPartner[0].amount)).toEqual(['250.00', '250.00', '250.00'])
    expect((await view(ravi, month)).find((item: any) => item.kind === 'pot').balance).toBe('2250.00')
    // Either of the two can remove a note: who wrote it, or whose item it is.
    const notes = (await view(asha, month)).map((item: any) => item.fromPartner[0].id)
    await expect(as(stranger, 'select remove_family_entry($1)', [notes[0]])).rejects.toThrow('no longer remove')
    await as(asha, 'select remove_family_entry($1)', [notes[0]])
    await as(ravi, 'select remove_family_entry($1)', [notes[1]])
  })

  it('still makes every row a person adds directly their own', async () => {
    await as(ravi, `insert into people (user_id, name) values ('${asha}', 'Spoof')`)
    expect(await one(ravi, `select count(*)::int as v from people`)).toBe(1)
    expect(await one(asha, `select count(*)::int as v from people`)).toBe(0)
  })
})

it('has no way in for someone who is not signed in, and keeps its helpers to itself', async () => {
  const functions = (await db.query<{ name: string; anon: boolean; user: boolean }>(`
    select proname as name, has_function_privilege('anon', oid, 'execute') as anon, has_function_privilege('authenticated', oid, 'execute') as user
    from pg_proc where pronamespace = 'public'::regnamespace and proname ~ 'family'`)).rows
  expect(functions.filter((item) => item.anon)).toEqual([])
  expect(functions.filter((item) => item.user).map((item) => item.name).sort()).toEqual(['add_family_entry', 'agree_family_ledger', 'answer_family_invite', 'cancel_family_invite', 'change_family_entry', 'confirm_family_entry', 'family_goals', 'family_ledger', 'family_status', 'invite_family', 'my_family_everything', 'pay_family_bill', 'remove_family_entry', 'remove_family_payment', 'set_family_everything', 'stop_family', 'undo_family_confirm'])
})
