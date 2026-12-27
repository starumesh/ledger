import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { canBePlanned, countsIn, firstShort, groupPlans, monthEnds, plannedCategories, plannedDraft, plannedTwin, readyToConfirm, suggestEveryday, timePassed, type Outlook, type OutlookRule, type Planned } from '../src/domain/comingUp'
import { formatPaise } from '../src/domain/money'

const plan = (extra: Partial<Planned> = {}): Planned => ({ id: 'p', note: 'Goa trip', month: '2027-02-01', day: null, category: 'Travel', amount: '45000.00', putOff: false, ...extra })
const rule = (extra: Partial<OutlookRule>): OutlookRule => ({ kind: 'expense', cadence: 'monthly', startDate: '2026-06-05', endDate: null, dayOfMonth: 5, amount: '100.00', addedThrough: '2027-01-31', billingDay: null, dueDay: null, ...extra })

describe('when something in Coming up is ready', () => {
  it('waits for its day, or for the 1st when only the month is known', () => {
    expect([readyToConfirm(plan({ day: 14 }), '2027-02-13'), readyToConfirm(plan({ day: 14 }), '2027-02-14')]).toEqual([false, true])
    expect([readyToConfirm(plan(), '2027-01-31'), readyToConfirm(plan(), '2027-02-01')]).toEqual([false, true])
    expect(readyToConfirm(plan({ putOff: true }), '2027-02-10')).toBe(false)
  })

  it('stays until its month ends, and for at least a week', () => {
    expect([timePassed(plan({ day: 3 }), '2027-02-28'), timePassed(plan({ day: 3 }), '2027-03-01')]).toEqual([false, true])
    expect([timePassed(plan({ day: 27 }), '2027-03-06'), timePassed(plan({ day: 27 }), '2027-03-07')]).toEqual([false, true])
    expect(countsIn(plan({ day: 27 }), '2027-03-02')).toBe('2027-03-01')
  })

  it('lists by month, and keeps what has passed apart', () => {
    const { months, passed } = groupPlans([plan({ id: 'any' }), plan({ id: 'day', day: 9 }), plan({ id: 'old', month: '2026-11-01' }), plan({ id: 'jan', month: '2027-01-01' })], '2026-12-27')
    expect(months.map((group) => [group.month, group.plans.map((item) => item.id)])).toEqual([['2027-01-01', ['jan']], ['2027-02-01', ['day', 'any']]])
    expect(passed.map((item) => item.id)).toEqual(['old'])
  })
})

describe('what each month ends with', () => {
  const today = '2026-12-27'
  const flat = (extra: Partial<Outlook> = {}): Outlook => ({
    closing: '1000.00', overdue: '0.00', everyday: null, spent: [], rules: [],
    months: ['01', '02', '03', '04', '05', '06'].map((month) => ({ month: `2027-${month}-01`, opening: '500.00', closing: '700.00' })), ...extra,
  })
  const shown = (outlook: Outlook, plans: Planned[] = []) => [...monthEnds(outlook, plans, today).values()].map((value) => Number(formatPaise(value)))

  it('starts from the projected closing and carries each month into the next', () => {
    expect(shown(flat())).toEqual([1000, 1200, 1400, 1600, 1800, 2000, 2200])
    expect(shown(flat({ overdue: '300.00' }))[0]).toBe(700)
  })

  it('takes off everyday spending from next month', () => {
    expect(shown(flat({ everyday: '150.00' })).slice(0, 3)).toEqual([1000, 1050, 1100])
  })

  it('counts each expense once, in its own month, and only with an amount', () => {
    const plans = [plan({ amount: '900.00' }), plan({ id: 'b', month: '2026-12-01', amount: '100.00' }), plan({ id: 'c', amount: '' }), plan({ id: 'd', month: '2026-11-01', amount: '5000.00' })]
    expect(shown(flat(), plans)).toEqual([900, 1100, 400, 600, 800, 1000, 1200])
    expect(firstShort(monthEnds(flat(), [plan({ amount: '2000.00' })], today))).toBe('2027-02-01')
    expect(firstShort(monthEnds(flat(), [], today))).toBe(null)
  })

  it('adds repeating entries only after the last day they were added through, and until they end', () => {
    expect(shown(flat({ rules: [rule({})] }))).toEqual([1000, 1200, 1300, 1400, 1500, 1600, 1700])
    expect(shown(flat({ rules: [rule({ endDate: '2027-03-31', kind: 'income' })] }))).toEqual([1000, 1200, 1500, 1800, 2000, 2200, 2400])
    expect(shown(flat({ rules: [rule({ cadence: 'yearly', startDate: '2026-04-10', dayOfMonth: 10 })] }))).toEqual([1000, 1200, 1400, 1600, 1700, 1900, 2100])
  })

  it('counts a repeating card payment when its bill is due', () => {
    // Bought on 5 February after the bill of the 3rd, so it is on the March bill, which is due on 20 March.
    expect(shown(flat({ rules: [rule({ billingDay: 3, dueDay: 20 })] }))).toEqual([1000, 1200, 1400, 1500, 1600, 1700, 1800])
  })

  it('suggests the middle of the last three months', () => {
    expect(suggestEveryday(['31240.00', '90000.00', '28010.50'])).toBe('31200')
    expect(suggestEveryday(['0.00', '0.00', '5000.00'])).toBe('')
  })
})

