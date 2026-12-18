import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildSchedule, projectionClosing } from '../src/domain/money'

const userA = '11111111-1111-1111-1111-111111111111'
const userB = '22222222-2222-2222-2222-222222222222'

let db: PGlite

function json<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T
}

async function asUser<T extends Record<string, unknown>>(userId: string, sql: string): Promise<T[]> {
  await db.exec(`select set_config('request.jwt.claim.sub', '${userId}', false); set role authenticated;`)
  try {
    const result = await db.query<T>(sql)
    return result.rows
  } finally {
    await db.exec('reset role;')
  }
}

async function asUserExec(userId: string, sql: string): Promise<void> {
  await db.exec(`select set_config('request.jwt.claim.sub', '${userId}', false); set role authenticated;`)
  try {
    await db.exec(sql)
  } finally {
    await db.exec('reset role;')
  }
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create schema if not exists auth;
    create table if not exists auth.users (
      id uuid primary key,
      email text,
      raw_user_meta_data jsonb
    );
    create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
  `)
  for (const file of [
    'supabase/migrations/20261218120000_schema.sql',
    'supabase/migrations/20261218120100_functions.sql',
    'supabase/migrations/20261218120200_rls.sql',
    'supabase/migrations/20261218130000_revoke_username_lookup.sql',
  ]) {
    await db.exec(readFileSync(file, 'utf8'))
  }
  await db.exec(`
    grant usage on schema auth to authenticated, anon;
    grant execute on function auth.uid() to authenticated, anon;
    insert into auth.users (id, email, raw_user_meta_data) values
      ('${userA}', 'a@example.com', '{"username":"usera","display_name":"User A"}'),
      ('${userB}', 'b@example.com', '{"username":"userb","display_name":"User B"}');
  `)
}, 60000)

describe('row level security', () => {
  it('lets user A write and keeps user B from reading, changing, deleting, or reusing the category', async () => {
    const account = await asUser<{ id: string }>(userA, `
      insert into financial_accounts (name, kind, opening_balance, opening_on)
      values ('Bank', 'bank', 100000, '2024-01-01') returning id::text as id
    `)
    const category = await asUser<{ id: string }>(userA, `select id::text as id from categories where name = 'Groceries'`)
    const expense = await asUser<{ id: string }>(userA, `
      insert into expenses (category_id, account_id, name, amount, payment_method, billing_date, due_date)
      values ('${category[0].id}', '${account[0].id}', 'Groceries', 2000, 'upi', '2024-01-15', '2024-01-15')
      returning id::text as id
    `)
    await asUser(userA, `
      insert into expenses (user_id, name, amount, payment_method, billing_date, due_date)
      values ('${userB}', 'Spoof', 10, 'cash', '2024-03-01', '2024-03-01')
    `)

    const seenByB = await asUser<{ count: string }>(userB, `select count(*)::text as count from expenses`)
    expect(seenByB[0].count).toBe('0')
    const updated = await asUser<{ count: string }>(userB, `
      with changed as (
        update expenses set notes = 'hacked' where id = '${expense[0].id}' returning id
      ) select count(*)::text as count from changed
    `)
    expect(updated[0].count).toBe('0')
    const deleted = await asUser<{ count: string }>(userB, `
      with changed as (
        delete from expenses where id = '${expense[0].id}' returning id
      ) select count(*)::text as count from changed
    `)
    expect(deleted[0].count).toBe('0')
    await expect(asUser(userB, `
      insert into expenses (category_id, name, amount, payment_method, billing_date, due_date)
      values ('${category[0].id}', 'Cross', 10, 'cash', '2024-03-02', '2024-03-02')
    `)).rejects.toThrow()

    const spoof = await db.query<{ user_id: string }>(`select user_id::text as user_id from expenses where name = 'Spoof'`)
    expect(spoof.rows[0].user_id).toBe(userA)
    await db.exec('set role anon')
    try {
      await expect(db.query('select * from expenses')).rejects.toThrow()
    } finally {
      await db.exec('reset role')
    }
  })
})

describe('financial rules in Postgres', () => {
  it('matches the schedule, partial principal rule, card settlement, receivables, and paid-later months', async () => {
    const account = await asUser<{ id: string }>(userA, `select id::text as id from financial_accounts where name = 'Bank'`)
    const accountId = account[0].id
    await asUserExec(userA, `
      insert into income_entries (account_id, source, expected_amount, actual_amount, expected_date, actual_date, status)
      values ('${accountId}', 'Salary', 20000, 20000, '2024-01-03', '2024-01-03', 'received');
      insert into credit_cards (name, bank, credit_limit, billing_day, due_day)
      values ('Regalia', 'HDFC', 200000, 2, 20);
    `)
    const card = await asUser<{ id: string }>(userA, `select id::text as id from credit_cards where name = 'Regalia'`)
    await asUserExec(userA, `
      insert into expenses (card_id, name, amount, payment_method, billing_date, due_date)
      values ('${card[0].id}', 'Shopping', 5000, 'credit_card', '2024-01-10', '2024-02-20');
      insert into card_statements (card_id, statement_date, due_date, total_due, minimum_due)
      values ('${card[0].id}', '2024-01-02', '2024-01-20', 5000, 500);
    `)
    const statement = await asUser<{ id: string }>(userA, `select id::text as id from card_statements`)
    await asUser(userA, `select record_card_payment('${statement[0].id}', 5000, '2024-01-20', '${accountId}')`)
    await asUser(userA, `
      insert into receivables (account_id, person_name, amount_lent, date_lent, expected_repayment_date)
      values ('${accountId}', 'Rahul', 4000, '2024-01-08', '2024-01-25')
    `)
    const receivable = await asUser<{ id: string }>(userA, `select id::text as id from receivables`)
    await asUser(userA, `select record_receivable_repayment('${receivable[0].id}', 1500, '2024-01-25', '${accountId}', '')`)

    const zeroLoan = await asUser<{ id: string }>(userA, `
      select create_loan('Friend loan', 'Friend', '', 'other', 1200, 0, '2024-01-01', 12, 100, '2024-01-05')::text as id
    `)
    const firstEmi = await asUser<{ id: string }>(userA, `
      select id::text as id from loan_installments
      where loan_id = '${zeroLoan[0].id}' and installment_number = 1
    `)
    await asUser(userA, `select record_installment_payment('${firstEmi[0].id}', 100, '2024-01-05', 'emi', '${accountId}')`)
    const groceries = await asUser<{ id: string }>(userA, `select id::text as id from expenses where name = 'Groceries'`)
    await asUser(userA, `select record_expense_payment('${groceries[0].id}', 2000, '2024-02-02', '${accountId}')`)

    const interestLoan = await asUser<{ id: string }>(userA, `
      select create_loan('Personal', 'Bank', 'LN1', 'personal', 12000, 12, '2024-06-01', 12, 1066.19, '2024-06-05')::text as id
    `)
    const sqlRows = await asUser<{
      installment_number: number
      due_date: string
      opening_principal: string
      principal_component: string
      interest_component: string
      emi_amount: string
      closing_principal: string
    }>(userA, `
      select installment_number, due_date::text as due_date, opening_principal::text, principal_component::text,
        interest_component::text, emi_amount::text, closing_principal::text
      from loan_installments where loan_id = '${interestLoan[0].id}' order by installment_number
    `)
    const expected = buildSchedule({ principal: '12000.00', annualRatePct: '12.00', emi: '1066.19', months: 12, firstDue: '2024-06-05' })
    expect(sqlRows).toHaveLength(expected.length)
    sqlRows.forEach((row, index) => {
      expect(Number(row.opening_principal)).toBeCloseTo(Number(expected[index].opening), 2)
      expect(Number(row.principal_component)).toBeCloseTo(Number(expected[index].principal), 2)
      expect(Number(row.interest_component)).toBeCloseTo(Number(expected[index].interest), 2)
      expect(row.due_date.slice(0, 10)).toBe(expected[index].dueDate)
    })
    const principalSum = sqlRows.reduce((sum, row) => sum + Number(row.principal_component), 0)
    expect(principalSum).toBeCloseTo(12000, 2)
    const unpaid = sqlRows.reduce((sum, row) => sum + Number(row.emi_amount), 0)
    const overview = json<Array<{ outstandingPrincipal: string; unpaidEmiSum: string }>>(
      (await asUser<{ loan_overview: unknown }>(userA, `select loan_overview() as loan_overview`))[0].loan_overview,
    )
    const personal = overview.find((loan) => loan.outstandingPrincipal === '12000.00')
    expect(personal?.unpaidEmiSum).not.toBe(personal?.outstandingPrincipal)
    expect(unpaid).toBeGreaterThan(12000)

    const interestInstallment = await asUser<{ id: string }>(userA, `
      select id::text as id from loan_installments where loan_id = '${interestLoan[0].id}' and installment_number = 1
    `)
    await asUser(userA, `select record_installment_payment('${interestInstallment[0].id}', 120, '2024-06-05', 'partial', '${accountId}')`)
    const applied = await asUser<{ principal_applied: string }>(userA, `
      select principal_applied::text as principal_applied from loan_installment_payments
      where installment_id = '${interestInstallment[0].id}'
    `)
    expect(Number(applied[0].principal_applied)).toBe(0)
    const outstanding = await asUser<{ value: string }>(userA, `select loan_outstanding('${interestLoan[0].id}', '2024-06-30')::text as value`)
    expect(Number(outstanding[0].value)).toBe(12000)

    const january = json<{
      incomeReceived: string
      expensesPaid: string
      expensesOverdue: string
      cardPurchases: string
      cardPayments: string
      emisDue: string
      loanOutstandingPrincipal: string
      receivablesOutstanding: string
      actualAvailableCash: string
      projection: { closing: string; opening: string; income: string; cashExpenses: string; lateExpenses: string; emis: string; lateEmis: string; cardDues: string; lateCard: string; lending: string; repayments: string }
    }>((await asUser<{ report: unknown }>(userA, `select month_report('2024-01-01') as report`))[0].report)
    expect(january.incomeReceived).toBe('20000.00')
    expect(january.expensesPaid).toBe('0.00')
    expect(january.expensesOverdue).toBe('2000.00')
    expect(january.cardPurchases).toBe('5000.00')
    expect(january.cardPayments).toBe('5000.00')
    expect(january.emisDue).toBe('100.00')
    expect(january.loanOutstandingPrincipal).toBe('1100.00')
    expect(january.receivablesOutstanding).toBe('2500.00')
    expect(january.actualAvailableCash).toBe('112400.00')
    expect(january.projection.closing).toBe(projectionClosing({
      opening: january.projection.opening,
      income: january.projection.income,
      cashExpenses: january.projection.cashExpenses,
      lateExpenses: january.projection.lateExpenses,
      emis: january.projection.emis,
      lateEmis: january.projection.lateEmis,
      cardDues: january.projection.cardDues,
      lateCard: january.projection.lateCard,
      lending: january.projection.lending,
      repayments: january.projection.repayments,
    }))
    expect(january.projection.closing).toBe('112900.00')

    const february = json<{ expensesPaid: string; projection: { lateExpenses: string; emis: string; closing: string } }>(
      (await asUser<{ report: unknown }>(userA, `select month_report('2024-02-01') as report`))[0].report,
    )
    expect(february.expensesPaid).toBe('2000.00')
    expect(february.projection.lateExpenses).toBe('2000.00')
    expect(february.projection.emis).toBe('100.00')
    expect(february.projection.closing).toBe('110300.00')

    const counts = await asUser<{ expenses: string; income: string }>(userA, `
      select (select count(*) from expenses)::text as expenses, (select count(*) from income_entries)::text as income
    `)
    expect(counts[0].expenses).toBe('3')
    expect(counts[0].income).toBe('1')
    const cards = json<Array<{ outstanding: string }>>((await asUser<{ cards: unknown }>(userA, `select card_overview() as cards`))[0].cards)
    expect(cards[0].outstanding).toBe('0.00')

    await asUser(userA, `select prepay_loan('${zeroLoan[0].id}', 100, '2024-03-01', '${accountId}')`)
    const afterPrepay = await asUser<{ value: string }>(userA, `select loan_outstanding('${zeroLoan[0].id}', '2024-03-31')::text as value`)
    expect(Number(afterPrepay[0].value)).toBe(1000)
    await asUser(userA, `select update_loan_terms('${zeroLoan[0].id}', 100, 0, 10)`)
    await asUser(userA, `select foreclose_loan('${interestLoan[0].id}', 12000, '2024-06-30', '${accountId}')`)
    const afterClose = await asUser<{ value: string }>(userA, `select loan_outstanding('${interestLoan[0].id}', '2024-06-30')::text as value`)
    expect(Number(afterClose[0].value)).toBe(0)
    const openRows = await asUser<{ count: string }>(userA, `
      select count(*)::text as count from loan_installments
      where loan_id = '${interestLoan[0].id}' and status not in ('foreclosed', 'paid')
    `)
    expect(openRows[0].count).toBe('0')
  })
})
