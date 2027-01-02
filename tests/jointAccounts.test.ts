import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

/** Joint accounts in the database, used by two partners, a stranger, and someone whose account is not approved. */

const [asha, ravi, stranger, newcomer] = ['1', '2', '3', '4'].map((digit) => `${digit.repeat(8)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(12)}`)
const db = new PGlite()
/** The later one changes functions of the first, so both run again, in order. */
const FILES = ['20270122090000_joint_accounts.sql', '20270124090000_shared_cards.sql']

async function as<T = Record<string, any>>(user: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(`select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`)
  try {
    return (await db.query<T>(sql, params)).rows
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`)
  }
}
const one = async (user: string, sql: string, params: unknown[] = []) => (await as<{ v: any }>(user, sql, params))[0]?.v
const id = (user: string, sql: string) => one(user, `${sql} returning id as v`) as Promise<string>

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const month = `${today.slice(0, 7)}-01`
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
const lastMonth = `${shift(month, -1).slice(0, 7)}-15`
const monthEnd = shift(`${shift(month, 32).slice(0, 7)}-01`, -1)

const account = (user: string, name: string, balance = 1000, on = '2025-12-01') => id(user, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('${name}', 'bank', ${balance}, '${on}')`)
const spend = (user: string, name: string, amount: number, from: string, extra: { on?: string; unpaid?: boolean; private?: boolean } = {}) =>
  one(user, `select save_expense(gen_random_uuid(), true, $1, $2, $3) as v`, [JSON.stringify({ name, amount, payment_method: 'bank', billing_date: extra.on ?? today, due_date: extra.on ?? today, account_id: from, family_private: extra.private ?? false }), extra.unpaid ? null : extra.on ?? today, extra.unpaid ? null : from]) as Promise<string>
const earn = (user: string, source: string, amount: number, into: string, on = today) => id(user, `insert into income_entries (source, expected_amount, actual_amount, expected_date, actual_date, status, account_id) values ('${source}', ${amount}, ${amount}, '${on}', '${on}', 'received', '${into}')`)
const move = (user: string, from: string, to: string, amount: number, on = today) => id(user, `insert into account_transfers (from_account_id, to_account_id, amount, moved_on) values ('${from}', '${to}', ${amount}, '${on}')`)
const invite = (user: string, item: string, username: string) => as(user, 'select invite_joint($1, $2)', [item, username])
const status = (user: string) => one(user, 'select joint_status() as v')
const answer = async (user: string, accept = true) => as(user, 'select answer_joint_invite($1, $2)', [(await status(user)).received[0].id, accept])
const join = async (item: string) => { await invite(asha, item, 'ravi'); await answer(ravi) }
const stop = (user: string, item: string) => as(user, 'select stop_joint($1)', [item])
const notes = async (user: string) => (await status(user)).notes as Record<string, any>[]
const cash = async (user: string, on = today) => Number(await one(user, 'select cash_position($1) as v', [on]))
const report = (user: string, on = month) => one(user, 'select month_report($1) as v', [on])
const closing = async (user: string, on?: string) => Number((await report(user, on)).projection.closing)
const entries = (user: string, item: string, on = month) => one(user, 'select joint_entries($1, $2) as v', [item, on]) as Promise<Record<string, any>[]>
const familyBalance = async (user: string, name: string, on = month) => Number((await one(user, 'select family_ledger($1) as v', [on])).accounts.find((item: any) => item.name === name)?.balance)
/** What the app shows as the balance: the opening amount and everything that moved since. */
async function balance(user: string, item: string, on = today): Promise<number> {
  const { accounts, account_activity: activity } = await one(user, 'select balance_activity($1) as v', [today])
  const found = accounts.find((row: any) => row.id === item)
  return activity.filter((row: any) => row.account_id === item && row.day <= on).reduce((sum: number, row: any) => sum + Number(row.amount) * (['received', 'moved-in'].includes(row.kind) ? 1 : -1), Number(found.opening_balance))
}

let own: { joint: string; asha: string; ravi: string }

beforeAll(async () => {
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema if not exists auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;`)
  for (const file of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  for (const file of FILES) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
}, 60000)
afterAll(() => db.close())

beforeEach(async () => {
  await db.exec(`select set_config('request.jwt.claim.sub', '', false); delete from auth.users;
    insert into auth.users values ('${asha}', 'a@x.y', '{"username":"asha","display_name":"Asha"}'), ('${ravi}', 'r@x.y', '{"username":"ravi","display_name":"Ravi"}'), ('${stranger}', 's@x.y', '{"username":"mallory"}'), ('${newcomer}', 'n@x.y', '{"username":"newcomer"}');
    update account_approvals set approved = username <> 'newcomer';`)
  own = { joint: await account(asha, 'HDFC Joint', 50000), asha: await account(asha, 'SECRET Asha bank', 7000), ravi: await account(ravi, 'SECRET Ravi bank', 3000) }
})

describe('inviting', () => {
  it('shares nothing until the other person accepts', async () => {
    await invite(asha, own.joint, 'ravi')
    expect((await status(asha)).sent).toEqual([{ id: expect.any(String), account: own.joint, username: 'ravi' }])
    expect((await status(ravi)).received).toEqual([{ id: expect.any(String), account: 'HDFC Joint', name: 'Asha', username: 'asha', linked: false }])
    expect((await one(ravi, 'select account_rows() as v')).map((row: any) => row.name)).toEqual(['SECRET Ravi bank'])
    await expect(entries(ravi, own.joint)).rejects.toThrow('You can no longer open this account')
    await expect(spend(ravi, 'Food', 10, own.joint)).rejects.toThrow(/foreign key/)
    await answer(ravi, false)
    // The one who sent it is not told.
    expect((await status(asha)).sent).toHaveLength(1)
    expect((await status(ravi)).received).toEqual([])
    expect((await one(asha, 'select family_status() as v')).partner).toBeNull()
  })

  it('never says whether a username exists, and has limits', async () => {
    const seen = []
    for (const name of ['ravi', 'nobody_here', 'newcomer']) {
      await invite(asha, own.joint, name)
      const sent = (await status(asha)).sent
      seen.push({ ...sent[0], id: '', username: '' })
      await as(asha, 'select cancel_joint_invite($1)', [sent[0].id])
    }
    expect(new Set(seen.map((item) => JSON.stringify(item))).size).toBe(1)
    await expect(invite(asha, own.joint, 'asha')).rejects.toThrow('You cannot invite yourself')
    await expect(invite(asha, own.joint, '!')).rejects.toThrow('Enter a valid username')
    await expect(invite(asha, own.ravi, 'ravi')).rejects.toThrow('Choose an open account of your own')
    await invite(asha, own.joint, 'ravi')
    await expect(invite(asha, own.joint, 'ravi')).rejects.toThrow('Cancel your earlier invite first')
    await db.exec(`update joint_invites set created_at = now() - interval '31 days' where accepted_at is null`)
    expect((await status(ravi)).received).toEqual([])
    for (let i = 0; i < 10; i += 1) {
      await invite(asha, own.joint, 'ravi')
      await as(asha, 'select cancel_joint_invite($1)', [(await status(asha)).sent[0].id])
    }
    await expect(invite(asha, own.joint, 'ravi')).rejects.toThrow('Too many invites today')
  })

  it('links the two in Family, sharing this account and nothing else', async () => {
    await spend(asha, 'SECRET bill', 10, own.asha, { unpaid: true })
    await join(own.joint)
    expect((await one(asha, 'select family_status() as v')).partner.username).toBe('ravi')
    for (const user of [asha, ravi]) {
      const family = await one(user, 'select family_ledger($1) as v', [month])
      expect(family.accounts.map((item: any) => [item.name, item.balance, item.joint])).toEqual([['HDFC Joint', '50000.00', true]])
      expect(JSON.stringify(family)).not.toContain('SECRET')
      expect(family.entries).toEqual([])
    }
    expect(await notes(asha)).toMatchObject([{ action: 'joined', by: 'Ravi', accountName: 'HDFC Joint', seen: false }])
  })

  it('is only with the person already in Family, and each account has its own invite', async () => {
    await join(own.joint)
    await expect(invite(asha, own.asha, 'mallory')).rejects.toThrow('Joint accounts are for your Family partner')
    await expect(invite(asha, own.joint, 'ravi')).rejects.toThrow('This account is joint already')
    expect((await one(ravi, 'select account_rows() as v')).map((row: any) => row.name)).toEqual(['HDFC Joint', 'SECRET Ravi bank'])
    const theirs = await account(stranger, 'Mallory bank')
    await invite(stranger, theirs, 'ravi')
    await expect(answer(ravi)).rejects.toThrow('You are already sharing with someone')
  })

  it('keeps savings pots out', async () => {
    const pot = await id(asha, `insert into savings_pots (name, target) values ('Trip', 5000)`)
    await as(asha, 'select set_aside($1, $2, 100)', [pot, own.joint])
    await expect(invite(asha, own.joint, 'ravi')).rejects.toThrow('A savings pot holds money from this account')
    await as(asha, 'select take_from_pot($1, $2, 100)', [pot, own.joint])
    await join(own.joint)
    await expect(as(asha, 'select set_aside($1, $2, 100)', [pot, own.joint])).rejects.toThrow('A savings pot cannot hold joint money')
  })
})

describe('using it', () => {
  beforeEach(async () => {
    await spend(asha, 'Old rent', 10000, own.joint, { on: lastMonth })
    await join(own.joint)
  })

  it('counts what both add, once, and shows each only their own in the ledger', async () => {
    await spend(asha, 'Groceries', 1200, own.joint)
    await spend(ravi, 'Petrol', 800, own.joint)
    await earn(ravi, 'Salary', 5000, own.joint)
    await move(asha, own.asha, own.joint, 500)
    for (const user of [asha, ravi]) {
      expect(await balance(user, own.joint)).toBe(43500)
      expect(await familyBalance(user, 'HDFC Joint')).toBe(43500)
    }
    expect([await cash(asha), await cash(ravi)]).toEqual([43500 + 6500, 43500 + 3000])
    const screen = async (user: string) => one(user, 'select ledger_screen($1, $2, $2) as v', [month, today])
    expect((await screen(asha)).expenses.map((row: any) => row.name)).toEqual(['Groceries'])
    expect((await screen(ravi)).expenses.map((row: any) => row.name)).toEqual(['Petrol'])
    expect((await screen(ravi)).accounts.find((row: any) => row.id === own.joint)).toMatchObject({ opening_balance: 40000, opening_on: month, joint: { name: 'Asha', mine: false, since: month } })
    expect((await report(ravi)).expensesPaid).toBe('800.00')
  })

  it('lists the entries of both with names, and one amount for what came before', async () => {
    await spend(asha, 'Groceries', 1200, own.joint)
    await spend(asha, 'Surprise', 900, own.joint, { private: true })
    await spend(ravi, 'Petrol', 800, own.joint)
    const seen = (rows: Record<string, any>[]) => rows.map((row) => [row.by, row.name, row.amount, row.private, row.mine]).sort()
    expect(seen(await entries(ravi, own.joint))).toEqual([['Asha', '', '900.00', true, false], ['Asha', 'Groceries', '1200.00', false, false], ['Ravi', 'Petrol', '800.00', false, true]])
    expect(seen(await entries(asha, own.joint))).toContainEqual(['Asha', 'Surprise', '900.00', true, true])
    expect(await entries(ravi, own.joint, lastMonth)).toEqual([])
    expect((await entries(asha, own.joint, lastMonth)).map((row) => row.name)).toEqual(['Old rent'])
    // Nothing from before the month they joined shows in Family either.
    expect((await one(ravi, 'select family_ledger($1) as v', [lastMonth])).accounts).toEqual([])
    expect(JSON.stringify(await one(ravi, 'select family_ledger($1) as v', [lastMonth]))).not.toContain('Old rent')
  })

  it('projects the closing balance with the full joint balance for both, and the other person’s bills', async () => {
    await spend(ravi, 'Petrol', 800, own.joint)
    await spend(ravi, 'School fees', 2000, own.joint, { unpaid: true, on: monthEnd })
    await spend(ravi, 'SECRET gym', 700, own.ravi, { unpaid: true, on: monthEnd })
    const projection = (await report(asha)).projection
    expect(projection.joint).toBe('-2800.00')
    expect(Number(projection.closing)).toBe(40000 + 7000 - 2800)
    expect(await closing(ravi)).toBe(40000 + 3000 - 800 - 2000 - 700)
    // Paid from the joint account, the forecast stays the same.
    const fees = (await as(ravi, `select id from expenses where name = 'School fees'`))[0].id
    await as(ravi, 'select record_expense_payment($1, 2000, $2, $3)', [fees, today, own.joint])
    expect(await closing(asha)).toBe(40000 + 7000 - 2800)
    expect((await report(asha, shift(monthEnd, 1))).openingBalance).toBe(`${40000 + 7000 - 2800}.00`)
  })

  it('counts half in the net worth of each', async () => {
    await spend(ravi, 'Petrol', 800, own.joint)
    const worth = async (user: string) => Number((await one(user, 'select net_worth_balances($1, $1) as v', [today]))[0].cash)
    expect([await worth(asha), await worth(ravi)]).toEqual([19600 + 7000, 19600 + 3000])
  })

  it('keeps an opening balance typed in for the month right', async () => {
    await stop(asha, own.joint)
    await as(ravi, `insert into month_opening_balances (month_start, opening_balance) values ('${month}', 2500)`)
    await join(own.joint)
    await spend(asha, 'Groceries', 1000, own.joint)
    expect(await cash(ravi)).toBe(2500 + 40000 - 1000)
    await stop(ravi, own.joint)
    expect(await cash(ravi)).toBe(2500)
  })

  it('lets each change only their own entries, and only the owner change the account', async () => {
    const hers = await spend(asha, 'Groceries', 1200, own.joint)
    expect(await as(ravi, 'update expenses set amount = 1 where id = $1 returning id', [hers])).toEqual([])
    expect(await as(ravi, 'delete from expenses where id = $1 returning id', [hers])).toEqual([])
    expect(await as(ravi, `update financial_accounts set name = 'Mine' where id = $1 returning id`, [own.joint])).toEqual([])
    expect(await as(ravi, 'delete from financial_accounts where id = $1 returning id', [own.joint])).toEqual([])
    await expect(as(ravi, `insert into statement_uploads (account_id, month, spent, received) values ('${own.joint}', '${month}', 1, 1)`)).rejects.toThrow()
    await expect(as(asha, 'delete from financial_accounts where id = $1', [own.joint])).rejects.toThrow('Stop sharing this account first')
    await as(asha, `update financial_accounts set name = 'Our account' where id = $1`, [own.joint])
    expect((await one(ravi, 'select account_rows() as v')).map((row: any) => row.name)).toContain('Our account')
  })

  it('shows nothing to a stranger or an account that is not approved', async () => {
    await spend(ravi, 'Petrol', 800, own.joint)
    for (const user of [stranger, newcomer]) {
      for (const call of [`joint_entries('${own.joint}', '${month}')`, `invite_joint('${own.joint}', 'ravi')`, `stop_joint('${own.joint}')`]) await expect(as(user, `select ${call}`)).rejects.toThrow()
      expect(await as(user, 'select * from my_accounts()')).toEqual([])
      expect(await as(user, 'select * from joint_moves()')).toEqual([])
      expect(await one(user, `select joint_same_entry('${own.joint}', 800, '${today}', false) as v`)).toBeNull()
      await expect(spend(user, 'Food', 10, own.joint)).rejects.toThrow()
    }
    expect(await as(asha, 'select * from expenses where user_id <> $1', [asha])).toEqual([])
    for (const table of ['account_members', 'joint_invites', 'joint_notes']) await expect(as(asha, `select * from ${table}`)).rejects.toThrow(/permission denied/)
    for (const call of [`account_user_moves('${own.joint}', '${ravi}')`, `account_gaps('${own.joint}')`, `end_joint('${own.joint}', null)`, `family_account_balance('${own.ravi}', '${today}')`]) await expect(as(asha, `select ${call}`)).rejects.toThrow(/permission denied/)
    // Their account stays theirs.
    expect(JSON.stringify(await one(asha, 'select ledger_screen($1, $2, $2) as v', [month, today]))).not.toContain('SECRET Ravi')
  })

  it('asks about the same purchase added by both', async () => {
    await spend(ravi, 'Petrol', 800, own.joint)
    const same = (user: string, amount: number, on = today, income = false) => one(user, 'select joint_same_entry($1, $2, $3, $4) as v', [own.joint, amount, on, income])
    expect(await same(asha, 800)).toEqual({ by: 'Ravi', amount: '800.00', on: today })
    expect(await same(asha, 800, shift(today, 5))).toBeNull()
    expect(await same(asha, 801)).toBeNull()
    expect(await same(asha, 800, today, true)).toBeNull()
    expect(await same(ravi, 800)).toBeNull()
  })

  it('counts joint spending in Family, each entry once', async () => {
    await spend(asha, 'Groceries', 1200, own.joint)
    await spend(ravi, 'Petrol', 800, own.joint)
    await spend(ravi, 'Surprise', 300, own.joint, { private: true })
    await spend(ravi, 'SECRET lunch', 99, own.ravi)
    await move(ravi, own.joint, own.ravi, 100)
    for (const user of [asha, ravi]) {
      const family = await one(user, 'select family_ledger($1) as v', [month])
      expect(family.spent.map((row: any) => [row.type, row.amount]).sort()).toEqual([['Groceries', '1200.00'], ['Petrol', '800.00'], ['Private', '300.00']])
      expect(family.entries.map((row: any) => row.type).sort()).toEqual(['Groceries', 'Petrol', 'Private', 'Transfer'])
      expect(family.accounts).toHaveLength(1)
      expect(family.accounts[0]).toMatchObject({ own: own.joint, spent: '2300.00' })
      expect(JSON.stringify(family)).not.toMatch(/SECRET|Surprise/)
    }
    // Sharing everything as well lists it only once.
    await as(asha, 'select set_family_everything(true)')
    const family = await one(ravi, 'select family_ledger($1) as v', [month])
    expect(family.accounts.map((row: any) => row.name)).toEqual(['HDFC Joint', 'SECRET Asha bank'])
    expect(family.spent.filter((row: any) => row.type === 'Groceries')).toEqual([{ mine: false, type: 'Groceries', amount: '1200.00' }])
    expect(family.entries.filter((row: any) => row.type === 'Groceries')).toHaveLength(1)
  })

  it('counts what a bank statement shows beyond the entries for both', async () => {
    await spend(ravi, 'Petrol', 800, own.joint)
    await as(asha, `insert into statement_uploads (account_id, month, spent, received) values ('${own.joint}', '${month}', 1000, 0)`)
    expect(await cash(asha, monthEnd)).toBe(39000 + 7000)
    expect(await cash(ravi, monthEnd)).toBe(39000 + 3000)
    expect([await closing(asha), await closing(ravi)]).toEqual([46000, 42000])
    expect((await entries(ravi, own.joint)).map((row) => [row.kind, row.amount]).sort()).toEqual([['spent', '800.00'], ['statement', '200.00']])
    // An unpaid bill explains it, whoever it belongs to.
    await spend(asha, 'Water', 200, own.joint, { unpaid: true })
    expect([await closing(asha), await closing(ravi)]).toEqual([46000, 42000])
  })
})

describe('the bell', () => {
  beforeEach(async () => {
    await join(own.joint)
    await db.exec('delete from joint_notes')
  })
  const told = async (user: string) => (await notes(user)).map((note) => [note.action, note.kind, note.name, note.amount, note.was])

  it('tells the other person of each entry, and never the one who made it', async () => {
    await spend(ravi, 'Groceries', 1200, own.joint)
    await spend(ravi, 'SECRET own', 5, own.ravi)
    await earn(ravi, 'Salary', 5000, own.joint)
    await move(ravi, own.joint, own.ravi, 100)
    await spend(ravi, 'Gift', 700, own.joint, { private: true })
    await spend(ravi, 'Rent', 9000, own.joint, { unpaid: true, on: monthEnd })
    expect((await told(asha)).sort()).toEqual([['added', 'bill', 'Rent', '9000.00', null], ['added', 'moved-out', null, '100.00', null], ['added', 'received', 'Salary', '5000.00', null], ['added', 'spent', null, '700.00', null], ['added', 'spent', 'Groceries', '1200.00', null]])
    expect(await notes(ravi)).toEqual([])
    expect((await notes(asha)).every((note) => note.by === 'Ravi' && note.account === own.joint && !note.seen)).toBe(true)
  })

  it('folds changes into what was not seen yet, and tells of later ones', async () => {
    const food = await spend(ravi, 'Groceries', 1200, own.joint)
    await as(ravi, `update expenses set name = 'Food' where id = $1`, [food])
    expect(await told(asha)).toEqual([['added', 'spent', 'Food', '1200.00', null]])
    const see = async () => as(asha, 'select joint_notes_seen($1)', [(await notes(asha)).map((note) => note.id)])
    await see()
    // A note that says nothing new.
    await as(ravi, `update expenses set notes = 'x' where id = $1`, [food])
    expect((await notes(asha)).filter((note) => !note.seen)).toEqual([])
    await as(ravi, 'update expense_payments set amount = 1000 where expense_id = $1', [food])
    expect((await notes(asha)).filter((note) => !note.seen)).toMatchObject([{ action: 'changed', name: 'Food', amount: '1000.00', was: '1200.00' }])
    await see()
    await as(ravi, 'delete from expenses where id = $1', [food])
    expect((await notes(asha)).filter((note) => !note.seen)).toMatchObject([{ action: 'deleted', name: 'Food', amount: '1000.00' }])
    // One that was never seen leaves nothing behind.
    const gone = await spend(ravi, 'Mistake', 1, own.joint)
    await as(ravi, 'delete from expenses where id = $1', [gone])
    expect(JSON.stringify(await notes(asha))).not.toContain('Mistake')
  })

  it('hides the name of an entry made private later', async () => {
    const gift = await spend(ravi, 'Ring', 700, own.joint)
    await as(ravi, 'update expenses set family_private = true where id = $1', [gift])
    expect(await notes(asha)).toMatchObject([{ name: null, private: true, amount: '700.00' }])
  })

  it('tells of a repeating entry only once it is confirmed', async () => {
    const rent = await id(ravi, `insert into recurring_rules (kind, cadence, start_date, day_of_month, added_through, name, payment_method, amount, account_id) values ('expense', 'monthly', '${month}', 1, '${shift(month, -1)}', 'Rent', 'bank', 900, '${own.joint}')`)
    await as(ravi, 'select add_recurring_entries($1)', [today])
    expect(await notes(asha)).toEqual([])
    const entry = (await as(ravi, 'select id from expenses where recurring_rule_id = $1 order by recurring_on', [rent]))[0].id
    await as(ravi, 'select record_expense_payment($1, 900, $2, $3)', [entry, today, own.joint])
    expect(await told(asha)).toEqual([['added', 'spent', 'Rent', '900.00', null]])
  })

  it('lets nobody see or clear someone else’s', async () => {
    await spend(ravi, 'Groceries', 1200, own.joint)
    const ids = (await notes(asha)).map((note) => note.id)
    await as(stranger, 'select joint_notes_seen($1)', [ids])
    await as(ravi, 'select joint_notes_seen($1)', [ids])
    expect((await notes(asha))[0].seen).toBe(false)
    expect(await notes(stranger)).toEqual([])
  })
})

describe('stopping', () => {
  beforeEach(async () => {
    await join(own.joint)
    await spend(asha, 'Groceries', 1200, own.joint)
    await spend(ravi, 'SECRET petrol', 800, own.joint)
    await earn(ravi, 'SECRET salary', 5000, own.joint)
    await move(ravi, own.joint, own.ravi, 300)
    await spend(ravi, 'School fees', 2000, own.joint, { unpaid: true, on: monthEnd })
  })

  for (const [name, who] of [['the owner', asha], ['the other person', ravi]] as const) {
    it(`by ${name} keeps the balance for the owner, without the details`, async () => {
      const before = [await cash(asha), await balance(asha, own.joint)]
      await stop(who, own.joint)
      expect([await cash(asha), await balance(asha, own.joint)]).toEqual(before)
      expect((await entries(asha, own.joint)).map((row) => [row.by, row.kind, row.name, row.amount]).sort()).toEqual([['Asha', 'spent', 'Groceries', '1200.00'], ['Ravi', 'past', '', '1100.00'], ['Ravi', 'past', '', '5000.00']])
      expect(JSON.stringify(await one(asha, 'select ledger_backup() as v'))).not.toContain('SECRET petrol')
      // The other person keeps their own entries, and the money that is not theirs leaves their totals.
      const rows = await one(ravi, 'select account_rows() as v')
      expect(rows.map((row: any) => [row.name, row.enabled, row.was_joint ?? false])).toEqual([['HDFC Joint', false, true], ['SECRET Ravi bank', true, false]])
      expect((await as(ravi, 'select name from expenses order by name')).map((row) => row.name)).toEqual(['SECRET petrol', 'School fees'])
      expect(await cash(ravi)).toBe(3300)
      // The 300 they moved out is theirs. The fees still have to be paid.
      expect(await closing(ravi)).toBe(3000 + 300 - 2000)
      await expect(spend(ravi, 'Late', 5, own.joint)).rejects.toThrow(/foreign key/)
      await expect(entries(ravi, own.joint)).rejects.toThrow('You can no longer open this account')
      expect((await notes(who === asha ? ravi : asha))[0]).toMatchObject({ action: 'stopped', accountName: 'HDFC Joint', by: who === asha ? 'Asha' : 'Ravi' })
      expect(await notes(who)).toEqual([])
    })
  }

  it('happens to every joint account when Family stops', async () => {
    const second = await account(asha, 'Second joint', 100)
    await join(second)
    await spend(ravi, 'Snack', 40, second)
    await as(ravi, 'select stop_family()')
    expect([await balance(asha, second), await balance(asha, own.joint)]).toEqual([60, 50000 - 1200 - 800 + 5000 - 300])
    expect((await one(ravi, 'select account_rows() as v')).filter((row: any) => row.joint)).toEqual([])
    expect((await one(asha, 'select account_rows() as v')).filter((row: any) => row.joint)).toEqual([])
  })

  it('happens when either deletes their account, and can be undone by a new invite', async () => {
    const before = await balance(asha, own.joint)
    await stop(asha, own.joint)
    await join(own.joint)
    await spend(ravi, 'Again', 50, own.joint)
    expect([await balance(asha, own.joint), await balance(ravi, own.joint)]).toEqual([before - 50, before - 50])
    await db.exec(`delete from auth.users where id = '${ravi}'`)
    expect(await balance(asha, own.joint)).toBe(before - 50)
  })

  it('leaves the entries of the other person when the owner deletes their account', async () => {
    await db.exec(`delete from auth.users where id = '${asha}'`)
    expect((await as(ravi, 'select name from expenses order by name')).map((row) => row.name)).toEqual(['SECRET petrol', 'School fees'])
    expect((await one(ravi, 'select account_rows() as v')).map((row: any) => [row.name, row.enabled])).toEqual([['HDFC Joint', false], ['SECRET Ravi bank', true]])
  })
})

describe('a backup', () => {
  const backup = (user: string) => one(user, 'select ledger_backup() as v')
  const load = (user: string, file: string) => one(user, 'select import_backup($1, true) as v', [file])

  beforeEach(async () => {
    await join(own.joint)
    await spend(asha, 'Hers only', 1200, own.joint)
    await spend(ravi, 'SECRET petrol', 800, own.joint)
  })

  it('of the owner holds the right balance, and no entry of the other person', async () => {
    const file = await backup(asha)
    expect(file).not.toContain('SECRET petrol')
    await load(stranger, file)
    const copy = (await one(stranger, 'select account_rows() as v')).find((row: any) => row.name === 'HDFC Joint')
    expect(await balance(stranger, copy.id)).toBe(48000)
    expect((await load(asha, file)).added.joint_history).toBe(0)
    expect(await balance(asha, own.joint)).toBe(48000)
  })

  it('of the other person can be brought back while sharing, after it, and into another ledger', async () => {
    const file = await backup(ravi)
    expect(file).not.toContain('Hers only')
    const petrol = async (user: string) => (await as(user, `select a.name, a.enabled from expenses e join expense_payments p on p.expense_id = e.id join my_accounts() a on a.id = p.account_id where e.name = 'SECRET petrol'`))
    const lose = () => as(ravi, `delete from expenses where name = 'SECRET petrol'`)
    await lose()
    await load(ravi, file)
    expect(await petrol(ravi)).toEqual([{ name: 'HDFC Joint', enabled: true }])
    expect(await balance(asha, own.joint)).toBe(48000)
    await stop(ravi, own.joint)
    await lose()
    await load(ravi, file)
    expect(await petrol(ravi)).toEqual([{ name: 'HDFC Joint', enabled: false }])
    expect(await balance(asha, own.joint)).toBe(48000)
    await load(stranger, file)
    expect(await petrol(stranger)).toEqual([{ name: 'HDFC Joint', enabled: false }])
  })
})

it('agrees for both and for Family after anything either of them does, and after they stop', async () => {
  let seed = 7
  const random = (count: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % count }
  await join(own.joint)
  const card = await id(ravi, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('Visa', 'X', 50000, 10, 28)`)
  const days = Number(today.slice(8))
  const made: { user: string; table: string; id: string }[] = []
  for (let step = 0; step < 60; step += 1) {
    const user = random(2) ? asha : ravi
    const mine = user === asha ? own.asha : own.ravi
    const on = `${today.slice(0, 8)}${String(1 + random(days)).padStart(2, '0')}`
    const amount = 1 + random(500)
    switch (random(8)) {
      case 0: case 1: made.push({ user, table: 'expenses', id: await spend(user, `Food ${step}`, amount, random(4) ? own.joint : mine, { on, private: !random(5) }) }); break
      case 2: made.push({ user, table: 'income_entries', id: await earn(user, `Pay ${step}`, amount, own.joint, on) }); break
      case 3: made.push({ user, table: 'account_transfers', id: await (random(2) ? move(user, own.joint, mine, amount, on) : move(user, mine, own.joint, amount, on)) }); break
      case 4: made.push({ user, table: 'receivables', id: await id(user, `insert into receivables (account_id, person_name, amount_lent, date_lent) values ('${own.joint}', 'Sam', ${amount}, '${on}')`) }); break
      case 5: await as(ravi, 'select pay_card_bill(gen_random_uuid(), $1, $2, $3, $4)', [card, amount, on, own.joint]); break
      case 6: {
        const item = made[random(Math.max(made.length, 1))]
        if (item?.table === 'expenses') await as(item.user, 'update expense_payments set amount = amount + 1, account_id = $2 where expense_id = $1', [item.id, own.joint])
        break
      }
      default: if (made.length) { const [item] = made.splice(random(made.length), 1); await as(item.user, `delete from ${item.table} where id = $1`, [item.id]) }
    }
    if (step % 6 === 5) {
      const balances = [await balance(asha, own.joint), await balance(ravi, own.joint), await familyBalance(asha, 'HDFC Joint'), await familyBalance(ravi, 'HDFC Joint')]
      expect(new Set(balances).size, `step ${step}: ${balances}`).toBe(1)
      expect(await cash(asha)).toBe(balances[0] + await balance(asha, own.asha))
      expect(await cash(ravi)).toBe(balances[0] + await balance(ravi, own.ravi))
      // Nothing is pending, so the month closes at what they have now.
      expect([await closing(asha), await closing(ravi)], `closing at step ${step}`).toEqual([await cash(asha), await cash(ravi)])
    }
  }
  const before = await balance(asha, own.joint)
  const theirs = await balance(ravi, own.ravi)
  await stop(ravi, own.joint)
  expect(await balance(asha, own.joint)).toBe(before)
  expect([await closing(asha), await closing(ravi)]).toEqual([await cash(asha), await cash(ravi)])
  expect(await cash(ravi)).toBe(theirs)
}, 60000)
