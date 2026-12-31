import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { INVESTED_NAMES } from '../src/domain/investments'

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
const ledger = (user: string, month = '2026-02') => one(user, `select family_ledger($1::date) as v`, [`${month}-01`])
const types = async (user: string, month?: string) => (await ledger(user, month)).entries.map((entry: any) => entry.type).sort()

let own: Record<string, string>

/** Links the two. The agreement is dated back, so that the months used here are after it. */
async function link(agreed = [asha, ravi]) {
  await as(asha, `select invite_family('ravi')`)
  await as(ravi, `select answer_family_invite($1, true)`, [(await one(ravi, 'select family_status() as v')).received[0].id])
  for (const user of agreed) await as(user, 'select agree_family_ledger()')
  for (const column of ['inviter_agreed_on', 'invitee_agreed_on']) await db.exec(`update family_links set ${column} = '2026-02-01' where ${column} is not null`)
}
const share = (user: string, column: string, item: string, balance = false) => id(user, `insert into family_shares (${column}, access, show_balance) values ('${item}', 'add', ${balance})`)
/** An expense, still to pay unless it was paid when it was added. */
const spend = (user: string, name: string, amount: number, day: string, extra: { account?: string; paid?: string; private?: boolean; notes?: string } = {}) =>
  one(user, `select save_expense(gen_random_uuid(), true, $1, $2, $3) as v`, [JSON.stringify({ name, amount, payment_method: 'bank', billing_date: day, due_date: day, account_id: extra.account ?? null, notes: extra.notes ?? null, family_private: extra.private ?? false }), extra.paid ? day : null, extra.paid ?? null]) as Promise<string>