describe('adding it to the ledger', () => {
  it('fills in what is known and leaves the date open', () => {
    expect(plannedDraft(plan())).toMatchObject({ type: 'Travel', flow: 'expense', notes: 'Goa trip', amount: '45000', date: '', status: 'pending' })
    expect(plannedDraft(plan({ day: 4, category: '', amount: '' }))).toMatchObject({ type: 'Expense', date: '2027-02-04', amount: '' })
  })

  it('can only become an expense', () => {
    expect(['Rent', 'Card expense', 'Mutual fund / SIP'].map((type) => canBePlanned(type, ''))).toEqual([true, true, true])
    expect(['Salary', 'Loan EMI', 'Card bill payment', 'Receivable', 'Refund'].map((type) => canBePlanned(type, ''))).toEqual([false, false, false, false, false])
    const names = plannedCategories([{ name: 'Travel', kind: 'expense', enabled: true, isSystem: false }, { name: 'Bonus', kind: 'income', enabled: true, isSystem: false }, { name: 'Fuel', kind: 'expense', enabled: false, isSystem: true }]).map((option) => option.name)
    expect(names[0]).toBe('Travel')
    expect(names).toContain('Insurance')
    for (const name of ['Bonus', 'Fuel', 'Salary', 'Card expense', 'Loan EMI']) expect(names).not.toContain(name)
  })

  it('points out the same expense typed in by hand', () => {
    const entry = { id: 'e', name: 'Travel', notes: 'goa trip ', amount: '41000.00', paymentMethod: 'bank', billingDate: '2027-02-09', dueDate: null }
    expect(plannedTwin(plan(), [entry])).toEqual({ date: '2027-02-09', amount: '41000.00' })
    expect(plannedTwin(plan(), [{ ...entry, notes: 'Hotel', amount: '45000.00' }])).not.toBe(null)
    expect(plannedTwin(plan(), [{ ...entry, notes: 'Hotel' }])).toBe(null)
    expect(plannedTwin(plan(), [{ ...entry, billingDate: '2027-03-09' }])).toBe(null)
  })
})

