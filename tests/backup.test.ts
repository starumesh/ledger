import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { listCounts, readBackupHeader } from '../src/domain/backup'

const me = '11111111-1111-1111-1111-111111111111'
const fresh = '22222222-2222-2222-2222-222222222222'
const busy = '33333333-3333-3333-3333-333333333333'
const id = (letter: string, number = 0) => `${letter.repeat(8)}-0000-0000-0000-${String(number).padStart(12, '0')}`
const bank = id('a')
const cash = id('a', 1)
const card = id('b')
const trip = id('c')
const fund = id('d')
const closedFund = id('d', 1)
/** These come with later database files than the backup, which has to work with and without them. */
const withLimits = existsSync('supabase/migrations/20270120090000_category_spending.sql')
const withTags = existsSync('supabase/migrations/20270121090000_expense_tags.sql')
const TODAY = '2027-01-01'

let db: PGlite
const actAs = (who: string) => db.exec(`select set_config('request.jwt.claim.sub', '${who}', false)`)
const one = async <T = any>(sql: string, values: unknown[] = []) => (await db.query<{ value: T }>(sql, values)).rows[0]?.value
const backup = async () => (await one<string>('select ledger_backup() as value'))!
const bring = async (file: string, save = true) => (await one('select import_backup($1, $2) as value', [file, save])) as { same_ledger: boolean; in_use: boolean; added: Record<string, number>; kept: Record<string, number> }
const added = (result: { added: Record<string, number> }) => Object.fromEntries(Object.entries(result.added).filter(([, count]) => count > 0))
const change = (file: string, edit: (data: Record<string, any[]>) => void) => {
  const copy = JSON.parse(file)
  edit(copy.data)
  return JSON.stringify(copy)
}

/** A file's contents with every id replaced by what it stands for, so that two ledgers can be compared. */
function plainData(file: string) {
  const { data, everyday_spending } = JSON.parse(file) as { data: Record<string, Record<string, unknown>[]>; everyday_spending: number }
  const names = new Map<unknown, string>()
  for (const [section, rows] of Object.entries(data)) for (const row of rows) names.set(row.id, `${section}: ${row.name ?? row.source ?? row.note ?? row.created_at}`)
  const plain = Object.entries(data).map(([section, rows]) => [section, rows.map((row) => JSON.stringify(Object.fromEntries(Object.entries(row)
    // Categories and people every ledger starts with were not added from the file.
    .filter(([key]) => !(['categories', 'people'].includes(section) && ['id', 'created_at', 'updated_at', 'is_system'].includes(key)))
    .map(([key, value]) => [key, names.get(value) ?? value])))).sort()])
  return { ...Object.fromEntries(plain), everyday_spending }
}

const figures = async () => ({
  months: await one(`select jsonb_agg(month_report(m::date) order by m) as value from generate_series('2026-10-01'::date, '2027-04-01', '1 month') m`),
  cash: await one(`select cash_position('${TODAY}') as value`),
  worth: await one(`select to_jsonb(net_worth_balances('2026-10-01', '${TODAY}')) as value`),
  loans: await one(`select jsonb_agg(loan_outstanding(id, '${TODAY}') order by name) as value from loans`),
  cards: await one(`select jsonb_agg(balance order by balance) as value from card_purchase_balances('${TODAY}')`),
})