beforeAll(async () => {
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema if not exists auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;`)
  const files = readdirSync('supabase/migrations').sort()
  for (const file of [...files, files[files.length - 1]]) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  await db.exec('alter table account_approvals alter approved set default true;')
}, 60000)
afterAll(() => db.close())

beforeEach(async () => {
  await db.exec(`select set_config('request.jwt.claim.sub', '', false); delete from auth.users;
    insert into auth.users values ('${asha}', 'a@x.y', '{"username":"asha","display_name":"Asha"}'), ('${ravi}', 'r@x.y', '{"username":"ravi","display_name":"Ravi"}'), ('${stranger}', 's@x.y', '{"username":"mallory"}');`)
  const account = (user: string, name: string) => id(user, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('${name}', 'bank', 1000, '2025-12-01')`)
  own = {
    bank: await account(asha, 'Joint bank'), secret: await account(asha, 'SECRET bank'), ravis: await account(ravi, 'Ravi bank'),
    card: await id(asha, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('Visa', 'X', 50000, 10, 28)`),
  }
})

describe('before both agree', () => {
  it('shows nothing of either, and says who has yet to agree', async () => {
    await link([asha])
    await spend(asha, 'Rent', 700, '2026-02-05')
    expect(await ledger(asha)).toEqual({ first: true, agreed: true, partnerAgreed: false })
    expect(await ledger(ravi)).toEqual({ first: false, agreed: false, partnerAgreed: true })
    await as(ravi, 'select agree_family_ledger()')
    expect(await types(ravi)).toEqual(['Rent'])
    expect(await ledger(stranger)).toBeNull()
  })

  it('shares bills only from the month a person agreed', async () => {
    await link()
    await spend(asha, 'Old bill', 10, '2026-01-31')
    await spend(asha, 'New bill', 10, '2026-02-01')
    expect(await types(ravi, '2026-01')).toEqual([])
    expect(await types(ravi)).toEqual(['New bill'])
  })
})

describe('what is shared', () => {
  beforeEach(() => link())

  it('is every bill, but not what was paid as it was added, or an investment', async () => {
    await spend(asha, 'Hospital', 400, '2026-02-05', { account: own.secret, notes: 'Scan' })
    await spend(asha, 'SECRET lunch', 50, '2026-02-05', { paid: own.secret })
    await spend(asha, 'Mutual fund', 500, '2026-02-05')
    const seen = await ledger(ravi)
    expect(seen.entries).toMatchObject([{ kind: 'expense', mine: false, byMe: false, type: 'Hospital', note: 'Scan', amount: '400.00', paid: '0.00', item: null, changeable: false }])
    // It stays once it is paid, and the account it is paid from is not named.
    await as(asha, `select record_expense_payment($1, 400, '2026-02-06', $2)`, [seen.entries[0].id, own.secret])
    const paid = await ledger(ravi)
    expect(paid.entries).toMatchObject([{ type: 'Hospital', paid: '400.00', item: null }])
    expect(paid.spent).toEqual([{ mine: false, type: 'Hospital', amount: '400.00' }])
    expect(JSON.stringify(paid)).not.toContain('SECRET')
    for (const hidden of [own.secret, own.bank, own.card]) expect(JSON.stringify(paid)).not.toContain(hidden)
  })

  it('is also what was marked paid by mistake as it was added, once that is taken back', async () => {
    const rent = await spend(asha, 'Rent', 700, '2026-02-05', { paid: own.secret })
    expect(await types(ravi)).toEqual([])
    await as(asha, 'delete from expense_payments where expense_id = $1', [rent])
    expect((await ledger(ravi)).entries).toMatchObject([{ type: 'Rent', amount: '700.00', paid: '0.00' }])
    // Like any bill, it stays once it is paid.
    await as(asha, `select record_expense_payment($1, 700, '2026-02-06', $2)`, [rent, own.secret])
    expect((await ledger(ravi)).entries).toMatchObject([{ type: 'Rent', paid: '700.00' }])
    // Marked private, it goes.
    await as(asha, 'update expenses set family_private = true where id = $1', [rent])
    expect(await types(ravi)).toEqual([])
  })

  it('is not what was taken back by mistake, once that is undone', async () => {
    const lunch = await spend(asha, 'SECRET lunch', 50, '2026-02-05', { paid: own.secret })
    await as(asha, 'delete from expense_payments where expense_id = $1', [lunch])
    await as(asha, 'update expenses set paid_when_added = true where id = $1', [lunch])
    await as(asha, `select record_expense_payment($1, 50, '2026-02-05', $2)`, [lunch, own.secret])
    expect(await types(ravi)).toEqual([])
    // Nor when only a part of what was paid is taken back.
    await as(asha, 'delete from expense_payments where expense_id = $1', [lunch])
    await as(asha, 'update expenses set paid_when_added = true where id = $1', [lunch])
    for (const day of ['05', '06']) await as(asha, `select record_expense_payment($1, 20, $2, $3)`, [lunch, `2026-02-${day}`, own.secret])
    await as(asha, `delete from expense_payments where expense_id = $1 and payment_date = '2026-02-06'`, [lunch])
    expect(await types(ravi)).toEqual([])
  })

  it('is everything on an account or card that is selected, of any month', async () => {
    await spend(asha, 'Lunch', 50, '2026-01-05', { paid: own.bank })
    await as(asha, `insert into income_entries (source, account_id, expected_amount, actual_amount, expected_date, actual_date, status) values ('Salary', '${own.bank}', 900, 900, '2026-01-02', '2026-01-02', 'received')`)
    await as(asha, `insert into account_transfers (from_account_id, to_account_id, amount, moved_on) values ('${own.bank}', '${own.secret}', 5, '2026-01-09')`)
    await as(asha, `insert into expenses (name, amount, payment_method, card_id, purchase_date, billing_date, due_date) values ('Shoes', 300, 'credit_card', '${own.card}', '2026-01-05', '2026-01-10', '2026-01-28')`)
    await as(asha, `select pay_card_bill(gen_random_uuid(), '${own.card}', 300, '2026-01-20', '${own.bank}')`)
    expect(await types(ravi, '2026-01')).toEqual([])
    await share(asha, 'account_id', own.bank)
    expect(await types(ravi, '2026-01')).toEqual(['Lunch', 'Other payment', 'Salary', 'Transfer'])
    // To its owner it is still the payment it is.
    expect((await ledger(asha, '2026-01')).entries.map((item: any) => item.kind)).toContain('card-pay')
    expect((await ledger(ravi, '2026-01')).entries.map((item: any) => item.kind)).not.toContain('card-pay')
    // The card itself is not shared, so paying it is what was spent.
    expect((await ledger(ravi, '2026-01')).spent.map((row: any) => row.type)).toEqual(['Lunch', 'Other payment'])
    await share(asha, 'card_id', own.card)
    expect(await types(ravi, '2026-01')).toEqual(['Card bill payment', 'Lunch', 'Salary', 'Shoes', 'Transfer'])
    expect((await ledger(ravi, '2026-01')).spent.map((row: any) => row.type)).toEqual(['Lunch', 'Shoes'])
    expect((await ledger(ravi, '2026-01')).accounts).toMatchObject([{ name: 'Joint bank', mine: false, balance: null, spent: '350.00', received: '900.00' }])
  })

  it('never names an account, card or loan that is not selected', async () => {
    const hiddenCard = await id(asha, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('SECRET card', 'SECRET', 50000, 10, 28)`)
    const loan = await one(asha, `select create_loan('SECRET loan', 'SECRET', '', 'home', 12000, 0, '2026-01-01', 12, 1000, '2026-02-05') as v`)
    await share(asha, 'account_id', own.bank)
    for (const [from, to] of [[own.bank, own.secret], [own.secret, own.bank]]) await as(asha, `insert into account_transfers (from_account_id, to_account_id, amount, moved_on, notes) values ('${from}', '${to}', 5, '2026-02-03', 'SECRET note')`)
    await as(asha, `insert into expenses (name, amount, payment_method, card_id, purchase_date, billing_date, due_date) values ('SECRET shoes', 300, 'credit_card', '${hiddenCard}', '2026-01-05', '2026-01-10', '2026-01-28')`)
    await as(asha, `select pay_card_bill(gen_random_uuid(), '${hiddenCard}', 300, '2026-02-04', '${own.bank}')`)
    await as(asha, `select record_installment_payment((select id from loan_installments where loan_id = $1 order by due_date limit 1), 1000, '2026-02-05', 'emi', $2)`, [loan, own.bank])
    await as(asha, `insert into receivables (person_name, amount_lent, date_lent, account_id) values ('SECRET friend', 20, '2026-02-06', $1)`, [own.bank])
    const seen = await ledger(ravi)
    expect(seen.entries.map((item: any) => [item.type, item.note]).sort()).toEqual([['Other payment', ''], ['Other payment', ''], ['Other payment', ''], ['Transfer', 'Into Joint bank'], ['Transfer', 'Out of Joint bank']])
    expect(seen.accounts).toMatchObject([{ spent: '1300.00' }])
    expect(JSON.stringify(seen)).not.toContain('SECRET')
    for (const hidden of [own.secret, hiddenCard, loan]) expect(JSON.stringify(seen)).not.toContain(hidden)
  })

  it('gives a balance only when that is switched on', async () => {
    const row = await share(asha, 'account_id', own.bank)
    const card = await share(asha, 'card_id', own.card)
    expect((await ledger(ravi)).cards).toMatchObject([{ owed: null }])
    await as(asha, `update family_shares set show_balance = true where id in ('${row}', '${card}')`)
    expect(await ledger(ravi)).toMatchObject({ accounts: [{ balance: '1000.00' }], cards: [{ owed: '0.00' }] })
  })

  it('counts a card purchase on the bill once it is confirmed, private or not', async () => {
    await share(asha, 'card_id', own.card, true)
    const rule = await id(asha, `insert into recurring_rules (kind, cadence, start_date, name, amount, card_id, payment_method, enabled) values ('expense', 'monthly', '2026-02-05', 'Netflix', 40, '${own.card}', 'credit_card', false)`)
    for (const [day, hidden] of [['2026-02-05', false], ['2026-02-06', true]] as const) await as(asha, `insert into expenses (name, amount, payment_method, card_id, purchase_date, billing_date, due_date, recurring_rule_id, recurring_on, to_confirm, family_private) values ('Netflix', 40, 'credit_card', $1, $2, '2026-02-08', '2026-02-28', $3, $2, true, $4)`, [own.card, day, rule, hidden])
    expect((await ledger(ravi)).cards).toMatchObject([{ owed: '0.00', purchases: [] }])
    expect((await ledger(ravi)).entries).toMatchObject([{ waiting: true }])
    await as(asha, 'update expenses set to_confirm = false')
    const [card] = (await ledger(ravi)).cards
    expect([card.owed, card.purchases.length]).toEqual(['80.00', 2])
  })

  it('never gives out the last 4 digits, and the id of an account or card only to its owner', async () => {
    const loan = await one(asha, `select create_loan('Home', 'Bank', '', 'home', 12000, 0, '2026-01-01', 12, 1000, '2026-01-05') as v`)
    await as(asha, `update financial_accounts set last_four = '9081'`)
    await as(asha, `update credit_cards set last_four = '9082'`)
    await as(asha, `update loans set last_four = '9083'`)
    for (const [column, item] of [['account_id', own.bank], ['card_id', own.card], ['loan_id', loan]]) await share(asha, column, item)
    await spend(asha, 'Rent', 700, '2026-02-05', { account: own.bank })
    const [hers, his] = [await ledger(asha), await ledger(ravi)]
    for (const seen of [hers, his]) expect(JSON.stringify(seen)).not.toMatch(/908[123]|lastFour/)
    for (const list of ['accounts', 'cards', 'loans']) expect([hers[list].length, his[list][0].own]).toEqual([1, null])
    expect([hers.accounts[0].own, hers.cards[0].own, hers.loans[0].own]).toEqual([own.bank, own.card, loan])
  })

  it('never says what is owed on a loan', async () => {
    const loan = await one(asha, `select create_loan('Home', 'Bank', '', 'home', 12000, 0, '2026-01-01', 12, 1000, '2026-01-05') as v`)
    expect(await types(ravi)).toEqual([])
    await share(asha, 'loan_id', loan)
    const seen = await ledger(ravi)
    expect(seen.entries).toMatchObject([{ kind: 'emi', type: 'Home EMI', amount: '1000.00', due: '2026-02-05' }])
    expect(seen.loans).toEqual([{ share: expect.any(String), mine: false, own: null, name: 'Home' }])
    expect(JSON.stringify(seen)).not.toMatch(/1[012]000\.00/)
  })

  it('is the same for both', async () => {
    await share(asha, 'account_id', own.bank, true)
    await share(ravi, 'account_id', own.ravis)
    await spend(asha, 'Rent', 700, '2026-02-05')
    await spend(ravi, 'Water', 30, '2026-02-07', { paid: own.ravis })
    const plain = (value: any) => JSON.parse(JSON.stringify(value, (key, item) => ['mine', 'own', 'byMe', 'first', 'agreed', 'partnerAgreed', 'changeable'].includes(key) ? undefined : item))
    expect(plain(await ledger(asha))).toEqual(plain(await ledger(ravi)))
    expect([(await ledger(asha)).first, (await ledger(ravi)).first]).toEqual([true, false])
  })

  it('opens no table to the other person', async () => {
    await share(asha, 'account_id', own.bank, true)
    await spend(asha, 'Rent', 700, '2026-02-05')
    for (const table of ['financial_accounts', 'expenses', 'expense_payments', 'credit_cards', 'family_shares', 'recurring_rules']) expect(await one(ravi, `select count(*)::int as v from ${table} where user_id <> '${ravi}'`), table).toBe(0)
    for (const call of [`family_members('${asha}')`, `family_expenses('${asha}')`]) await expect(as(ravi, `select * from ${call}`)).rejects.toThrow(/permission denied/)
  })
})

