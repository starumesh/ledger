import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { cardCycle } from '../src/domain/cardPurchase'
import { canRepeat, changedSchedule, confirmDate, isInvestmentRule, loanAlreadyRepeating, monthlyInto, nextDue, nextOnDay, occurrences, repeatsOn, scheduleError, whereToManage, type RecurringRule, waitingEntries, type RecurringMarks } from '../src/domain/recurring'

const expense = (id: string, extra = {}) => ({ id, name: 'Rent', notes: null, amount: '20000.00', amountPaid: '0.00', paymentMethod: 'bank', billingDate: '2026-12-05', dueDate: '2026-12-05', accountId: 'a', cardId: null, ...extra })
const marksOf = (expenses: [string, boolean][]): RecurringMarks => ({ expenses: new Map(expenses), income: new Map() })

describe('what waits to be confirmed', () => {
  it('lists unpaid entries only in their own month, also once that has passed', () => {
    const rows = [expense('nov', { dueDate: '2026-11-05' }), expense('dec'), expense('jan', { dueDate: '2027-01-05' }), expense('paid', { amountPaid: '20000.00' }), expense('done')]
    const marks = marksOf([['nov', true], ['dec', true], ['jan', true], ['paid', true], ['done', false]])
    const ids = (month: string) => waitingEntries(rows, [], marks, undefined, month).map((entry) => entry.id)
    expect(ids('2026-12-01')).toEqual(['dec'])
    expect(ids('2026-11-01')).toEqual(['nov'])
    expect(ids('2027-01-01')).toEqual(['jan'])
  })

  it('points out an entry typed in by hand for the same money', () => {
    const twin = (other: object, own: object = {}) => waitingEntries([expense('dec', own), expense('hand', { dueDate: '2026-12-03', ...other })], [], marksOf([['dec', true]]), undefined, '2026-12-01')[0].twin
    expect(twin({})).toEqual({ date: '2026-12-03', amount: '20000.00' })
    expect(twin({ amount: '300.00' })).toBe(null)
    expect(twin({ notes: 'Shop' }, { notes: 'Flat' })).toBe(null)
    expect(twin({ notes: 'flat', amount: '21000.00' }, { notes: 'Flat' })).not.toBe(null)
    expect(twin({ dueDate: '2026-11-03' })).toBe(null)
  })

  it('records an entry on its own day, but never ahead of today', () => {
    expect(confirmDate({ date: '2026-12-05' }, '2026-12-26')).toBe('2026-12-05')
    expect(confirmDate({ date: '2027-01-05' }, '2026-12-26')).toBe('2026-12-26')
  })

  it('leaves out types that the loan or the card brings, and warns about a loan that looks the same', () => {
    expect(['Rent', 'Mutual fund / SIP', 'Card expense', 'Salary', 'Gym'].every((type) => canRepeat(type, ''))).toBe(true)
    expect(['Loan EMI', 'Card bill payment', 'Receivable', 'Refund'].some((type) => canRepeat(type, ''))).toBe(false)
    const loans = [{ name: 'Car', emiAmount: '9000.00', status: 'active' }]
    expect(loanAlreadyRepeating(loans, { type: 'Other expense', notes: '', amount: '9000' })?.name).toBe('Car')
    expect(loanAlreadyRepeating(loans, { type: 'EMI', notes: '', amount: '5' })?.name).toBe('Car')
    expect(loanAlreadyRepeating(loans, { type: 'Rent', notes: '', amount: '20000' })).toBeUndefined()
  })

  it('sends each kind to its own place', () => {
    const place = (name: string, kind: 'expense' | 'income' = 'expense', investmentId: string | null = null) => whereToManage({ name, kind, investmentId })
    expect(['Mutual fund / SIP', 'PPF', 'Recurring deposit (RD)'].every((name) => isInvestmentRule({ name, kind: 'expense', investmentId: null }))).toBe(true)
    expect([place('Gym', 'expense', 'h'), place('Dividend', 'income')].every((text) => text.includes('Investments screen'))).toBe(true)
    expect([place('Rent'), place('Subscription'), place('Salary', 'income')]).toEqual(['Recurring entries in Settings', 'Recurring entries in Settings', 'Recurring entries in Settings'])
  })

  it('works out what goes into a holding from its repeating payments first', () => {
    const rule = (extra: Partial<RecurringRule>): RecurringRule => ({ id: 'r', kind: 'expense', cadence: 'monthly', startDate: '2026-12-05', endDate: null, dayOfMonth: 5, name: 'Mutual fund / SIP', amount: '5000.00', notes: null, accountId: null, cardId: null, investmentId: 'h', enabled: true, ...extra })
    const into = (...rules: RecurringRule[]) => monthlyInto({ id: 'h', monthlyAmount: '3000' }, rules, '2026-12-26')
    expect(into()).toBe('3000')
    expect(into(rule({}), rule({ amount: '1500.50' }))).toBe('6500.50')
    expect(into(rule({ enabled: false }), rule({ investmentId: 'x' }))).toBe('3000')
    expect(into(rule({ endDate: '2026-12-25' }))).toBe('')
  })

  it('finds the next payment day, also in shorter months', () => {
    expect([nextOnDay(26, '2026-12-26'), nextOnDay(5, '2026-12-26'), nextOnDay(31, '2027-02-10')]).toEqual(['2026-12-26', '2027-01-05', '2027-02-28'])
  })

  it('falls every 1, 3, 6 or 12 months, on the last day of shorter months', () => {
    const on = (cadence: RecurringRule['cadence'], startDate = '2026-08-31') => occurrences({ cadence, startDate, dayOfMonth: 31 }, '2026-10-01', '2027-08-31')
    expect(on('quarterly')).toEqual(['2026-11-30', '2027-02-28', '2027-05-31', '2027-08-31'])
    expect(on('half_yearly')).toEqual(['2027-02-28', '2027-08-31'])
    expect(on('yearly')).toEqual(['2027-08-31'])
    expect(on('monthly')).toHaveLength(11)
    expect(nextDue({ cadence: 'half_yearly', startDate: '2026-03-10', dayOfMonth: 10 }, '2026-12-26')).toBe('2027-03-10')
    expect(repeatsOn({ cadence: 'yearly', startDate: '2026-06-10', dayOfMonth: 10 })).toBe('Every year on 10 Jun')
    expect(repeatsOn({ cadence: 'half_yearly', startDate: '2026-09-10', dayOfMonth: 10 })).toBe('Every 6 months on 10 Mar and 10 Sep')
    expect(repeatsOn({ cadence: 'quarterly', startDate: '2026-12-05', dayOfMonth: 5 })).toBe('Every 3 months on 5 Mar, 5 Jun, 5 Sep and 5 Dec')
  })

  it('moves to new dates only when the schedule was changed', () => {
    const rule = { cadence: 'yearly' as const, startDate: '2026-06-10', dayOfMonth: 10 }
    const today = '2026-12-26'
    expect(changedSchedule(rule, { cadence: 'yearly', day: '10', next: '2027-06-10' }, today).next).toBeNull()
    expect(changedSchedule(rule, { cadence: 'yearly', day: '10', next: '2027-07-01' }, today)).toEqual({ cadence: 'yearly', next: '2027-07-01', dayOfMonth: 1 })
    expect(changedSchedule(rule, { cadence: 'monthly', day: '5', next: '' }, today)).toEqual({ cadence: 'monthly', next: '2027-01-05', dayOfMonth: 5 })
    expect(changedSchedule({ ...rule, cadence: 'monthly' }, { cadence: 'monthly', day: '7', next: '' }, today)).toEqual({ cadence: 'monthly', next: null, dayOfMonth: 7 })
    expect(scheduleError({ cadence: 'quarterly', day: '', next: '2026-12-25' }, today)).toContain('past')
  })

  it('says when it repeats', () => {
    expect([1, 2, 3, 11, 22, 31].map((day) => repeatsOn({ cadence: 'monthly', dayOfMonth: day, startDate: '2026-01-01' }).split(' ').pop())).toEqual(['1st', '2nd', '3rd', '11th', '22nd', '31st'])
  })
})

