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

  it('never says what is owed on a loan', async () => {
    const loan = await one(asha, `select create_loan('Home', 'Bank', '', 'home', 12000, 0, '2026-01-01', 12, 1000, '2026-01-05') as v`)
    expect(await types(ravi)).toEqual([])
    await share(asha, 'loan_id', loan)
    const seen = await ledger(ravi)
    expect(seen.entries).toMatchObject([{ kind: 'emi', type: 'Home EMI', amount: '1000.00', due: '2026-02-05' }])
    expect(seen.loans).toEqual([{ share: expect.any(String), mine: false, name: 'Home', lastFour: null }])
    expect(JSON.stringify(seen)).not.toMatch(/1[012]000\.00/)
  })

  it('is the same for both', async () => {
    await share(asha, 'account_id', own.bank, true)
    await share(ravi, 'account_id', own.ravis)
    await spend(asha, 'Rent', 700, '2026-02-05')
    await spend(ravi, 'Water', 30, '2026-02-07', { paid: own.ravis })
    const plain = (value: any) => JSON.parse(JSON.stringify(value, (key, item) => ['mine', 'byMe', 'first', 'agreed', 'partnerAgreed', 'changeable'].includes(key) ? undefined : item))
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
    await as(asha, 'update expenses set family_private = false where id = $1', [gift])
    expect(await types(ravi)).toEqual(['SECRET gift'])
    expect(await types(ravi, '2026-03')).toEqual(['SECRET gift'])
    // Marking any one of them hides them all.
    await as(asha, `update expenses set family_private = true where id = (select id from expenses where name = 'SECRET gift' order by due_date desc limit 1)`)
    expect(await types(ravi)).toEqual([])
  })

  it('does not show even when it is paid from a shared account', async () => {
    await share(asha, 'account_id', own.bank)
    const gift = await spend(asha, 'SECRET gift', 90, '2026-02-05', { account: own.bank, private: true, notes: 'SECRET watch' })
    expect(await types(ravi)).toEqual([])
    await as(asha, `select record_expense_payment($1, 90, '2026-02-06', $2)`, [gift, own.bank])
    const seen = await ledger(ravi)
    expect(seen).toMatchObject({ entries: [], spent: [], accounts: [{ spent: '0.00' }] })
    expect(JSON.stringify(seen)).not.toMatch(/SECRET|90\.00/)
    await expect(as(ravi, `select pay_family_bill($1, 10, '2026-02-07', '')`, [gift])).rejects.toThrow('no longer shared')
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

  it('uses the same investment names as the app', async () => {
    expect((await db.query<{ v: string[] }>('select family_investment_names() as v')).rows[0].v).toEqual(INVESTED_NAMES)
  })
})