describe('a private bill', () => {
  beforeEach(() => link())

  it('is not shared, and neither are its repeats', async () => {
    const gift = await spend(asha, 'SECRET gift', 90, '2026-02-05', { private: true })
    expect(await types(ravi)).toEqual([])
    expect(await types(asha)).toEqual([])
    await as(asha, `select repeat_entry('expense', $1, null, '2026-02-05')`, [gift])
    await as(asha, `select add_recurring_entries('2026-02-05')`)
    expect(await one(asha, `select count(*)::int as v from expenses where name = 'SECRET gift'`)).toBeGreaterThan(1)
    expect(await types(ravi, '2026-03')).toEqual([])
    // Sharing one of them again shares only that one.
    await as(asha, 'update expenses set family_private = false where id = $1', [gift])
    expect(await types(ravi)).toEqual(['SECRET gift'])
    expect(await types(ravi, '2026-03')).toEqual([])
  })

  it('is only the entry that was marked, not the other months or new ones', async () => {
    const rent = await spend(asha, 'Rent', 700, '2026-02-05')
    const pay = await id(asha, `insert into income_entries (source, expected_amount, expected_date, status, account_id) values ('Salary', 900, '2026-02-01', 'expected', '${own.bank}')`)
    await share(asha, 'account_id', own.bank)
    await as(asha, `select repeat_entry('expense', $1, null, '2026-02-05')`, [rent])
    await as(asha, `select repeat_entry('income', $1, null, '2026-02-05')`, [pay])
    await as(asha, 'update expenses set family_private = true where id = $1', [rent])
    await as(asha, 'update income_entries set family_private = true where id = $1', [pay])
    await as(asha, `select add_recurring_entries('2026-03-05')`)
    expect(await types(ravi)).toEqual([])
    for (const month of ['2026-03', '2026-04']) expect(await types(ravi, month)).toEqual(['Rent', 'Salary'])
    await as(asha, 'update expenses set family_private = false where id = $1', [rent])
    expect(await types(ravi)).toEqual(['Rent'])
  })

  it('stays private when its rule is edited, which adds what waits again', async () => {
    const rent = await spend(asha, 'Rent', 700, '2026-02-05')
    await as(asha, `select repeat_entry('expense', $1, null, '2026-02-05')`, [rent])
    await as(asha, `select add_recurring_entries('2026-03-01')`)
    const march = await one(asha, `select id as v from expenses where due_date = '2026-03-05'`)
    await as(asha, 'update expenses set family_private = true where id = $1', [march])
    const rule = await one(asha, 'select id as v from recurring_rules')
    await as(asha, `select change_recurring($1, 800, 9, null, null, null, null, true, '2026-03-01')`, [rule])
    expect(await as(asha, `select due_date::text as due, amount::text, family_private as hidden from expenses where due_date > '2026-03-01' order by 1`)).toEqual([{ due: '2026-03-09', amount: '800.00', hidden: true }, { due: '2026-04-09', amount: '800.00', hidden: false }])
    expect([await types(ravi, '2026-03'), await types(ravi, '2026-04')]).toEqual([[], ['Rent']])
  })

  it('does not show even when it is paid from a shared account', async () => {
    await share(asha, 'account_id', own.bank)
    const gift = await spend(asha, 'SECRET gift', 90, '2026-02-05', { account: own.bank, private: true, notes: 'SECRET watch' })
    expect(await types(ravi)).toEqual([])
    await as(asha, `select record_expense_payment($1, 90, '2026-02-06', $2)`, [gift, own.bank])
    const seen = await ledger(ravi)
    expect(seen).toMatchObject({ entries: [], spent: [], accounts: [{ spent: '0.00' }] })
    expect(JSON.stringify(seen)).not.toMatch(/SECRET|90\.00/)
    await expect(as(ravi, 'select confirm_from_own($1, $2)', [gift, own.ravis])).rejects.toThrow('no longer change')
  })

  it('stays private when an entry typed by hand is taken as one of its repeats', async () => {
    const gift = await spend(asha, 'SECRET gift', 90, '2026-02-05', { private: true })
    await spend(asha, 'SECRET gift', 90, '2026-03-05')
    await as(asha, `select repeat_entry('expense', $1, null, '2026-02-05')`, [gift])
    await as(asha, `select add_recurring_entries('2026-03-05')`)
    expect(await as(asha, `select distinct family_private, recurring_rule_id is not null as repeats from expenses`)).toEqual([{ family_private: true, repeats: true }])
    expect(await as(asha, 'select family_private from recurring_rules')).toEqual([{ family_private: true }])
    for (const month of ['2026-02', '2026-03']) expect(await types(ravi, month)).toEqual([])
  })

  it('can be any kind of entry, on what is shared', async () => {
    await share(asha, 'account_id', own.bank)
    await share(asha, 'card_id', own.card)
    await as(asha, `insert into income_entries (source, account_id, expected_amount, actual_amount, expected_date, actual_date, status, family_private) values ('SECRET bonus', '${own.bank}', 77, 77, '2026-02-02', '2026-02-02', 'received', true)`)
    await as(asha, `insert into account_transfers (from_account_id, to_account_id, amount, moved_on, notes, family_private) values ('${own.bank}', '${own.secret}', 77, '2026-02-03', 'SECRET', true)`)
    await as(asha, `insert into receivables (person_name, amount_lent, date_lent, account_id, family_private) values ('SECRET friend', 77, '2026-02-06', '${own.bank}', true)`)
    for (const name of ['SECRET ring', 'SECRET box']) await as(asha, `insert into expenses (name, amount, payment_method, card_id, purchase_date, billing_date, due_date, family_private) values ('${name}', 77, 'credit_card', '${own.card}', '2026-02-05', '2026-02-10', '2026-02-28', true)`)
    const seen = await ledger(ravi)
    expect(seen).toMatchObject({ entries: [], spent: [], accounts: [{ spent: '0.00', received: '0.00' }] })
    // The bill of the card still counts them, as one sum.
    expect(seen.cards[0].purchases).toMatchObject([{ amount: '154.00', purchaseDate: '2026-02-10', billingDate: '2026-02-10' }])
    expect(JSON.stringify(seen)).not.toMatch(/SECRET|77\.00/)
  })

  it('can be an EMI, with its loan, or the payment of a card bill', async () => {
    const loan = await one(asha, `select create_loan('SECRET loan', 'Bank', '', 'home', 12000, 0, '2026-01-01', 12, 1000, '2026-01-05') as v`)
    await as(asha, `insert into expenses (name, amount, payment_method, card_id, purchase_date, billing_date, due_date) values ('Shoes', 300, 'credit_card', '${own.card}', '2026-01-05', '2026-01-10', '2026-01-28')`)
    await as(asha, `select pay_card_bill(gen_random_uuid(), '${own.card}', 300, '2026-02-04', '${own.bank}')`)
    const emi = await one(asha, `select id as v from loan_installments where due_date = '2026-02-05'`)
    await as(asha, `select record_installment_payment($1, 1000, '2026-02-05', 'emi', $2)`, [emi, own.bank])
    await as(asha, 'select set_family_everything(true)')
    expect(await types(ravi)).toEqual(['Card bill payment', 'SECRET loan EMI'])
    for (const table of ['loans', 'card_statement_payments']) await as(asha, `update ${table} set family_private = true`)
    const seen = await ledger(ravi)
    expect(seen).toMatchObject({ entries: [], loans: [], spent: [] })
    expect(seen.accounts.map((item: any) => item.spent)).toEqual(['0.00', '0.00'])
    expect(JSON.stringify(seen)).not.toMatch(/SECRET loan|1000\.00/)
    // The bill of the card is still settled by it, without the day it was paid.
    expect(seen.cards[0].payments).toEqual([{ amount: '300.00', on: '2026-02-28' }])
    const next = await one(asha, `select id as v from loan_installments where due_date = '2026-03-05'`)
    await expect(as(ravi, 'select confirm_from_own($1, $2)', [next, own.ravis])).rejects.toThrow('no longer change')
    expect(loan).toBeTruthy()
  })

  it('uses the same investment names as the app', async () => {
    expect((await db.query<{ v: string[] }>('select family_investment_names() as v')).rows[0].v).toEqual(INVESTED_NAMES)
  })
})