async function fillLedger() {
  await actAs(me)
  const category = await one<string>(`select id as value from categories where name = 'Groceries'`)
  await db.exec(`
    insert into categories (name, kind) values ('Pets', 'expense');
    insert into people (name) values ('Ravi');
    insert into financial_accounts (id, name, kind, opening_balance, opening_on) values ('${bank}', 'Bank', 'bank', 200000, '2026-09-01'), ('${cash}', 'Cash', 'cash', 5000, '2026-09-01');
    insert into credit_cards (id, name, credit_limit, billing_day, due_day) values ('${card}', 'Card', 100000, 5, 25);
    insert into savings_pots (id, name, target, created_at) values ('${trip}', 'Trip', 50000, '2026-10-01');
    insert into investments (id, kind, name, invested, current_value, valued_on, units, pot_id) values ('${fund}', 'sip', 'Fund', 1000, 1100, '2026-11-01', 123456789012.12345678, '${trip}');
    update investments set current_value = 1200, valued_on = '2026-12-01' where id = '${fund}';
    insert into investments (id, kind, name, invested, valued_on, enabled) values ('${closedFund}', 'fd', 'Old deposit', 900, '2026-10-01', false);
    update investments set closed_on = '2026-11-15' where id = '${closedFund}';
    insert into recurring_rules (id, kind, cadence, start_date, name, amount, payment_method, account_id, category_id, added_through) values ('${id('e')}', 'expense', 'monthly', '2026-10-05', 'Rent', 20000, 'bank', '${bank}', '${category}', '2027-01-31');
    insert into expenses (id, name, amount, payment_method, account_id, billing_date, due_date, category_id, recurring_rule_id, recurring_on, to_confirm) values
      ('${id('f')}', 'Rent', 20000, 'bank', '${bank}', '2026-12-05', '2026-12-05', '${category}', '${id('e')}', '2026-12-05', false),
      ('${id('f', 1)}', 'Rent', 20000, 'bank', '${bank}', '2027-01-05', '2027-01-05', '${category}', '${id('e')}', '2027-01-05', true),
      ('${id('f', 2)}', 'Fund money', 500, 'bank', '${bank}', '2026-12-10', null, '${category}', null, null, false);
    update expenses set investment_id = '${fund}' where id = '${id('f', 2)}';
    insert into expenses (id, name, amount, payment_method, card_id, billing_date, due_date, purchase_date) values
      ('${id('f', 3)}', 'Food', 1500, 'credit_card', '${card}', '2026-12-05', '2026-12-25', '2026-11-20'), ('${id('f', 4)}', 'Phone', 9000, 'credit_card', '${card}', '2027-01-05', '2027-01-25', '2026-12-20');
    insert into statement_uploads (card_id, month, statement_date, due_date, amount_due) values ('${card}', '2027-01-01', '2027-01-05', '2027-01-25', 9500);
    insert into statement_uploads (account_id, month, spent, received) values ('${cash}', '2026-12-01', 700, 0);
    insert into income_entries (source, expected_amount, actual_amount, expected_date, actual_date, status, account_id) values ('Salary', 90000, 91000, '2026-12-01', '2026-12-01', 'received', '${bank}');
    insert into receivables (id, account_id, person_name, amount_lent, date_lent) values ('${id('9')}', '${bank}', 'Ravi', 3000, '2026-11-01');
    insert into account_transfers (from_account_id, to_account_id, amount, moved_on) values ('${bank}', '${cash}', 2500, '2026-12-15');
    insert into planned_expenses (note, month, amount) values ('New tyres', '2027-03-01', 12000);
    insert into month_opening_balances (month_start, opening_balance) values ('2026-11-01', 150000);
    update dashboard_preferences set everyday_spending = 8000;
    select record_expense_payment('${id('f')}', 20000, '2026-12-06', '${bank}'), record_expense_payment('${id('f', 2)}', 500, '2026-12-10', '${bank}');
    select pay_card_bill('${id('8')}', '${card}', 1500, '2026-12-24', '${bank}');
    select record_receivable_repayment('${id('9')}', 1000, '2026-12-20', '${bank}', null);
    select set_aside('${trip}', '${bank}', 4000);
    select add_loan('Car', 'Bank', 100000, 9, 5000, '2026-11-10', null, '${TODAY}');
    select add_loan('Closed', 'Bank', 20000, 9, 2000, '2026-11-10', null, '${TODAY}');
  `)
  const emi = await one<string>(`select i.id as value from loan_installments i join loans l on l.id = i.loan_id where l.name = 'Car' and installment_number = 1`)
  await db.exec(`select record_installment_payment('${emi}', 5000, '2026-11-10', 'emi', '${bank}');
    insert into loan_installment_payments (loan_id, account_id, amount, interest_applied, principal_applied, payment_date, kind)
      select id, '${bank}', 20000, 0, 20000, '2026-12-01', 'foreclosure' from loans where name = 'Closed';
    update loan_installments set status = 'foreclosed' where loan_id = (select id from loans where name = 'Closed');
    update loans set status = 'foreclosed', foreclosure_amount = 20000, foreclosure_date = '2026-12-01' where name = 'Closed'`)
  if (withLimits) await db.exec(`insert into categories (name, kind) values ('Snacks', 'expense');
    select merge_category((select id from categories where name = 'Snacks'), '${category}');
    insert into category_limits (category_id, from_month, amount) values ('${category}', '2026-11-01', 9000), ('${category}', '2027-01-01', null)`)
  // What someone who no longer shares the account had spent from it.
  await db.exec(`insert into joint_past (account_id, name, kind, amount, day) values ('${bank}', 'Ravi', 'spent', 600, '2026-12-28')`)
  // And on a credit card that is no longer shared.
  await db.exec(`insert into card_past (card_id, name, kind, amount, day, billed_on, due_on) values ('${card}', 'Ravi', 'bought', 400, '2026-12-28', '2027-01-05', '2027-01-25')`)
  // The rent had no tag before its repeat got one.
  if (withTags) await db.exec(`insert into tags (id, name) values ('${id('5')}', 'Child'); update expenses set tag_id = '${id('5')}' where name = 'Food'; update recurring_rules set tag_id = '${id('5')}'`)
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;`)
  for (const file of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  // Pasted in by hand, so it can be run again.
  for (const file of ['20270118090000_backup.sql', '20270122090000_joint_accounts.sql', '20270124090000_shared_cards.sql']) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  await db.exec(`alter table account_approvals alter approved set default true;
    insert into auth.users values ('${me}', 'a@example.com', '{"username":"usera"}'), ('${fresh}', 'b@example.com', '{"username":"userb"}'), ('${busy}', 'c@example.com', '{"username":"userc"}');
    grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated; set role authenticated;`)
  await fillLedger()
}, 60000)

beforeEach(async () => { await actAs(me); await db.exec('begin') })
afterEach(() => db.exec('rollback'))

describe('what a backup holds', () => {
  it('covers every table with a person’s own data', async () => {
    /** Who someone is, how they sign in, and what two people agreed to share. None of it is part of the ledger itself. */
    const LEFT_OUT = ['account_admins', 'account_approvals', 'account_emails', 'account_members', 'account_tries', 'card_members', 'dashboard_preferences', 'family_confirms', 'family_links', 'family_payments', 'family_shares', 'help_requests', 'joint_invites', 'joint_notes', 'profiles', 'temporary_passwords']
    const tables = await one<string[]>(`select jsonb_agg(relname::text) as value from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`)
    const covered = await one<string[]>('select jsonb_agg(source) as value from backup_sections()')
    expect([...covered!, ...LEFT_OUT].sort()).toEqual(tables!.sort())
  })

  it('has something in every section here, and nothing of anyone else', async () => {
    const file = JSON.parse(await backup())
    expect(Object.entries(file.data).filter(([, rows]) => !(rows as unknown[]).length)).toEqual([])
    expect(JSON.stringify(file.data)).not.toContain('user_id')
    await actAs(fresh)
    const other = JSON.parse(await backup())
    expect(Object.entries(other.data).filter(([, rows]) => (rows as unknown[]).length).map(([section]) => section)).toEqual(['categories'])
  })

  it('keeps every digit of a figure', async () => {
    expect(await backup()).toContain('123456789012.12345678')
  })
})

describe('importing a backup', () => {
  it('rebuilds the whole ledger in an empty one', async () => {
    const file = await backup()
    const before = await figures()
    await actAs(fresh)
    const result = await bring(file)
    expect([result.same_ledger, result.in_use]).toEqual([false, false])
    const again = await backup()
    expect(plainData(again)).toEqual(plainData(file))
    expect(await figures()).toEqual(before)
    // The second time there is nothing left to add.
    expect(added(await bring(file))).toEqual({})
    expect(await backup()).toBe(again.replace(/"made_at": "[^"]*"/, (await backup()).match(/"made_at": "[^"]*"/)![0]))
  })

  it('adds nothing to the ledger it came from', async () => {
    const file = await backup()
    const result = await bring(file)
    expect(added(result)).toEqual({})
    expect(result.kept.expenses).toBe(5)
    expect(plainData(await backup())).toEqual(plainData(file))
  })

  it('brings back what was deleted, exactly as it was', async () => {
    const file = await backup()
    const before = await figures()
    await db.exec(`delete from expenses; delete from card_statements; delete from income_entries; delete from receivables; delete from account_transfers; delete from statement_uploads;
      delete from recurring_rules; delete from investments; delete from savings_pots; delete from planned_expenses; delete from month_opening_balances;
      delete from credit_cards where id = '${card}'; delete from categories where name = 'Pets'; delete from people`)
    await bring(file)
    expect(plainData(await backup())).toEqual(plainData(file))
    expect(await figures()).toEqual(before)
  })

  it('leaves what changed since the backup as it is now', async () => {
    const file = await backup()
    await db.exec(`update expenses set amount = 1750 where name = 'Food'; update investments set current_value = 2000, valued_on = '2026-12-30' where id = '${fund}';
      delete from expense_payments where expense_id = '${id('f')}'; select set_aside('${trip}', '${bank}', 1000); update financial_accounts set name = 'Main bank' where id = '${bank}'`)
    const now = plainData(await backup())
    expect(added(await bring(file))).toEqual({})
    expect(plainData(await backup())).toEqual(now)
  })

  it('does not add an entry that was deleted and typed in again', async () => {
    await db.exec(`insert into expenses (id, name, amount, payment_method, account_id, billing_date) values ('${id('7')}', 'Tea', 20, 'bank', '${bank}', '2026-12-12'), ('${id('7', 1)}', 'Tea', 20, 'bank', '${bank}', '2026-12-12')`)
    const file = await backup()
    await db.exec(`delete from expenses where name = 'Tea'; insert into expenses (name, amount, payment_method, account_id, billing_date) values ('Tea', 20, 'bank', '${bank}', '2026-12-12')`)
    expect(added(await bring(file))).toEqual({ expenses: 1 })
    expect(added(await bring(file))).toEqual({})
    expect(await one(`select count(*)::int as value from expenses where name = 'Tea'`)).toBe(2)
  })

  it('does not add a second entry to confirm while its recurring entry is still here', async () => {
    const file = await backup()
    await db.exec(`delete from expenses where id = '${id('f', 1)}'`)
    expect(added(await bring(file))).toEqual({})
    await db.exec('delete from expenses; delete from recurring_rules')
    expect(added(await bring(file))).toMatchObject({ recurring: 1, expenses: 5 })
  })

  it('goes beside what another ledger already has, and uses its categories and people', async () => {
    const file = await backup()
    await actAs(busy)
    await db.exec(`insert into financial_accounts (name, kind, opening_balance, opening_on) values ('Bank', 'bank', 77, '2026-09-01'); insert into people (name) values ('ravi'); insert into categories (name, kind) values ('pets', 'expense')`)
    const result = await bring(file)
    expect(result).toMatchObject({ same_ledger: false, in_use: true, added: { accounts: 2, people: 0, categories: withLimits ? 1 : 0, opening_balances: 0 } })
    expect(await one(`select opening_balance::text as value from financial_accounts where name = 'Bank' order by opening_balance limit 1`)).toBe('77.00')
    expect(await one(`select count(*)::int as value from expenses e join categories c on c.id = e.category_id and c.user_id = e.user_id where c.name = 'Groceries'`)).toBe(3)
    await actAs(me)
    expect(plainData(await backup())).toEqual(plainData(file))
  })

  it('shows what it would add without adding it', async () => {
    const file = await backup()
    await actAs(fresh)
    const before = plainData(await backup())
    const shown = await bring(file, false)
    expect(shown.added).toMatchObject({ accounts: 2, cards: 1, investments: 2, pots: 1, expenses: 5, loans: 2 })
    expect(plainData(await backup())).toEqual(before)
    expect((await bring(file)).added).toEqual(shown.added)
    // Importing is over, so a new value is dated as usual.
    await db.exec(`insert into investments (kind, name, invested) values ('fd', 'New', 10)`)
    expect(await one(`select count(*)::int as value from investment_values v join investments i on i.id = v.investment_id where i.name = 'New'`)).toBe(1)
  })

  it('works with a file from before a column or a section existed', async () => {
    const file = change(await backup(), (data) => {
      delete data.coming_up
      for (const row of data.expenses) { delete row.family_private; delete row.paid_when_added }
      for (const row of data.accounts) row.added_in_a_newer_version = 'x'
    })
    await actAs(fresh)
    expect((await bring(file)).added.expenses).toBe(5)
  })

  it.each([
    ['something else', 'hello'], ['another app', '{"app":"other","version":1,"ledger":"x","data":{}}'], ['a list', '[]'], ['a newer kind', `{"app":"ledger","version":2,"ledger":"x","data":{}}`],
    ['odd contents', `{"app":"ledger","version":1,"ledger":"x","data":{"expenses":{}}}`],
  ])('refuses %s', async (_, file) => {
    await expect(bring(file)).rejects.toThrow('This is not a Ledger backup')
  })

  it('adds nothing when a part of the file is damaged', async () => {
    const file = change(await backup(), (data) => { data.transfers[0].amount = -5 })
    await actAs(fresh)
    await db.exec('savepoint before')
    await expect(bring(file)).rejects.toThrow(/check constraint/)
    await db.exec('rollback to savepoint before')
    expect(await one('select count(*)::int as value from financial_accounts')).toBe(0)
  })

  it('cannot write to another person’s ledger', async () => {
    const file = change(await backup(), (data) => { for (const row of data.accounts) row.user_id = busy })
    await actAs(fresh)
    await bring(file)
    await actAs(busy)
    expect(await one('select count(*)::int as value from financial_accounts')).toBe(0)
  })

  it('holds more entries than one request can list', async () => {
    await db.exec(`insert into expenses (name, amount, payment_method, card_id, billing_date, due_date) select 'Shop ' || n, n, 'credit_card', '${card}', '2026-12-05', '2026-12-25' from generate_series(1, 1500) n;
      insert into expenses (name, amount, payment_method, account_id, billing_date) select 'Spent ' || n, n, 'bank', '${bank}', '2026-12-05' from generate_series(1, 1500) n;
      insert into expense_payments (expense_id, account_id, amount, payment_date) select id, '${bank}', amount, billing_date from expenses where name like 'Spent %'`)
    const file = await backup()
    await actAs(fresh)
    expect((await bring(file)).added.expenses).toBe(3005)
  }, 30000)
})

describe.runIf(withLimits)('category limits and merged categories', () => {
  const category = (name: string) => `(select id from categories where name = '${name}')`
  const limits = () => one(`select jsonb_agg(jsonb_build_array(c.name, l.from_month, l.amount) order by c.name, l.from_month) as value from category_limits l join categories c on c.id = l.category_id`)

  it('keeps both in an empty ledger', async () => {
    const file = await backup()
    await actAs(fresh)
    expect((await bring(file)).added.category_limits).toBe(2)
    expect(await limits()).toEqual([['Groceries', '2026-11-01', 9000], ['Groceries', '2027-01-01', null]])
    expect(await one(`select t.name as value from categories c join categories t on t.id = c.merged_into where c.name = 'Snacks'`)).toBe('Groceries')
    expect(added(await bring(file))).toEqual({})
  })

  it('leaves the limits a category has here', async () => {
    const file = await backup()
    await db.exec(`delete from category_limits; insert into category_limits (category_id, from_month, amount) values (${category('Groceries')}, '2026-12-01', 50)`)
    expect(added(await bring(file))).toEqual({})
    expect(await limits()).toEqual([['Groceries', '2026-12-01', 50]])
  })

  it.each([['the same ledger', me], ['another ledger', busy]])('follows a category that is merged by now in %s', async (_, who) => {
    const file = await backup()
    await actAs(who)
    await db.exec(`insert into categories (name, kind) values ('Home food', 'expense'); select merge_category(${category('Groceries')}, ${category('Home food')}); delete from expenses; delete from recurring_rules; delete from categories where name = 'Snacks'`)
    await bring(file)
    expect(await limits()).toBeNull()
    expect(await one(`select count(*)::int as value from expenses where category_id = ${category('Home food')}`)).toBe(3)
    expect(await one(`select count(*)::int as value from recurring_rules where category_id = ${category('Home food')}`)).toBe(1)
    expect(await one(`select count(*)::int as value from categories where merged_into = ${category('Home food')}`)).toBe(2)
    expect(added(await bring(file))).toEqual({})
  })

  it('keeps a renamed category under its new name', async () => {
    const file = await backup()
    await db.exec(`select rename_category(${category('Groceries')}, 'Food shop')`)
    expect(added(await bring(file))).toEqual({})
    expect(await one(`select count(*)::int as value from expenses where category_id = ${category('Food shop')}`)).toBe(3)
  })
})

describe.runIf(withTags)('tags', () => {
  const tagged = () => one(`select jsonb_agg(jsonb_build_array(e.name, t.name) order by e.name, e.billing_date) as value from expenses e left join tags t on t.id = e.tag_id where e.name in ('Food', 'Rent')`)
  const same = [['Food', 'Child'], ['Rent', null], ['Rent', null]]

  it('keeps which entries have one and which do not', async () => {
    const file = await backup()
    await actAs(fresh)
    expect((await bring(file)).added.tags).toBe(1)
    expect(await tagged()).toEqual(same)
    expect(await one(`select t.name as value from recurring_rules r join tags t on t.id = r.tag_id`)).toBe('Child')
  })

  it('uses a tag of the same name that is here', async () => {
    const file = await backup()
    await actAs(busy)
    await db.exec(`insert into tags (name) values ('child ')`)
    expect((await bring(file)).added.tags).toBe(0)
    expect(await tagged()).toEqual(same.map(([name, tag]) => [name, tag && 'child ']))
    await actAs(me)
    await db.exec(`delete from tags; insert into tags (name) values ('CHILD'); delete from expenses; delete from recurring_rules`)
    await bring(file)
    expect(await tagged()).toEqual(same.map(([name, tag]) => [name, tag && 'CHILD']))
    expect(added(await bring(file))).toEqual({})
  })
})

describe('what the person reads', () => {
  it('names what was added in plain words', () => {
    expect(listCounts({ accounts: 1, expenses: 1200, income: 34, loan_emis: 60, pots: 0, categories: 2 })).toEqual(['1 account', '1,234 entries', '2 categories'])
  })

  it('tells a backup from other files', () => {
    expect(readBackupHeader('{"app":"ledger","version":1,"made_at":"2027-01-01T10:00:00+00:00","username":"usera","data":{}}')).toEqual({ madeAt: '2027-01-01T10:00:00+00:00', username: 'usera' })
    for (const file of ['', 'Date,Type', '[]', 'null', '{"app":"ledger"}', '{"app":"other","made_at":"2027-01-01","data":{}}']) expect(readBackupHeader(file)).toBeNull()
  })

  it('has words for every section that counts on its own', async () => {
    const sections = await one<string[]>('select jsonb_agg(section) as value from backup_sections() where parent is null')
    for (const section of sections!) expect(listCounts({ [section]: 1 }), section).toHaveLength(1)
  })
})