describe('what one can do to the other’s', () => {
  beforeEach(() => link())

  it('is to add, and to change or take back only what they added', async () => {
    const row = await share(asha, 'account_id', own.bank)
    await as(ravi, `select add_family_entry($1, false, 'Groceries', 'Milk', 60, '2026-02-10')`, [row])
    const [entry] = (await ledger(ravi)).entries
    expect(entry).toMatchObject({ type: 'Groceries', mine: false, byMe: true, changeable: true, item: row })
    expect((await ledger(asha)).entries[0]).toMatchObject({ mine: true, byMe: false, changeable: false })
    await as(ravi, `select change_family_entry($1, 'Food', 'Lunch', 75, '2026-02-11')`, [entry.id])
    expect((await ledger(ravi)).entries).toMatchObject([{ type: 'Food', note: 'Lunch', amount: '75.00', on: '2026-02-11', byMe: true }])
    const ashas = await spend(asha, 'Fuel', 20, '2026-02-12', { paid: own.bank })
    for (const user of [ravi, stranger]) await expect(as(user, `select change_family_entry($1, 'X', '', 1, '2026-02-11')`, [ashas])).rejects.toThrow('no longer change')
    // A change that is refused leaves the entry as it was.
    const again = (await ledger(ravi)).entries.find((item: any) => item.byMe).id
    await expect(as(ravi, `select change_family_entry($1, 'Food', '', 1, '2999-01-01')`, [again])).rejects.toThrow('up to today')
    expect((await ledger(ravi)).entries.find((item: any) => item.byMe)).toMatchObject({ amount: '75.00' })
  })

  it('is to note that they paid a bill, which changes neither ledger', async () => {
    const rent = await spend(asha, 'Rent', 700, '2026-02-05')
    const report = () => one(asha, `select month_report('2026-02-01') as v`)
    const before = await report()
    await as(ravi, `select pay_family_bill($1, 300, '2026-02-06', 'Half')`, [rent])
    expect(await report()).toEqual(before)
    const seen = await ledger(asha)
    expect(seen.helped).toMatchObject([{ byMe: false, expense: rent, type: 'Rent', note: 'Half', amount: '300.00' }])
    expect(seen.spent).toEqual([{ mine: false, type: 'Rent', amount: '300.00' }])
    await expect(as(asha, `select pay_family_bill($1, 300, '2026-02-06', '')`, [rent])).rejects.toThrow('no longer shared')
    await expect(as(stranger, `select pay_family_bill($1, 300, '2026-02-06', '')`, [rent])).rejects.toThrow('no longer shared')
    await expect(as(stranger, 'select remove_family_payment($1)', [seen.helped[0].id])).rejects.toThrow('no longer remove')
    await as(asha, 'select remove_family_payment($1)', [seen.helped[0].id])
    expect((await ledger(ravi)).helped).toEqual([])
  })

  describe('is to confirm what repeats', () => {
    const later = (table: string) => as(asha, `select id, user_id, to_confirm, confirmed_by from ${table} order by 1`)
    const repeat = async (extra: { account?: string; private?: boolean } = {}) => {
      const first = await spend(asha, 'Internet', 999, '2026-02-05', extra)
      await as(asha, `select repeat_entry('expense', $1, null, '2026-02-05')`, [first])
      await as(asha, `select add_recurring_entries('2026-03-31')`)
      return one(asha, `select id as v from expenses where name = 'Internet' and due_date = '2026-03-05'`) as Promise<string>
    }

    it('in the ledger of its owner, on its own day and from its own account, and to undo that', async () => {
      const bill = await repeat({ account: own.secret })
      expect((await ledger(ravi, '2026-03')).entries).toMatchObject([{ id: bill, waiting: true, paid: '0.00' }])
      await as(ravi, 'select confirm_family_entry($1)', [bill])
      expect(await as(asha, `select account_id, amount::text, payment_date::text as day, user_id from expense_payments where expense_id = $1`, [bill])).toEqual([{ account_id: own.secret, amount: '999.00', day: '2026-03-05', user_id: asha }])
      expect(await one(ravi, 'select count(*)::int as v from expense_payments')).toBe(0)
      // The account is not shared, so it is still not named.
      const seen = JSON.stringify(await ledger(ravi, '2026-03'))
      expect(seen).not.toContain('SECRET')
      expect(seen).not.toContain(own.secret)
      await expect(as(ravi, 'select confirm_family_entry($1)', [bill])).rejects.toThrow('already confirmed')
      await as(ravi, 'select undo_family_confirm($1)', [bill])
      expect((await ledger(asha, '2026-03')).entries).toMatchObject([{ id: bill, waiting: true, paid: '0.00' }])
      await expect(as(ravi, 'select undo_family_confirm($1)', [bill])).rejects.toThrow('no longer change')
    })

    it('for income and card purchases on what is shared, and not on anything else', async () => {
      const rule = (kind: string, column: string, item: string, name: string) => id(asha, `insert into recurring_rules (kind, cadence, start_date, day_of_month, name, amount, ${column}${kind === 'expense' ? ', payment_method' : ''}) values ('${kind}', 'monthly', '2026-03-05', 5, '${name}', 500, '${item}'${kind === 'expense' ? `, 'credit_card'` : ''})`)
      await rule('income', 'account_id', own.bank, 'Rent in')
      await rule('expense', 'card_id', own.card, 'Music')
      await as(asha, `select add_recurring_entries('2026-03-31')`)
      const pay = await one(asha, `select id as v from income_entries where expected_date = '2026-03-05'`)
      const music = await one(asha, `select id as v from expenses where purchase_date = '2026-03-05'`)
      for (const item of [pay, music]) await expect(as(ravi, 'select confirm_family_entry($1)', [item])).rejects.toThrow('no longer change')
      await share(asha, 'account_id', own.bank)
      await share(asha, 'card_id', own.card)
      for (const item of [pay, music]) await as(ravi, 'select confirm_family_entry($1)', [item])
      expect(await as(asha, `select status, actual_amount::text as amount, actual_date::text as day from income_entries where id = $1`, [pay])).toEqual([{ status: 'received', amount: '500.00', day: '2026-03-05' }])
      expect((await ledger(ravi, '2026-03')).entries.map((item: any) => [item.type, item.waiting && item.paid === '0.00'])).toEqual(expect.arrayContaining([['Music', false], ['Rent in', false]]))
      for (const item of [pay, music]) await as(ravi, 'select undo_family_confirm($1)', [item])
      expect(await as(asha, `select status, actual_amount from income_entries where id = $1`, [pay])).toEqual([{ status: 'expected', actual_amount: null }])
      expect((await later('expenses')).find((row) => row.id === music)).toMatchObject({ to_confirm: true, confirmed_by: null })
    })

    it('but not a private one, one of their own, or as a stranger', async () => {
      const hidden = await repeat({ account: own.bank, private: true })
      await share(asha, 'account_id', own.bank)
      await expect(as(ravi, 'select confirm_family_entry($1)', [hidden])).rejects.toThrow('no longer change')
      await as(asha, 'update expenses set family_private = false where id = $1', [hidden])
      for (const user of [asha, stranger]) await expect(as(user, 'select confirm_family_entry($1)', [hidden])).rejects.toThrow('no longer change')
      await as(ravi, 'select confirm_family_entry($1)', [hidden])
    })

    it('and does not let them undo what its owner confirmed', async () => {
      const bill = await repeat({ account: own.bank })
      await as(ravi, 'select confirm_family_entry($1)', [bill])
      // The owner takes it back, and then confirms it.
      await as(asha, 'delete from expense_payments where expense_id = $1', [bill])
      await as(asha, `select record_expense_payment($1, 999, '2026-03-05', $2)`, [bill, own.bank])
      await expect(as(ravi, 'select undo_family_confirm($1)', [bill])).rejects.toThrow('no longer change')
    })

    it.each([
      ['paid more and took the first payment back', [`update expenses set amount = 1500 where id = $1`, `select record_expense_payment($1, 501, '2026-03-06', (select account_id from expenses where id = $1))`, `delete from expense_payments where expense_id = $1 and amount = 999`]],
      ['changed the day of the payment', [`update expense_payments set payment_date = '2026-03-04' where expense_id = $1`]],
      ['changed the amount', [`update expenses set amount = 1500 where id = $1`]],
    ])('and not once its owner has %s', async (_what, changes) => {
      const bill = await repeat({ account: own.bank })
      await as(ravi, 'select confirm_family_entry($1)', [bill])
      for (const change of changes) await as(asha, change, [bill])
      await expect(as(ravi, 'select undo_family_confirm($1)', [bill])).rejects.toThrow('no longer change')
      expect(await one(asha, 'select count(*)::int as v from expense_payments where expense_id = $1', [bill])).toBe(1)
    })

    it('and asks its owner when there is no account to take it from', async () => {
      const bill = await repeat()
      await expect(as(ravi, 'select confirm_family_entry($1)', [bill])).rejects.toThrow('has no account')
      await as(asha, 'update financial_accounts set enabled = false where id = $1', [own.secret])
      await as(ravi, 'select confirm_family_entry($1)', [bill])
      expect(await one(asha, 'select account_id as v from expense_payments where expense_id = $1', [bill])).toBe(own.bank)
    })
  })

  it('ends when either stops sharing', async () => {
    const row = await share(asha, 'account_id', own.bank)
    const rent = await spend(asha, 'Rent', 700, '2026-02-05')
    await as(ravi, 'select stop_family()')
    for (const user of [asha, ravi]) expect(await ledger(user)).toBeNull()
    await expect(as(ravi, `select add_family_entry($1, false, 'Food', '', 5, '2026-02-10')`, [row])).rejects.toThrow('no longer add')
    await expect(as(ravi, `select pay_family_bill($1, 5, '2026-02-10', '')`, [rent])).rejects.toThrow('no longer shared')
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
  await as(ravi, 'select confirm_family_entry($1)', [await one(asha, `select id as v from expenses where due_date = '2026-03-05'`)])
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

  it('lets either confirm income that has no account yet', async () => {
    await everything(asha)
    await as(asha, `insert into recurring_rules (kind, cadence, start_date, day_of_month, name, amount) values ('income', 'monthly', '2026-03-05', 5, 'Rent in', 500)`)
    await as(asha, `select add_recurring_entries('2026-03-31')`)
    const pay = await one(asha, `select id as v from income_entries where expected_date = '2026-03-05'`)
    await expect(as(ravi, 'select confirm_family_entry($1)', [pay])).rejects.toThrow('has no account')
    const item = (await ledger(ravi, '2026-03')).accounts.find((account: any) => account.name === 'Joint bank').share
    await as(ravi, 'select confirm_paid_by($1, false, $2)', [pay, item])
    expect(await as(asha, 'select status, account_id from income_entries where id = $1', [pay])).toEqual([{ status: 'received', account_id: own.bank }])
  })
})

it('can add to a wallet of the other person', async () => {
  await link()
  const wallet = await id(asha, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('Purse', 'wallet', 10, '2025-12-01')`)
  await as(ravi, `select add_family_entry($1, false, 'Food', '', 5, '2026-02-10')`, [await share(asha, 'account_id', wallet)])
  expect(await types(asha)).toEqual(['Food'])
})

describe('who paid a repeating bill', () => {
  let bill: string
  let ravisCard: string
  const paidBy = (user: string, mine: boolean, item: string, entry = bill) => as(user, 'select confirm_paid_by($1, $2, $3)', [entry, mine, item])
  const undo = (user: string) => as(user, 'select undo_confirm_paid($1)', [bill])
  const rows = (user: string) => as(user, `select e.name, e.amount::text, e.payment_method as how, e.account_id, e.card_id, e.to_confirm, (select sum(p.amount)::text from expense_payments p where p.expense_id = e.id) as paid from expenses e where e.name = 'Internet' and coalesce(e.recurring_on, e.purchase_date, e.billing_date) between '2026-03-01' and '2026-03-31'`)
  const whole = () => as(asha, 'select * from expenses where id = $1', [bill]).then((found) => found.map(({ updated_at: _changed, ...rest }) => rest))

  beforeEach(async () => {
    await link()
    const first = await spend(asha, 'Internet', 999, '2026-02-05', { account: own.secret, notes: 'Fibre' })
    await as(asha, `select repeat_entry('expense', $1, null, '2026-02-05')`, [first])
    await as(asha, `select add_recurring_entries('2026-03-31')`)
    bill = await one(asha, `select id as v from expenses where name = 'Internet' and due_date = '2026-03-05'`)
    ravisCard = await id(ravi, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('Amex', 'Y', 50000, 10, 28)`)
  })

  it('moves it to the ledger of the other person when they paid, for that time only', async () => {
    const before = await whole()
    await paidBy(ravi, true, own.ravis)
    expect(await rows(asha)).toEqual([])
    expect(await rows(ravi)).toMatchObject([{ amount: '999.00', how: 'bank', account_id: own.ravis, paid: '999.00' }])
    for (const user of [asha, ravi]) expect((await ledger(user, '2026-03')).entries).toMatchObject([{ type: 'Internet', note: 'Fibre', mine: user === ravi, byMe: user === ravi, paid: '999.00' }])
    // It is not added again, and next month is Asha's as before.
    await as(asha, `select add_recurring_entries('2026-03-31')`)
    expect(await rows(asha)).toEqual([])
    expect((await ledger(ravi, '2026-04')).entries).toMatchObject([{ type: 'Internet', mine: false, waiting: true }])
    await undo(ravi)
    expect(await rows(ravi)).toEqual([])
    expect(await whole()).toEqual(before)
  })

  it('can be the card of whoever paid', async () => {
    await paidBy(ravi, true, ravisCard)
    expect(await rows(ravi)).toMatchObject([{ how: 'credit_card', card_id: ravisCard, account_id: null, to_confirm: false, paid: null }])
    expect((await ledger(asha, '2026-03')).entries).toMatchObject([{ type: 'Internet', onCard: true, on: '2026-03-05', mine: false }])
  })

  it('goes back to its owner when whoever paid deletes it', async () => {
    const before = await whole()
    await paidBy(ravi, true, own.ravis)
    await as(ravi, `delete from expenses where name = 'Internet'`)
    expect(await whole()).toEqual(before)
    // Not once they no longer share.
    await paidBy(ravi, true, own.ravis)
    await as(asha, 'select stop_family()')
    await as(ravi, `delete from expenses where name = 'Internet'`)
    expect(await rows(asha)).toEqual([])
  })

  it('lets its owner say that the other person paid, only from what they share', async () => {
    await expect(paidBy(asha, false, own.ravis)).rejects.toThrow('Choose what')
    await expect(paidBy(asha, true, own.ravis)).rejects.toThrow('Choose what')
    const item = await share(ravi, 'account_id', own.ravis)
    await paidBy(asha, false, item)
    expect(await rows(ravi)).toMatchObject([{ account_id: own.ravis, paid: '999.00' }])
    await undo(asha)
    expect(await rows(asha)).toMatchObject([{ to_confirm: true, paid: null }])
    // Once Ravi has changed it, only Ravi can take it back.
    await paidBy(asha, false, item)
    await as(ravi, `update expenses set amount = 1000 where name = 'Internet'`)
    await expect(undo(asha)).rejects.toThrow('no longer change')
  })

  it('stays with its owner when they paid from another account or card, and can be undone', async () => {
    const before = await whole()
    for (const item of [own.bank, own.card]) {
      await paidBy(asha, true, item)
      expect(await rows(asha)).toMatchObject([item === own.card ? { how: 'credit_card', card_id: own.card, account_id: null, to_confirm: false } : { account_id: own.bank, paid: '999.00' }])
      // It was a bill, so it stays in Family although the card is not selected.
      expect((await ledger(ravi, '2026-03')).entries).toMatchObject([{ type: 'Internet' }])
      await undo(asha)
      expect(await whole()).toEqual(before)
    }
    const item = await share(asha, 'account_id', own.bank)
    await paidBy(ravi, false, item)
    expect(await rows(asha)).toMatchObject([{ account_id: own.bank, paid: '999.00' }])
    await undo(ravi)
    expect(await whole()).toEqual(before)
  })

  it('works for someone who shares with nobody', async () => {
    await as(asha, 'select stop_family()')
    await paidBy(asha, true, own.bank)
    await undo(asha)
    await paidBy(asha, true, own.card)
    expect(await rows(asha)).toMatchObject([{ card_id: own.card }])
    await expect(paidBy(ravi, true, own.ravis)).rejects.toThrow('no longer change')
  })

  it('is refused for a private bill, an investment, a card EMI, a paid one and a stranger', async () => {
    await expect(paidBy(stranger, true, own.ravis)).rejects.toThrow()
    await as(asha, 'update expenses set family_private = true where id = $1', [bill])
    await expect(paidBy(ravi, true, own.ravis)).rejects.toThrow('no longer change')
    await share(ravi, 'account_id', own.ravis).then((item) => expect(paidBy(asha, false, item)).rejects.toThrow('no longer change'))
    await as(asha, 'update expenses set family_private = false where id = $1', [bill])
    await as(ravi, `select pay_family_bill($1, 10, '2026-03-05', '')`, [bill])
    await expect(paidBy(ravi, true, own.ravis)).rejects.toThrow('already noted')
    await as(ravi, 'select confirm_family_entry($1)', [bill])
    await expect(paidBy(ravi, true, own.ravis)).rejects.toThrow('already confirmed')
    const emi = await id(asha, `insert into recurring_rules (kind, cadence, start_date, end_date, day_of_month, name, amount, card_id, payment_method, emi_left, emi_months) values ('expense', 'monthly', '2026-03-05', '2026-05-05', 5, 'Phone', 100, '${own.card}', 'credit_card', 300, 3)`)
    await as(asha, `select add_recurring_entries('2026-03-31')`)
    await expect(paidBy(asha, true, own.bank, await one(asha, `select id as v from expenses where recurring_rule_id = '${emi}' limit 1`))).rejects.toThrow('card EMI')
  })

  it('is refused for an account that is not approved, in its own ledger too', async () => {
    await paidBy(asha, true, own.bank)
    await db.exec(`update account_approvals set approved = false where user_id = '${asha}'`)
    await expect(undo(asha)).rejects.toThrow('not approved')
    await expect(paidBy(asha, true, own.bank)).rejects.toThrow('not approved')
    expect(await one(asha, 'select my_family_everything() as v')).toBeNull()
    await expect(as(asha, 'select set_family_everything(true)')).rejects.toThrow('not approved')
  })

  it('opens no table of its own', async () => {
    await paidBy(ravi, true, own.ravis)
    for (const user of [asha, ravi]) await expect(as(user, 'select * from family_confirms')).rejects.toThrow(/permission denied/)
  })
})