describe('what one can do to the other’s', () => {
  beforeEach(() => link())

  it('is not to put anything on their account or card', async () => {
    for (const row of [await share(asha, 'account_id', own.bank), await share(asha, 'card_id', own.card)])
      for (const income of [true, false]) await expect(as(ravi, `select add_family_entry($1, $2, 'Food', '', 5, '2026-02-10')`, [row, income])).rejects.toThrow('your own account')
    expect(await types(ravi)).toEqual([])
  })

  it('leaves earlier notes that one paid for the other as they are', async () => {
    const rent = await spend(asha, 'Rent', 700, '2026-02-05')
    await db.query(`insert into family_payments (user_id, owner_id, expense_id, amount, paid_on, notes) values ($1, $2, $3, 300, '2026-02-06', 'Half')`, [ravi, asha, rent])
    const seen = await ledger(asha)
    expect(seen.helped).toMatchObject([{ byMe: false, expense: rent, type: 'Rent', note: 'Half', amount: '300.00' }])
    expect(seen.spent).toEqual([{ mine: false, type: 'Rent', amount: '300.00' }])
    await expect(as(ravi, 'select confirm_from_own($1, $2)', [rent, own.ravis])).rejects.toThrow('already noted')
    await expect(as(stranger, 'select remove_family_payment($1)', [seen.helped[0].id])).rejects.toThrow('no longer remove')
    await as(asha, 'select remove_family_payment($1)', [seen.helped[0].id])
    expect((await ledger(ravi)).helped).toEqual([])
  })

  it('ends when either stops sharing', async () => {
    const row = await share(asha, 'account_id', own.bank)
    const rent = await spend(asha, 'Rent', 700, '2026-02-05')
    await as(ravi, 'select stop_family()')
    for (const user of [asha, ravi]) expect(await ledger(user)).toBeNull()
    await expect(as(ravi, `select add_family_entry($1, false, 'Food', '', 5, '2026-02-10')`, [row])).rejects.toThrow('no longer add')
    await expect(as(ravi, 'select confirm_from_own($1, $2)', [rent, own.ravis])).rejects.toThrow('no longer change')
  })
})

it('has no older way in that gives out more', async () => {
  await link()
  await share(asha, 'account_id', own.bank)
  const pot = await id(asha, `insert into savings_pots (name, target) values ('Trip', 5000)`)
  await share(asha, 'pot_id', pot)
  await spend(asha, 'SECRET gift', 90, '2026-02-05', { paid: own.bank, private: true })
  await expect(as(ravi, `select family_view('2026-02-01')`)).rejects.toThrow(/permission denied/)
  expect(await one(ravi, `select family_goals('2026-02-01') as v`)).toMatchObject([{ kind: 'pot', name: 'Trip' }])
  expect(await one(stranger, `select family_goals('2026-02-01') as v`)).toBeNull()
})

it('opens up accounts and cards chosen before, but not savings pots, once both agree', async () => {
  await link([])
  const pot = await id(asha, `insert into savings_pots (name, target) values ('Trip', 5000)`)
  for (const [column, item] of [['account_id', own.bank], ['pot_id', pot]]) await as(asha, `insert into family_shares (${column}, access, from_month, to_month) values ('${item}', 'view', '2026-02-01', '2026-02-01')`)
  await as(asha, 'select agree_family_ledger()')
  const kept = `select pot_id is not null as pot, access, from_month is null as every from family_shares order by 1`
  // Not before the other person has agreed as well.
  expect(await as(asha, kept)).toEqual([{ pot: false, access: 'view', every: false }, { pot: true, access: 'view', every: false }])
  await as(ravi, 'select agree_family_ledger()')
  expect(await as(asha, kept)).toEqual([{ pot: false, access: 'add', every: true }, { pot: true, access: 'view', every: false }])
  // Agreeing again changes nothing that was chosen since.
  await as(asha, `update family_shares set access = 'view' where pot_id is null`)
  for (const user of [ravi, asha]) await as(user, 'select agree_family_ledger()')
  expect(await as(asha, kept)).toMatchObject([{ access: 'view' }, { access: 'view' }])
})

it('lets an account be deleted by the sign-in service, which has no rights of its own on the ledger', async () => {
  await link()
  await share(asha, 'account_id', own.bank)
  const lunch = await spend(asha, 'Lunch', 50, '2026-02-05', { paid: own.bank })
  const bill = await spend(asha, 'Internet', 999, '2026-02-05', { account: own.bank })
  await as(asha, `select repeat_entry('expense', $1, null, '2026-02-05')`, [bill])
  await as(asha, `select add_recurring_entries('2026-03-31')`)
  await as(ravi, 'select confirm_from_own($1, $2)', [await one(asha, `select id as v from expenses where due_date = '2026-03-05'`), own.ravis])
  await db.exec(`do $$ begin create role sign_in_service nologin; exception when duplicate_object then null; end $$; grant usage on schema auth to sign_in_service; grant select, delete on auth.users to sign_in_service;`)
  // The one who confirmed goes first, and then the one whose entries they are.
  for (const user of [ravi, asha]) {
    await db.exec(`select set_config('request.jwt.claim.sub', '', false); set role sign_in_service;`)
    try {
      await db.query('delete from auth.users where id = $1', [user])
    } finally {
      await db.exec('reset role;')
    }
  }
  expect((await db.query('select 1 from expenses where id = $1 or user_id = $2', [lunch, asha])).rows).toEqual([])
})