describe('recurring entries in the database', () => {
  const user = '11111111-1111-1111-1111-111111111111'
  const other = '22222222-2222-2222-2222-222222222222'
  const account = 'aaaaaaaa-0000-0000-0000-000000000000'
  const today = '2026-12-26'
  let db: PGlite
  const actAs = (who: string) => db.exec(`select set_config('request.jwt.claim.sub', '${who}', false)`)
  const one = async <T>(sql: string): Promise<T> => (await db.query<{ value: T }>(sql)).rows[0]?.value
  const days = async (where = 'true') => (await db.query<{ value: string }>(`select recurring_on::text as value from expenses where recurring_rule_id is not null and ${where} order by recurring_on`)).rows.map((row) => row.value)
  const add = (day = today) => db.exec(`select add_recurring_entries('${day}')`)
  /** Saves one entry and makes it repeat. Gives back the rule. */
  const repeat = async (values: { due?: string; amount?: number; notes?: string; end?: string } = {}) => {
    const due = values.due ?? '2026-12-05'
    const id = await one<string>(`insert into expenses (name, amount, payment_method, billing_date, due_date, account_id, notes) values ('Rent', ${values.amount ?? 20000}, 'bank', '${due}', '${due}', '${account}', ${values.notes ? `'${values.notes}'` : 'null'}) returning id as value`)
    await db.exec(`select repeat_entry('expense', '${id}', ${values.end ? `'${values.end}'` : 'null'}, '${today}')`)
    return one<string>(`select recurring_rule_id as value from expenses where id = '${id}'`)
  }
  const change = (rule: string, values: { amount?: number; day?: number; end?: string; enabled?: boolean; on?: string } = {}) =>
    db.exec(`select change_recurring('${rule}', ${values.amount ?? 20000}, ${values.day ?? 5}, '', '${account}', null, ${values.end ? `'${values.end}'` : 'null'}, ${values.enabled ?? true}, '${values.on ?? today}')`)

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;`)
    const files = readdirSync('supabase/migrations').sort()
    const run = (file: string) => db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
    const mine = '20261228090000_recurring_entries.sql'
    for (const file of files.filter((file) => file < mine)) await run(file)
    // A rule and entries from the earlier version, one of them in the past.
    await db.exec(`
      insert into auth.users values ('${user}', 'a@example.com', '{"username":"usera"}'), ('${other}', 'b@example.com', '{"username":"userb"}');
      insert into recurring_rules (id, user_id, kind, cadence, start_date, name, payment_method, amount) values ('${account}', '${other}', 'expense', 'monthly', '2020-01-31', 'Old', 'bank', 10);
      insert into expenses (user_id, recurring_rule_id, name, amount, payment_method, billing_date, due_date) values
        ('${other}', '${account}', 'Old', 10, 'bank', '2020-01-31', '2020-01-31'), ('${other}', '${account}', 'Old', 10, 'bank', '2090-01-31', '2090-01-31');`)
    await run(mine)
    // The files that are pasted in by hand can be run again.
    for (const file of files.filter((file) => file >= '20261225')) await run(file)
    await db.exec(`grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated; set role authenticated;`)
    await actAs(user)
    await db.exec(`insert into financial_accounts (id, name, kind, opening_balance, opening_on) values ('${account}', 'Bank', 'bank', 100000, '2026-01-01')`)
  }, 60000)

  beforeEach(async () => {
    await actAs(user)
    await db.exec('delete from expenses; delete from income_entries; delete from recurring_rules; delete from loans')
  })

  it('carries over rules from the earlier version without adding their past again', async () => {
    await actAs(other)
    await add()
    expect((await db.query(`select to_confirm from expenses order by due_date`)).rows).toEqual([{ to_confirm: false }, { to_confirm: true }])
  })

  it('adds one entry a month through next month, waiting to be confirmed', async () => {
    await repeat({ due: '2026-12-31' })
    await add()
    expect(await days('to_confirm')).toEqual(['2027-01-31'])
    await add('2027-02-10')
    expect(await days('to_confirm')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31'])
  })

  it('counts each month once in the projected closing, before and after it is confirmed', async () => {
    await repeat()
    const january = () => one<string>(`select month_report('2027-01-01')->'projection'->>'cashExpenses' as value`)
    expect(await january()).toBe('20000.00')
    await db.exec(`select record_expense_payment(id, amount, '2027-01-05', '${account}') from expenses where to_confirm`)
    expect(await january()).toBe('20000.00')
  })

  it('does not bring back a skipped month', async () => {
    const rule = await repeat()
    await db.exec(`delete from expenses where to_confirm`)
    await add()
    await change(rule, { amount: 21000 })
    expect(await days('to_confirm')).toEqual([])
    await add('2027-01-02')
    expect(await days('to_confirm')).toEqual(['2027-02-05'])
  })

  it('takes over a matching entry already typed in for the month', async () => {
    await db.exec(`insert into expenses (name, amount, payment_method, billing_date, account_id) values ('rent ', 20000, 'upi', '2027-01-02', '${account}')`)
    await repeat()
    expect(await one(`select count(*)::int as value from expenses where billing_date >= '2027-01-01'`)).toBe(1)
    expect(await days('to_confirm')).toEqual([])
  })

  it('stops after the end date, and carries on when it moves', async () => {
    const rule = await repeat({ end: '2027-02-05' })
    await add('2027-05-01')
    expect(await days()).toEqual(['2026-12-05', '2027-01-05', '2027-02-05'])
    await change(rule, { end: '2027-01-20' })
    expect(await days()).toEqual(['2026-12-05', '2027-01-05'])
    await change(rule, { end: '2027-03-31' })
    await add('2027-05-01')
    expect(await days()).toEqual(['2026-12-05', '2027-01-05', '2027-02-05', '2027-03-05'])
  })

  it('applies a change to what is not confirmed yet, in either direction of the month', async () => {
    const rule = await repeat({ due: '2026-12-10' })
    await change(rule, { amount: 22000, day: 3 })
    expect(await days('amount = 22000')).toEqual(['2027-01-03'])
    await db.exec(`select record_expense_payment(id, amount, '2026-12-26', '${account}') from expenses where to_confirm`)
    await change(rule, { amount: 23000, day: 20 })
    expect(await days("recurring_on >= '2027-01-01'")).toEqual(['2027-01-03'])
  })

  it('moves waiting entries to another investment, and leaves confirmed ones', async () => {
    const rule = await repeat({ due: '2026-12-10' })
    const holding = await one<string>(`insert into investments (user_id, kind, name) values ('${user}', 'sip', 'Index fund') returning id as value`)
    await db.exec(`update recurring_rules set investment_id = '${holding}' where id = '${rule}'`)
    await change(rule, { day: 10 })
    expect(await days(`investment_id = '${holding}'`)).toEqual(['2027-01-10'])
    expect(await days('investment_id is null')).toEqual(['2026-12-10'])
  })

  it('does not fill in months that were paused', async () => {
    const rule = await repeat()
    await change(rule, { enabled: false })
    await add('2027-04-10')
    expect(await days('to_confirm')).toEqual([])
    await change(rule, { on: '2027-04-10' })
    expect(await days('to_confirm')).toEqual(['2027-05-05'])
  })

  it('keeps confirmed entries when it is removed', async () => {
    const rule = await repeat()
    await db.exec(`select remove_recurring('${rule}', '${today}')`)
    expect(await one(`select count(*)::int as value from expenses`)).toBe(1)
    expect(await one(`select count(*)::int as value from recurring_rules`)).toBe(0)
  })

  it('puts a card subscription on the right bill', async () => {
    for (const [on, billing, due] of [['2027-01-31', 30, 5], ['2027-02-28', 30, 5], ['2026-12-10', 15, 28], ['2026-12-20', 15, 15]] as const) {
      const row = (await db.query<{ billDate: string; dueDate: string }>(`select bill_date::text as "billDate", due_date::text as "dueDate" from card_bill_dates('${on}', ${billing}, ${due})`)).rows[0]
      expect(row).toEqual(cardCycle(on, billing, due))
    }
    const card = await one<string>(`insert into credit_cards (name, billing_day, due_day) values ('Visa', 30, 5) returning id as value`)
    const id = await one<string>(`insert into expenses (name, amount, payment_method, card_id, purchase_date, billing_date, due_date, notes) values ('Card expense', 199, 'credit_card', '${card}', '2026-12-31', '2027-01-30', '2027-02-05', 'Music') returning id as value`)
    await db.exec(`select repeat_entry('expense', '${id}', null, '${today}')`)
    await add('2027-01-31')
    expect((await db.query(`select purchase_date::text as bought, due_date::text as due from expenses where to_confirm order by 1`)).rows).toEqual([{ bought: '2027-01-31', due: '2027-03-05' }, { bought: '2027-02-28', due: '2027-03-05' }])
  })

  it('moves a subscription from a card to an account, and takes over the same one typed in on the card', async () => {
    const card = await one<string>(`insert into credit_cards (name, billing_day, due_day) values ('Amex', 15, 5) returning id as value`)
    await db.exec(`insert into expenses (name, amount, payment_method, card_id, purchase_date, billing_date, notes) values ('Card expense', 649, 'credit_card', '${card}', '2026-12-20', '2027-01-15', 'netflix')`)
    const rule = await one<string>(`insert into recurring_rules (kind, cadence, start_date, day_of_month, added_through, name, amount, card_id, payment_method, notes)
      values ('expense', 'monthly', '2026-12-21', 21, '2026-12-20', 'Subscription', 649, '${card}', 'credit_card', 'Netflix') returning id as value`)
    await add()
    expect(await days('to_confirm')).toEqual(['2027-01-21'])
    expect(await one(`select count(*)::int as value from expenses`)).toBe(2)
    await change(rule, { amount: 700, day: 21 })
    expect(await one(`select payment_method || account_id as value from expenses where to_confirm`)).toBe(`bank${account}`)
  })

  it('adds a yearly one only when it is due', async () => {
    await db.exec(`insert into recurring_rules (kind, cadence, start_date, added_through, name, amount, account_id, payment_method) values ('expense', 'yearly', '2026-02-10', '2026-11-30', 'Subscription', 999, '${account}', 'bank')`)
    await add()
    expect(await days()).toEqual([])
    await add('2027-01-05')
    expect(await days()).toEqual(['2027-02-10'])
  })

  it('repeats an entry every 3, 6 or 12 months from its own date', async () => {
    const start = async (cadence: string, due: string) => {
      const id = await one<string>(`insert into expenses (name, amount, payment_method, billing_date, due_date, account_id, notes) values ('Insurance', 12000, 'bank', '${due}', '${due}', '${account}', '${cadence}') returning id as value`)
      await db.exec(`select repeat_entry_every('expense', '${id}', '${cadence}', null, '${today}')`)
    }
    await start('quarterly', '2026-10-31')
    await start('half_yearly', '2026-09-15')
    await start('yearly', '2026-01-20')
    expect(await days('to_confirm')).toEqual(['2027-01-20', '2027-01-31'])
    await add('2027-02-10')
    expect(await days(`to_confirm and notes = 'half_yearly'`)).toEqual(['2027-03-15'])
    await add('2027-11-05')
    expect(await days(`to_confirm and notes = 'quarterly'`)).toEqual(['2027-01-31', '2027-04-30', '2027-07-31', '2027-10-31'])
    await add('2027-12-05')
    expect(await days(`to_confirm and notes = 'yearly'`)).toEqual(['2027-01-20', '2028-01-20'])
  })

  it('changes how often it repeats, and keeps what is confirmed', async () => {
    const rule = await repeat({ due: '2026-12-05' })
    const every = (cadence: string, next: string | null, day: number, end = 'null') =>
      db.exec(`select change_recurring_every('${rule}', '${cadence}', ${next ? `'${next}'` : 'null'}, 20000, ${day}, '', '${account}', null, ${end}, true, '${today}')`)
    expect(await days()).toEqual(['2026-12-05', '2027-01-05'])
    await every('yearly', '2027-06-10', 10)
    expect(await days()).toEqual(['2026-12-05'])
    await add('2027-05-01')
    expect(await days()).toEqual(['2026-12-05', '2027-06-10'])
    await every('quarterly', '2027-01-20', 20, `'2027-05-01'`)
    await add('2027-09-01')
    expect(await days()).toEqual(['2026-12-05', '2027-01-20', '2027-04-20'])
    // The month already has an entry, so moving back to it does not add another.
    await every('monthly', '2026-12-28', 28)
    expect((await days()).filter((day) => day < '2027-01-01')).toEqual(['2026-12-05'])
  })

  it('repeats income', async () => {
    const id = await one<string>(`insert into income_entries (source, expected_amount, expected_date) values ('Salary', 90000, '2026-12-01') returning id as value`)
    await db.exec(`select repeat_entry('income', '${id}', null, '${today}')`)
    expect(await one(`select expected_date::text as value from income_entries where to_confirm`)).toBe('2027-01-01')
  })

  it("keeps out of other people's entries", async () => {
    const rule = await repeat()
    await actAs(other)
    await expect(change(rule)).rejects.toThrow('Recurring rule not found')
    await expect(db.exec(`select repeat_entry('expense', '${rule}', null, '${today}')`)).rejects.toThrow('Expense not found')
  })

  describe('a loan with an end date', () => {
    const newLoan = () => one<string>(`select create_loan('Car', 'Bank', '', 'other', 100000, 0, '2026-12-01', 12, 5000, '2026-12-01') as value`)
    const dues = async () => (await db.query<{ value: string }>(`select due_date::text || ' ' || emi_amount as value from loan_installments order by due_date`)).rows.map((row) => row.value)

    it('ends early or runs longer, with ordinary EMIs throughout', async () => {
      const loan = await newLoan()
      expect((await dues()).at(-1)).toBe('2027-11-01 45000.00')
      await db.exec(`select set_loan_end('${loan}', '2027-02-15', '${today}')`)
      expect(await dues()).toEqual(['2026-12-01 5000.00', '2027-01-01 5000.00', '2027-02-01 5000.00'])
      await db.exec(`select set_loan_end('${loan}', '2028-01-01', '${today}')`)
      expect(await dues()).toHaveLength(14)
      expect((await dues()).every((row) => row.endsWith(' 5000.00'))).toBe(true)
      await expect(db.exec(`select set_loan_end('${loan}', '2026-01-01', '${today}')`)).rejects.toThrow('out of range')
    })

    it('makes an EMI unpaid again when its payment is deleted', async () => {
      await newLoan()
      await db.exec(`select record_installment_payment(id, 5000, '2026-12-01', 'emi', '${account}') from loan_installments where installment_number = 1`)
      expect(await one(`select status as value from loan_installments where installment_number = 1`)).toBe('paid')
      await db.exec('delete from loan_installment_payments')
      expect(await one(`select status || amount_paid as value from loan_installments where installment_number = 1`)).toBe('upcoming0.00')
    })
  })
})