const db = new PGlite()
const file = '20270102090000_coming_up.sql'
const [asha, ravi, newcomer] = ['1', '2', '3'].map((digit) => `${digit.repeat(8)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(12)}`)
async function as<T = Record<string, any>>(user: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(`select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`)
  try {
    return (await db.query<T>(sql, params)).rows
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`)
  }
}
let bank: string
let card: string
/** The database's own today, because the projected closing goes by that. */
let today: string
const day = (months: number, date: number) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + months, date)).toISOString().slice(0, 10)
const id = async (user: string, sql: string) => (await as<{ id: string }>(user, `${sql} returning id`))[0].id
const planned = (user = asha, note = 'Goa trip') => id(user, `insert into planned_expenses (note, month, amount) values ('${note}', '${day(1, 1)}', 4500)`)
const entry = (extra = {}) => JSON.stringify({ name: 'Travel', amount: '4500.00', payment_method: 'bank', account_id: bank, billing_date: day(0, 1), notes: 'Goa trip', ...extra })
const add = (plan: string, expense: string, body = entry(), paid: string | null = null, user = asha) => as(user, 'select add_planned_expense($1, $2, $3, $4, $5)', [plan, expense, body, paid, bank])
const count = async (table: string, one: string) => (await as(asha, `select id from ${table} where id = $1`, [one])).length
const outlook = async () => (await as(asha, 'select coming_up_outlook($1) as v', [today]))[0].v
const closing = async (month: string) => (await as(asha, `select month_report($1)->'projection'->>'closing' as v`, [month]))[0].v

beforeAll(async () => {
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema if not exists auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
  `)
  for (const name of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${name}`, 'utf8'))
  await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  await db.exec(`insert into auth.users values ('${asha}', 'a@x.y', '{"username":"asha"}'), ('${ravi}', 'r@x.y', '{"username":"ravi"}'), ('${newcomer}', 'n@x.y', '{"username":"newcomer"}'); update account_approvals set approved = user_id <> '${newcomer}'`)
  today = (await db.query<{ v: string }>('select current_date::text as v')).rows[0].v
  bank = await id(asha, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('Bank', 'bank', 90000, '${day(-6, 1)}')`)
  card = await id(asha, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('Ace', 'Ace', 1000, 8, 28)`)
}, 60000)
afterAll(() => db.close())

describe('keeping the list', () => {
  it('needs a note and a month, and takes only a day that the month has', async () => {
    const insert = (note: string, month: string, on: string) => as(asha, `insert into planned_expenses (note, month, day) values ('${note}', ${month}, ${on})`)
    await expect(insert(' ', `'2027-02-01'`, 'null')).rejects.toThrow(/check constraint/)
    await expect(insert('Trip', 'null', 'null')).rejects.toThrow(/not-null/)
    await expect(insert('Trip', `'2027-02-03'`, 'null')).rejects.toThrow(/check constraint/)
    await expect(insert('Trip', `'2027-02-01'`, '29')).rejects.toThrow(/check constraint/)
    await insert('Trip', `'2028-02-01'`, '29')
  })

  it('is seen only by its owner, and by nobody who is not approved', async () => {
    const own = await planned()
    for (const user of [ravi, newcomer]) {
      expect(await as(user, 'select * from planned_expenses')).toEqual([])
      expect(await as(user, `update planned_expenses set note = 'x' returning id`)).toEqual([])
      expect(await as(user, 'delete from planned_expenses returning id')).toEqual([])
    }
    await expect(planned(newcomer)).rejects.toThrow(/row-level security/)
    await expect(add(own, crypto.randomUUID(), entry({ account_id: null }), null, ravi)).rejects.toThrow('Planned expense not found')
    expect(await count('planned_expenses', own)).toBe(1)
  })

  it('changes no figure in the ledger', async () => {
    const before = await as(asha, 'select month_report($1) as v', [day(1, 1)])
    await planned()
    expect(await as(asha, 'select month_report($1) as v', [day(1, 1)])).toEqual(before)
  })
})

describe('moving to the ledger', () => {
  it('adds the entry, pays it and leaves the list in one step', async () => {
    const [own, expense] = [await planned(), crypto.randomUUID()]
    await add(own, expense, entry(), day(0, 1))
    expect([await count('planned_expenses', own), await count('expenses', expense)]).toEqual([0, 1])
    expect(await as(asha, 'select amount::text from expense_payments where expense_id = $1', [expense])).toEqual([{ amount: '4500.00' }])
  })

  it('adds nothing when the same save is tried again, or from a second device', async () => {
    const [own, expense, other] = [await planned(), crypto.randomUUID(), crypto.randomUUID()]
    await add(own, expense)
    await add(own, expense)
    await expect(add(own, other)).rejects.toThrow('Planned expense not found')
    expect([await count('expenses', expense), await count('expenses', other)]).toEqual([1, 0])
  })

  it('stays in the list when the entry cannot be saved', async () => {
    const [own, expense] = [await planned(), crypto.randomUUID()]
    await expect(add(own, expense, entry({ amount: '0' }))).rejects.toThrow()
    expect([await count('planned_expenses', own), await count('expenses', expense)]).toEqual([1, 0])
  })
})

describe('the months ahead', () => {
  it('starts from the closing that the Ledger shows, and gives what every later month adds', async () => {
    const data = await outlook()
    expect(data.closing).toBe(await closing(day(0, 1)))
    expect(data.months.map((item: { month: string }) => item.month)).toEqual([1, 2, 3, 4, 5, 6].map((step) => day(step, 1)))
    expect(data.months[1].closing).toBe(await closing(day(2, 1)))
    expect(data.everyday).toBe(null)
  })

  it('counts unpaid bills from earlier months once, whichever way they are paid', async () => {
    const overdue = async () => Number((await outlook()).overdue)
    const before = await overdue()
    const late = await id(asha, `insert into expenses (name, amount, payment_method, billing_date, due_date, account_id) values ('Rent', 1000, 'bank', '${day(-1, 3)}', '${day(-1, 3)}', '${bank}')`)
    await as(asha, `insert into expenses (name, amount, payment_method, card_id, purchase_date, billing_date, due_date) values ('Shoes', 700, 'credit_card', '${card}', '${day(-2, 3)}', '${day(-2, 8)}', '${day(-1, 28)}')`)
    expect(await overdue() - before).toBe(1700)
    const start = Number((await outlook()).closing) - await overdue()
    // Once it is paid, the closing has it and the overdue figure does not.
    await as(asha, 'select record_expense_payment($1, 1000, $2, $3)', [late, today, bank])
    expect(await overdue() - before).toBe(700)
    expect(Number((await outlook()).closing) - await overdue()).toBe(start)
  })

  it('comes to the same whether repeating entries are added yet or not', async () => {
    await as(asha, `insert into recurring_rules (kind, cadence, start_date, day_of_month, added_through, name, amount, account_id, payment_method) values ('expense', 'monthly', '${day(1, 5)}', 5, '${day(1, 4)}', 'Gym', 800, '${bank}', 'bank')`)
    await as(asha, `insert into recurring_rules (kind, cadence, start_date, day_of_month, added_through, name, amount, card_id, payment_method) values ('expense', 'monthly', '${day(1, 5)}', 5, '${day(1, 4)}', 'Music', 90, '${card}', 'credit_card')`)
    const ends = async () => {
      const { rules, ...data } = await outlook()
      return [...monthEnds({ ...data, rules: rules.map((row: any): OutlookRule => ({ kind: row.kind, cadence: row.cadence, startDate: row.start_date, endDate: row.end_date, dayOfMonth: row.day_of_month, amount: row.amount, addedThrough: row.added_through, billingDay: row.billing_day, dueDay: row.due_day })) }, [], today)]
    }
    const before = await ends()
    await as(asha, 'select add_recurring_entries($1)', [today])
    expect((await as(asha, `select 1 from expenses where name = 'Gym'`)).length).toBe(1)
    expect(await ends()).toEqual(before)
    await as(asha, 'select add_recurring_entries($1)', [day(3, 1)])
    expect(await ends()).toEqual(before)
  })

  it('keeps the everyday amount to its owner', async () => {
    await as(asha, `update dashboard_preferences set everyday_spending = 30000 where user_id = '${asha}'`)
    expect((await outlook()).everyday).toBe('30000.00')
    expect((await as(ravi, 'select coming_up_outlook($1) as v', [today]))[0].v.everyday).toBe(null)
  })
})