describe('sharing everything', () => {
  const everything = (user: string, on = true) => as(user, 'select set_family_everything($1)', [on])
  beforeEach(() => link())

  it('shows every entry of any month, and names every account, card and loan', async () => {
    await spend(asha, 'Lunch', 50, '2026-01-05', { paid: own.secret })
    await spend(asha, 'Mutual fund', 500, '2026-01-06')
    await as(asha, `insert into expenses (name, amount, payment_method, card_id, purchase_date, billing_date, due_date) values ('Shoes', 300, 'credit_card', '${own.card}', '2026-01-05', '2026-01-10', '2026-01-28')`)
    await as(asha, `insert into income_entries (source, expected_amount, expected_date, status) values ('Salary', 900, '2026-01-02', 'expected')`)
    await as(asha, `insert into account_transfers (from_account_id, to_account_id, amount, moved_on) values ('${own.bank}', '${own.secret}', 5, '2026-01-09')`)
    await as(asha, `insert into receivables (person_name, amount_lent, date_lent, account_id) values ('Kiran', 20, '2026-01-06', '${own.bank}')`)
    expect(await types(ravi, '2026-01')).toEqual([])
    await everything(asha)
    // Added after the switch was turned on.
    const loan = await one(asha, `select create_loan('Home', 'Bank', '', 'home', 12000, 0, '2026-01-01', 12, 1000, '2026-01-05') as v`)
    expect(loan).toBeTruthy()
    expect(await types(ravi, '2026-01')).toEqual(['Home EMI', 'Lent', 'Lunch', 'Mutual fund', 'Salary', 'Shoes', 'Transfer'])
    const seen = await ledger(ravi, '2026-01')
    expect(seen.entries.find((item: any) => item.type === 'Lent').note).toBe('Kiran')
    expect(seen.accounts.map((item: any) => [item.name, item.balance])).toEqual([['Joint bank', null], ['SECRET bank', null]])
    expect([seen.cards.length, seen.loans.length]).toEqual([1, 1])
    expect(JSON.stringify(seen)).not.toMatch(/1[012]000\.00/)
    // It is only about one's own.
    await spend(ravi, 'Tea', 5, '2026-01-05', { paid: own.ravis })
    expect(await types(asha, '2026-01')).not.toContain('Tea')
    for (const [user, on] of [[asha, true], [ravi, false], [stranger, null]] as const) expect(await one(user, 'select my_family_everything() as v')).toBe(on)
    await expect(everything(stranger)).rejects.toThrow('no longer change')
  })

  it('leaves out what is private', async () => {
    await everything(asha)
    await spend(asha, 'SECRET gift', 90, '2026-02-05', { paid: own.bank, private: true })
    expect(await ledger(ravi)).toMatchObject({ entries: [], spent: [] })
  })

  it('goes back to what was chosen one by one when it is turned off', async () => {
    await share(asha, 'account_id', own.bank)
    await spend(asha, 'Lunch', 50, '2026-02-05', { paid: own.secret })
    await everything(asha)
    expect(await types(ravi)).toEqual(['Lunch'])
    await everything(asha, false)
    const seen = await ledger(ravi)
    expect(seen).toMatchObject({ entries: [], accounts: [{ name: 'Joint bank' }], cards: [] })
    expect(JSON.stringify(seen)).not.toContain('SECRET')
  })

  it('starts with the agreement, for both once both agreed, and ends with the link', async () => {
    await as(asha, 'select stop_family()')
    await as(asha, `select invite_family('ravi')`)
    await as(asha, 'select agree_family_ledger(true)')
    await as(ravi, `select answer_family_invite($1, true)`, [(await one(ravi, 'select family_status() as v')).received[0].id])
    expect(await one(asha, 'select count(*)::int as v from family_shares')).toBe(0)
    await as(ravi, 'select agree_family_ledger(false)')
    expect((await ledger(ravi)).accounts.map((item: any) => item.name)).toEqual(['Joint bank', 'SECRET bank'])
    // Agreeing again does not turn it on for someone who chose otherwise.
    await as(ravi, 'select agree_family_ledger(true)')
    expect(await one(ravi, 'select my_family_everything() as v')).toBe(false)
    await as(ravi, 'select stop_family()')
    expect(await one(asha, 'select count(*)::int as v from family_shares')).toBe(0)
    await link()
    expect(await one(asha, 'select my_family_everything() as v')).toBe(false)
  })
})

describe('accepting without sharing back', () => {
  beforeEach(async () => {
    await as(asha, `select invite_family('ravi')`)
    await as(asha, 'select agree_family_ledger(true)')
    await as(ravi, `select answer_family_invite($1, true)`, [(await one(ravi, 'select family_status() as v')).received[0].id])
    await as(ravi, 'select agree_family_ledger(false, false)')
    for (const column of ['inviter_agreed_on', 'invitee_agreed_on']) await db.exec(`update family_links set ${column} = '2026-02-01'`)
    await spend(ravi, 'HIDDEN bill', 700, '2026-02-05')
    await spend(ravi, 'HIDDEN snack', 5, '2026-02-05', { paid: own.ravis })
    await id(ravi, `insert into savings_pots (name, target) values ('HIDDEN pot', 5000)`)
    await spend(asha, 'Rent', 900, '2026-02-05')
  })
  const seen = async () => JSON.stringify([await ledger(asha), await one(asha, `select family_goals('2026-02-01') as v`), await one(asha, 'select family_plans() as v')])

  it('shows what the other person shares, and gives nothing in return', async () => {
    expect(await types(ravi)).toEqual(['Rent'])
    expect(await types(asha)).toEqual(['Rent'])
    expect(await seen()).not.toMatch(/HIDDEN|Ravi bank/)
    expect([await one(ravi, 'select my_family_bills() as v'), await one(ravi, 'select my_family_everything() as v')]).toEqual([false, false])
  })

  it('shares back only bills, or everything, once that is chosen', async () => {
    await as(ravi, 'select set_family_bills(true)')
    expect(await types(asha)).toEqual(['HIDDEN bill', 'Rent'])
    await as(ravi, 'select set_family_everything(true)')
    expect(await seen()).toMatch(/HIDDEN snack.*HIDDEN pot/)
    await as(ravi, 'select set_family_everything(false)')
    await as(ravi, 'select set_family_bills(false)')
    expect(await seen()).not.toMatch(/HIDDEN|Ravi bank/)
    await expect(as(stranger, 'select set_family_bills(true)')).rejects.toThrow('no longer change')
    expect(await one(stranger, 'select my_family_bills() as v')).toBeNull()
  })
})

describe('sharing everything with savings pots', () => {
  const everything = (on: boolean) => as(asha, 'select set_family_everything($1)', [on])
  const pot = (name: string) => id(asha, `insert into savings_pots (name, target) values ('${name}', 5000)`)
  const goals = async (user = ravi) => (await one(user, 'select family_goals(public.family_today()) as v')).map((goal: any) => [goal.name, goal.balance, goal.canAdd]).sort()
  beforeEach(async () => {
    await db.exec('grant execute on function public.family_today() to authenticated')
    await link()
  })

  it('shows each pot with what it holds, also ones added later', async () => {
    const trip = await pot('Trip')
    await as(asha, `select set_aside('${trip}', '${own.bank}', 300)`)
    expect(await goals()).toEqual([])
    await everything(true)
    await pot('Bike')
    expect(await goals()).toEqual([['Bike', '0.00', true], ['Trip', '300.00', true]])
    expect(await goals(stranger).catch(() => null)).toBeNull()
  })

  it('leaves a pot out once it is switched off, whatever is added after', async () => {
    const trip = await pot('Trip')
    await everything(true)
    await as(asha, `delete from family_shares where pot_id = '${trip}'`)
    await id(asha, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('New', 'bank', 1, '2025-12-01')`)
    await pot('Bike')
    expect((await goals()).map(([name]: string[]) => name)).toEqual(['Bike'])
  })

  it('goes back to the pots chosen one by one when it is turned off', async () => {
    const trip = await pot('Trip')
    await pot('SECRET')
    await share(asha, 'pot_id', trip)
    await everything(true)
    expect(await goals()).toHaveLength(2)
    await everything(false)
    await pot('SECRET too')
    expect((await goals()).map(([name]: string[]) => name)).toEqual(['Trip'])
  })

  it('starts when both have agreed', async () => {
    await as(asha, 'select stop_family()')
    await pot('Trip')
    await as(asha, `select invite_family('ravi')`)
    await as(asha, 'select agree_family_ledger(true)')
    await as(ravi, `select answer_family_invite($1, true)`, [(await one(ravi, 'select family_status() as v')).received[0].id])
    expect(await one(asha, 'select count(*)::int as v from family_shares')).toBe(0)
    await as(ravi, 'select agree_family_ledger(false)')
    expect((await goals()).map(([name]: string[]) => name)).toEqual(['Trip'])
  })

  it('shares no pots of someone who chose everything before it included them', async () => {
    await everything(true)
    // As the earlier version stored it.
    await db.exec('update family_links set inviter_shares_pots = false, invitee_shares_pots = false')
    await pot('SECRET')
    await id(asha, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('New', 'bank', 1, '2025-12-01')`)
    await db.exec(readFileSync('supabase/migrations/20270111090000_family_pots.sql', 'utf8'))
    expect(await goals()).toEqual([])
  })
})

describe('paying from one’s own account', () => {
  let bill: string
  let ravisCard: string
  const pay = (user: string, item: string, entry = bill) => as(user, 'select confirm_from_own($1, $2)', [entry, item])
  const undo = (user: string, entry = bill) => as(user, 'select undo_confirm_from_own($1)', [entry])
  const rows = (user: string, name = 'Internet', month = '2026-03') => as(user, `select e.amount::text, e.payment_method as how, e.account_id, e.card_id, e.to_confirm, (select sum(p.amount)::text from expense_payments p where p.expense_id = e.id) as paid from expenses e where e.name = $1 and to_char(coalesce(e.recurring_on, e.purchase_date, e.billing_date), 'YYYY-MM') = $2`, [name, month])
  const whole = (table = 'expenses', entry = bill) => as(asha, `select * from ${table} where id = $1`, [entry]).then((found) => found.map(({ updated_at: _changed, ...rest }) => rest))
  const waitingIncome = async () => {
    await id(asha, `insert into recurring_rules (kind, cadence, start_date, day_of_month, name, amount, account_id) values ('income', 'monthly', '2026-03-05', 5, 'Rent in', 500, '${own.bank}')`)
    await as(asha, `select add_recurring_entries('2026-03-31')`)
    return one(asha, `select id as v from income_entries where expected_date = '2026-03-05'`) as Promise<string>
  }

  beforeEach(async () => {
    await link()
    const first = await spend(asha, 'Internet', 999, '2026-02-05', { account: own.secret, notes: 'Fibre' })
    await as(asha, `select repeat_entry('expense', $1, null, '2026-02-05')`, [first])
    await as(asha, `select add_recurring_entries('2026-03-31')`)
    bill = await one(asha, `select id as v from expenses where name = 'Internet' and due_date = '2026-03-05'`)
    ravisCard = await id(ravi, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('Amex', 'Y', 50000, 10, 28)`)
  })

  it('moves a repeating bill to the ledger of whoever paid, for that time only', async () => {
    const before = await whole()
    await pay(ravi, own.ravis)
    expect(await rows(asha)).toEqual([])
    expect(await rows(ravi)).toEqual([{ amount: '999.00', how: 'bank', account_id: own.ravis, card_id: null, to_confirm: false, paid: '999.00' }])
    for (const user of [asha, ravi]) expect((await ledger(user, '2026-03')).entries).toMatchObject([{ type: 'Internet', note: 'Fibre', mine: user === ravi, byMe: user === ravi, paid: '999.00' }])
    // It is not added again, and next month is Asha's as before.
    await as(asha, `select add_recurring_entries('2026-03-31')`)
    expect(await rows(asha)).toEqual([])
    expect((await ledger(ravi, '2026-04')).entries).toMatchObject([{ type: 'Internet', mine: false, waiting: true }])
    await undo(ravi)
    expect(await rows(ravi)).toEqual([])
    expect(await whole()).toEqual(before)
  })

  it('takes only an account or card of one’s own, also when the other one is shared', async () => {
    const shared = [await share(asha, 'account_id', own.bank), await share(asha, 'card_id', own.card)]
    for (const item of [own.bank, own.secret, own.card, ...shared]) await expect(pay(ravi, item)).rejects.toThrow('of your own')
    await expect(pay(asha, own.ravis)).rejects.toThrow('of your own')
    await as(ravi, 'update financial_accounts set enabled = false')
    await expect(pay(ravi, own.ravis)).rejects.toThrow('of your own')
  })

  it('can be a card', async () => {
    await pay(ravi, ravisCard)
    expect(await rows(ravi)).toMatchObject([{ how: 'credit_card', card_id: ravisCard, account_id: null, to_confirm: false, paid: null }])
    expect((await ledger(asha, '2026-03')).entries).toMatchObject([{ type: 'Internet', onCard: true, on: '2026-03-05', mine: false }])
  })

  it('works for any bill that is still to pay, and for what is left of one', async () => {
    const rent = await spend(asha, 'Rent', 700, '2026-02-05', { account: own.secret })
    const before = await whole('expenses', rent)
    await pay(ravi, own.ravis, rent)
    expect([await rows(asha, 'Rent', '2026-02'), await rows(ravi, 'Rent', '2026-02')]).toMatchObject([[], [{ amount: '700.00', paid: '700.00', account_id: own.ravis }]])
    await expect(pay(ravi, own.ravis, rent)).rejects.toThrow('no longer change')
    await undo(ravi, rent)
    expect(await whole('expenses', rent)).toEqual(before)
    // Asha pays a part, and Ravi the rest.
    await as(asha, `select record_expense_payment($1, 200, '2026-02-05', $2)`, [rent, own.secret])
    await pay(ravi, own.ravis, rent)
    expect([await rows(asha, 'Rent', '2026-02'), await rows(ravi, 'Rent', '2026-02')]).toMatchObject([[{ amount: '200.00', paid: '200.00' }], [{ amount: '500.00', paid: '500.00' }]])
    await as(ravi, `delete from expenses where name = 'Rent'`)
    expect(await rows(asha, 'Rent', '2026-02')).toMatchObject([{ amount: '700.00', paid: '200.00' }])
    // One's own bill is paid in the usual way.
    await expect(pay(asha, own.bank, rent)).rejects.toThrow('no longer change')
  })

  it('works for the EMI of a shared loan, which stays with the loan', async () => {
    const loan = await one(asha, `select create_loan('Home', 'Bank', '', 'home', 12000, 0, '2026-01-01', 12, 1000, '2026-01-05') as v`)
    const emi = await one(asha, `select id as v from loan_installments where due_date = '2026-02-05'`)
    await expect(pay(ravi, own.ravis, emi)).rejects.toThrow('no longer change')
    await share(asha, 'loan_id', loan)
    await pay(ravi, own.ravis, emi)
    expect(await rows(ravi, 'Home EMI', '2026-02')).toMatchObject([{ amount: '1000.00', paid: '1000.00', account_id: own.ravis }])
    const seen = await ledger(asha)
    expect(seen.entries.filter((item: any) => item.type === 'Home EMI')).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'emi', mine: true, paid: '1000.00' }), expect.objectContaining({ kind: 'expense', mine: false, paid: '1000.00' })]))
    // It counts once.
    expect(seen.spent).toEqual([{ mine: false, type: 'Home EMI', amount: '1000.00' }])
    expect(await one(asha, 'select count(*)::int as v from loan_installment_payments')).toBe(0)
    await expect(pay(ravi, own.ravis, emi)).rejects.toThrow('already confirmed')
    await undo(ravi, emi)
    expect((await ledger(asha)).entries.filter((item: any) => item.type === 'Home EMI')).toMatchObject([{ kind: 'emi', paid: '0.00' }])
  })

  it('works for income that reached the other person', async () => {
    const income = await waitingIncome()
    await expect(pay(ravi, own.ravis, income)).rejects.toThrow('no longer change')
    await share(asha, 'account_id', own.bank)
    const before = await whole('income_entries', income)
    await expect(pay(ravi, ravisCard, income)).rejects.toThrow('no longer change')
    await pay(ravi, own.ravis, income)
    expect(await as(ravi, 'select source, status, account_id, actual_amount::text as amount, actual_date::text as day from income_entries')).toEqual([{ source: 'Rent in', status: 'received', account_id: own.ravis, amount: '500.00', day: '2026-03-05' }])
    // It stays in Family, although Ravi's account is not selected.
    expect((await ledger(asha, '2026-03')).entries.find((item: any) => item.income)).toMatchObject({ type: 'Rent in', mine: false, item: null })
    await as(ravi, 'delete from income_entries')
    expect(await whole('income_entries', income)).toEqual(before)
  })

  it('goes back to its owner when whoever paid deletes it, but not once they stopped sharing', async () => {
    const before = await whole()
    await pay(ravi, own.ravis)
    await as(ravi, `delete from expenses where name = 'Internet'`)
    expect(await whole()).toEqual(before)
    await pay(ravi, own.ravis)
    await as(asha, 'select stop_family()')
    await expect(undo(ravi)).rejects.toThrow('no longer change')
    await as(ravi, `delete from expenses where name = 'Internet'`)
    expect(await rows(asha)).toEqual([])
  })

  it('stays with its owner when they paid from another account or card, and can be undone', async () => {
    const before = await whole()
    for (const item of [own.bank, own.card]) {
      await pay(asha, item)
      expect(await rows(asha)).toMatchObject([item === own.card ? { how: 'credit_card', card_id: own.card, account_id: null, to_confirm: false } : { account_id: own.bank, paid: '999.00' }])
      // It was a bill, so it stays in Family although the card is not selected.
      expect((await ledger(ravi, '2026-03')).entries).toMatchObject([{ type: 'Internet' }])
      await expect(undo(ravi)).rejects.toThrow('no longer change')
      await undo(asha)
      expect(await whole()).toEqual(before)
    }
  })

  it('works for someone who shares with nobody', async () => {
    await as(asha, 'select stop_family()')
    await pay(asha, own.bank)
    await undo(asha)
    await pay(asha, own.card)
    expect(await rows(asha)).toMatchObject([{ card_id: own.card }])
    await expect(pay(ravi, own.ravis)).rejects.toThrow('no longer change')
  })

  it('is refused for a private bill, an investment, a card EMI, a paid one and a stranger', async () => {
    const theirs = await id(stranger, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('X', 'bank', 1, '2025-12-01')`)
    await expect(pay(stranger, theirs)).rejects.toThrow('no longer change')
    await as(asha, 'update expenses set family_private = true where id = $1', [bill])
    await expect(pay(ravi, own.ravis)).rejects.toThrow('no longer change')
    await as(asha, 'update expenses set family_private = false where id = $1', [bill])
    await as(asha, `select record_expense_payment($1, 999, '2026-03-05', $2)`, [bill, own.secret])
    for (const [user, item] of [[ravi, own.ravis], [asha, own.bank]]) await expect(pay(user, item)).rejects.toThrow('already confirmed')
    await share(asha, 'card_id', own.card)
    const emi = await id(asha, `insert into recurring_rules (kind, cadence, start_date, end_date, day_of_month, name, amount, card_id, payment_method, emi_left, emi_months) values ('expense', 'monthly', '2026-03-05', '2026-05-05', 5, 'Phone', 100, '${own.card}', 'credit_card', 300, 3)`)
    await as(asha, `select add_recurring_entries('2026-03-31')`)
    const phone = await one(asha, `select id as v from expenses where recurring_rule_id = '${emi}' limit 1`)
    for (const [user, item] of [[ravi, own.ravis], [asha, own.bank]]) await expect(pay(user, item, phone)).rejects.toThrow('card EMI')
    const holding = await id(asha, `insert into investments (name, kind) values ('Fund', 'sip')`)
    await share(asha, 'account_id', own.bank)
    const fund = await id(asha, `insert into expenses (name, amount, payment_method, account_id, billing_date, due_date, investment_id) values ('Mutual fund', 500, 'bank', '${own.bank}', '2026-03-05', '2026-03-05', '${holding}')`)
    await expect(pay(ravi, own.ravis, fund)).rejects.toThrow('by its owner')
  })

  it('does not show an entry that was not shared when its owner paid it another way', async () => {
    // An investment is only shared by what it is paid from.
    await id(asha, `insert into recurring_rules (kind, cadence, start_date, day_of_month, name, amount, account_id, payment_method) values ('expense', 'monthly', '2026-03-05', 5, 'Mutual fund', 500, '${own.secret}', 'bank')`)
    await as(asha, `select add_recurring_entries('2026-03-31')`)
    const fund = await one(asha, `select id as v from expenses where name = 'Mutual fund' and due_date = '2026-03-05'`)
    await pay(asha, own.bank, fund)
    expect(await types(ravi, '2026-03')).toEqual(['Internet'])
    await undo(asha, fund)
    expect(await one(asha, 'select account_id as v from expenses where id = $1', [fund])).toBe(own.secret)
  })

  it('does not show what one person saw to the next one they share with', async () => {
    await as(asha, `update expenses set name = 'Crypto' where id = $1`, [bill])
    await as(asha, 'select stop_family()')
    await pay(asha, own.card)
    await link()
    expect(await types(ravi, '2026-03')).toEqual([])
  })

  it('does not stay shared because everything was shared when it was paid', async () => {
    await as(asha, 'select set_family_everything(true)')
    await as(asha, `update expenses set name = 'Crypto' where id = $1`, [bill])
    await pay(asha, own.card)
    expect(await types(ravi, '2026-03')).toEqual(['Crypto'])
    await as(asha, 'select set_family_everything(false)')
    expect(await types(ravi, '2026-03')).toEqual([])
  })

  it('does not stay shared from an earlier link with the same person', async () => {
    await pay(asha, own.card)
    expect(await types(ravi, '2026-03')).toEqual(['Internet'])
    await as(asha, 'select stop_family()')
    await link()
    expect(await types(ravi, '2026-03')).toEqual([])
  })

  it('can be taken back by its owner, also once they stopped sharing', async () => {
    const before = await whole()
    const taken = () => one(ravi, `select id as v from expenses where name = 'Internet'`)
    for (const stop of [false, true]) {
      await pay(ravi, own.ravis)
      const entry = await taken()
      expect((await ledger(asha, '2026-03')).taken).toEqual([entry])
      expect((await ledger(ravi, '2026-03')).taken).toEqual([])
      if (stop) await as(ravi, 'select stop_family()')
      for (const user of [ravi, stranger]) await expect(as(user, 'select take_back_entry($1)', [entry])).rejects.toThrow('no longer change')
      await as(asha, 'select take_back_entry($1)', [entry])
      expect(await whole()).toEqual(before)
      // What Ravi paid stays in his own ledger, and deleting it there gives nothing back a second time.
      expect(await taken()).toBe(entry)
      await as(ravi, 'delete from expenses')
      expect(await whole()).toEqual(before)
    }
  })

  it('cannot be hidden from its owner by whoever paid', async () => {
    await pay(ravi, own.ravis)
    await expect(as(ravi, 'update expenses set family_private = true')).rejects.toThrow('from the other person')
    expect(await types(asha, '2026-03')).toEqual(['Internet'])
    await as(ravi, 'select stop_family()')
    await as(ravi, 'update expenses set family_private = true')
  })

  it('cannot be hidden by making it a repeat of something private, which does not open that up either', async () => {
    await pay(ravi, own.ravis)
    const rule = await id(ravi, `insert into recurring_rules (kind, cadence, start_date, day_of_month, name, amount, notes, payment_method, family_private) values ('expense', 'monthly', '2026-03-05', 5, 'Internet', 999, 'Fibre', 'bank', true)`)
    await as(ravi, `select add_recurring_entries('2026-04-30')`)
    await as(ravi, `update expenses set recurring_rule_id = $1, recurring_on = '2026-03-05' where card_id is null and not to_confirm`, [rule])
    expect(await as(ravi, 'select family_private from recurring_rules')).toEqual([{ family_private: true }])
    expect(await types(asha, '2026-03')).toEqual(['Internet'])
  })

  it('keeps what it was for its owner when whoever paid makes it repeat and confirms it again', async () => {
    const before = await whole()
    await pay(ravi, own.ravis)
    const entry = await one(ravi, `select id as v from expenses where name = 'Internet'`)
    await as(ravi, `select repeat_entry('expense', $1, null, '2026-03-05')`, [entry])
    await as(ravi, 'delete from expense_payments where expense_id = $1', [entry])
    await as(ravi, 'update expenses set to_confirm = true where id = $1', [entry])
    await as(ravi, 'select confirm_from_own($1, $2)', [entry, ravisCard]).catch(() => undefined)
    await as(asha, 'select take_back_entry($1)', [entry])
    expect(await whole()).toEqual(before)
  })

  it('is refused for an account that is not approved, in its own ledger too', async () => {
    await pay(asha, own.bank)
    await db.exec(`update account_approvals set approved = false where user_id = '${asha}'`)
    await expect(undo(asha)).rejects.toThrow('not approved')
    await expect(pay(asha, own.bank)).rejects.toThrow('not approved')
    expect(await one(asha, 'select my_family_everything() as v')).toBeNull()
    await expect(as(asha, 'select set_family_everything(true)')).rejects.toThrow('not approved')
  })

  it('opens no table of its own', async () => {
    await pay(ravi, own.ravis)
    for (const user of [asha, ravi]) await expect(as(user, 'select * from family_confirms')).rejects.toThrow(/permission denied/)
  })
})

describe('Coming up', () => {
  const plan = (user: string, note: string, extra: { private?: boolean } = {}) => id(user, `insert into planned_expenses (note, month, day, category, amount, family_private) values ('${note}', '2026-03-01', 7, 'Travel', 800, ${extra.private ?? false})`)
  const seen = async (user: string) => ((await one(user, 'select family_plans() as v')) as { note: string }[]).map((item) => item.note)
  const list = (user: string) => as(user, 'select id, note, month::text, day, category, amount::text, put_off, created_at from planned_expenses order by note')
  const take = (user: string, item: string, entry: string, account: string | null, card: string | null = null) => as(user, 'select add_family_plan($1, $2, $3, $4, $5)', [item, entry, JSON.stringify({ name: 'Travel', amount: 750, payment_method: card ? 'credit_card' : 'bank', billing_date: '2026-03-07', due_date: '2026-03-07', notes: 'Goa trip', account_id: account, card_id: card }), account ? '2026-03-07' : null, account])
  const NEW = '77777777-7777-4777-8777-777777777777'
  beforeEach(() => link())

  it('is shared with everything, or on its own, but not what is private', async () => {
    await plan(asha, 'Goa trip')
    await plan(asha, 'SECRET party', { private: true })
    expect(await seen(ravi)).toEqual([])
    await as(asha, 'select set_family_plans(true)')
    for (const [user, items] of [[ravi, ['Goa trip']], [asha, []], [stranger, []]] as const) expect(await seen(user)).toEqual(items)
    expect([await one(asha, 'select my_family_plans() as v'), await one(ravi, 'select my_family_plans() as v'), await one(stranger, 'select my_family_plans() as v')]).toEqual([true, false, null])
    await as(asha, 'select set_family_plans(false)')
    await as(asha, 'select set_family_everything(true)')
    expect(await seen(ravi)).toEqual(['Goa trip'])
    await expect(as(stranger, 'select set_family_plans(true)')).rejects.toThrow('no longer change')
    // The table itself stays closed, and so does everything once they stop.
    expect(await as(ravi, 'select * from planned_expenses')).toEqual([])
    await as(ravi, 'select stop_family()')
    expect(await seen(ravi)).toEqual([])
  })

  it('can be added by the other person to their own ledger, from their own account, and goes back when they delete it', async () => {
    const trip = await plan(asha, 'Goa trip')
    await expect(take(ravi, trip, NEW, own.ravis)).rejects.toThrow('Planned expense not found')
    await as(asha, 'select set_family_plans(true)')
    const before = await list(asha)
    for (const [account, card] of [[own.bank, null], [null, own.card]]) await expect(take(ravi, trip, NEW, account, card)).rejects.toThrow(/foreign key/)
    // Trying again adds nothing.
    for (let turn = 0; turn < 2; turn += 1) await take(ravi, trip, NEW, own.ravis)
    expect(await list(asha)).toEqual([])
    expect(await as(ravi, 'select e.id, e.amount::text, p.account_id from expenses e join expense_payments p on p.expense_id = e.id')).toEqual([{ id: NEW, amount: '750.00', account_id: own.ravis }])
    expect(await types(asha, '2026-03')).toEqual(['Travel'])
    await as(ravi, 'delete from expenses where id = $1', [NEW])
    expect(await list(asha)).toEqual(before)
  })

  it('cannot be hidden from its owner when it is added', async () => {
    await as(asha, 'select set_family_plans(true)')
    const trip = await plan(asha, 'Goa trip')
    await as(ravi, 'select add_family_plan($1, $2, $3, null, null)', [trip, NEW, JSON.stringify({ name: 'Travel', amount: 750, payment_method: 'bank', billing_date: '2026-03-07', due_date: '2026-03-07', family_private: true })])
    expect(await types(asha, '2026-03')).toEqual(['Travel'])
  })

  it('cannot be used to reach an entry of someone else, a private item, or past a blocked account', async () => {
    await as(asha, 'select set_family_plans(true)')
    const secret = await plan(asha, 'SECRET party', { private: true })
    await expect(take(ravi, secret, NEW, own.ravis)).rejects.toThrow('Planned expense not found')
    const trip = await plan(asha, 'Goa trip')
    const rent = await spend(asha, 'Rent', 700, '2026-02-05')
    await expect(take(ravi, trip, rent, own.ravis)).rejects.toThrow('Planned expense not found')
    await expect(take(stranger, trip, NEW, null)).rejects.toThrow('Planned expense not found')
    await db.exec(`update account_approvals set approved = false where user_id = '${ravi}'`)
    await expect(take(ravi, trip, NEW, own.ravis)).rejects.toThrow('not approved')
    expect(await seen(ravi)).toEqual([])
  })
})
