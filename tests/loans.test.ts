import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { closesIn, closingMonth, endAfter, lenderOf, readMonths } from '../src/domain/loanMonths'
import { buildSchedule } from '../src/domain/money'
import { parseRate } from '../src/lib/format'

it('reads a yearly rate, and a blank one as not entered', () => {
  expect(['', '9.25', ' 9.50 % ', '0', '100'].map(parseRate)).toEqual(['0', '9.25', '9.5', '0', '100'])
  expect(['-1', '101', 'nine', '9.12345', '9,5'].map(parseRate)).toEqual([null, null, null, null, null])
})

it('reads months left, and a blank field as not entered', () => {
  expect(['', ' 48 ', '1', '600'].map(readMonths)).toEqual([null, 48, 1, 600])
  expect(['0', '601', '-3', '4.5', 'ten'].map(readMonths)).toEqual([undefined, undefined, undefined, undefined, undefined])
})

it('calls the lender what its account is called now, or what was saved', () => {
  const accounts = [{ id: 'a', name: 'HDFC', lastFour: '4321' }]
  expect([{ lender: 'Old name', accountId: 'a' }, { lender: 'SBI', accountId: null }, { lender: 'Gone', accountId: 'b' }].map((loan) => lenderOf(loan, accounts))).toEqual(['HDFC ••4321', 'SBI', 'Gone'])
})

it('says which month a loan closes in, for what is saved and what is typed', () => {
  expect([['2030-11-30', 1], ['2030-11-05', 10], ['2027-02-28', 31], ['2027-01-04', 5]].map(([endDate, emiDueDay]) => closingMonth({ endDate: endDate as string, emiDueDay: emiDueDay as number }))).toEqual(['2030-11-01', '2030-10-01', '2027-02-01', '2026-12-01'])
  expect(['48', '12', '1', '', '4.5'].map((typed) => closesIn(typed, 12, '2027-11-01'))).toEqual(['Closes Nov 2030', 'Closes Nov 2027', 'Closes Dec 2026', '', ''])
})

describe('loans', () => {
  const user = '11111111-1111-1111-1111-111111111111'
  const other = '22222222-2222-2222-2222-222222222222'
  const bank = '33333333-3333-3333-3333-333333333333'
  const mine = '20270101090000_loan_fixes.sql'
  let db: PGlite
  /** The first of the month this many months from now, and the last day of the month before this one. */
  const first = (offset: number) => { const now = new Date(); return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)).toISOString().slice(0, 10) }
  const today = new Date().toISOString().slice(0, 10)
  const one = async <T = string>(sql: string) => (await db.query<{ value: T }>(sql)).rows[0]?.value
  const actAs = (id: string) => db.exec(`select set_config('request.jwt.claim.sub', '${id}', false)`)
  const add = (loan: { amount?: number; rate?: number; emi?: number; end?: string } = {}) =>
    one(`select add_loan('Car', 'Bank', ${loan.amount ?? 100000}, ${loan.rate ?? 0}, ${loan.emi ?? 5000}, '${first(0)}', ${loan.end ? `'${loan.end}'` : 'null'}, '${today}') as value`)
  const change = (id: string, to: { emi?: number; rate?: number; end?: string | null }) =>
    db.exec(`select change_loan(id, name, lender, ${to.emi ?? 'emi_amount'}, ${to.rate ?? 'annual_interest_rate'}, ${to.end === undefined ? 'end_date' : to.end === null ? 'null' : `'${to.end}'`}, '${today}') from loans where id = '${id}'`)
  const pay = (id: string, number: number, amount: number, on = today) =>
    db.exec(`select record_installment_payment(id, ${amount}, '${on}', 'partial', '${bank}') from loan_installments where loan_id = '${id}' and installment_number = ${number}`)
  const emis = async (id: string) => (await db.query<{ due: string; emi: string; interest: string; principal: string; closing: string }>(`
    select due_date::text as due, emi_amount::text as emi, interest_component::text as interest, principal_component::text as principal, closing_principal::text as closing
    from loan_installments where loan_id = '${id}' order by due_date`)).rows
  const report = async (name: string) => (await one<Record<string, string>>(`select month_report('${first(0)}') as value`))[name]
  const old: Record<string, unknown> = {}

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create role anon nologin; create role authenticated nologin;
      create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`)
    const files = readdirSync('supabase/migrations').sort()
    const run = (file: string) => db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
    for (const file of files.filter((file) => file < mine)) await run(file)
    await db.exec(`
      insert into auth.users values ('${user}', 'a@example.com', '{"username":"usera"}'), ('${other}', 'b@example.com', '{"username":"userb"}');
      update account_approvals set approved = true;`)
    await actAs(user)
    await db.exec(`insert into financial_accounts (id, name, kind, opening_balance, opening_on) values ('${bank}', 'Bank', 'bank', 100000, '${first(-3)}')`)
    // Loans as Settings saved them before: no end date, with an end date, and one that 12 EMIs repay.
    const before = (amount: number) => one(`select create_loan('Old', 'Bank', '', 'other', ${amount}, 0, '${first(0)}', 12, 5000, '${first(0)}') as value`)
    old.open = await before(98000)
    old.ended = await before(98000)
    await db.exec(`select set_loan_end('${old.ended}', '${first(14)}', '${today}')`)
    old.short = await before(58000)
    old.huge = await before(9000000)
    await pay(old.open as string, 1, 5000)
    old.payments = await one(`select jsonb_agg(p) as value from loan_installment_payments p`)
    await actAs('')
    await run(mine)
    old.uid = await one(`select current_setting('request.jwt.claim.sub', true) as value`)
    await run(mine)
    await actAs(user)
    for (const kind of ['open', 'ended', 'short', 'huge']) old[`${kind}Emis`] = await emis(old[kind] as string)
    old.paymentsAfter = await one(`select jsonb_agg(p) as value from loan_installment_payments p`)
    await db.exec(`delete from loans; grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated; set role authenticated;`)
  }, 60000)

  beforeEach(async () => {
    await db.exec('reset role; delete from loans; set role authenticated;')
    await actAs(user)
  })

  it('repairs saved loans whose 12th EMI held everything still owed, and nothing else', () => {
    const amounts = (kind: string) => (old[`${kind}Emis`] as { emi: string }[]).map((row) => row.emi)
    expect(amounts('open')).toEqual([...Array(19).fill('5000.00'), '3000.00'])
    expect(amounts('ended')).toEqual(Array(15).fill('5000.00'))
    expect(amounts('short')).toEqual([...Array(11).fill('5000.00'), '3000.00'])
    expect(amounts('huge')).toHaveLength(12)
    expect(old.paymentsAfter).toEqual(old.payments)
    expect(old.uid).toBe('')
  })

  it('runs until the loan is repaid when there is no end date', async () => {
    const id = await add({ amount: 98000 })
    const rows = await emis(id)
    expect(rows.map((row) => row.emi)).toEqual([...Array(19).fill('5000.00'), '3000.00'])
    expect(await one(`select end_date::text as value from loans`)).toBe(first(19))
    await expect(add({ amount: 9000000, emi: 100 })).rejects.toThrow('more than 50 years')
    await expect(add({ amount: 100000, rate: 12, emi: 1000 })).rejects.toThrow('EMI does not cover interest')
    expect(await one<number>('select count(*)::int as value from loans')).toBe(1)
  })

  it('splits EMIs into interest and principal, and Insights counts the interest', async () => {
    const id = await add({ amount: 12000, rate: 12, emi: 1066.19 })
    const expected = buildSchedule({ principal: '12000.00', annualRatePct: '12', emi: '1066.19', months: 600, firstDue: first(0) })
    expect(await emis(id)).toEqual(expected.map((row) => ({ due: row.dueDate, emi: row.emi, interest: row.interest, principal: row.principal, closing: row.closing })))
    await pay(id, 1, 1066.19)
    expect([await report('emiInterest'), await report('emiPrincipal')]).toEqual(['120.00', '946.19'])
  })

  it('keeps ordinary EMIs up to a chosen end date, with interest', async () => {
    const id = await add({ amount: 100000, rate: 12, end: first(3) })
    const rows = await emis(id)
    expect(rows.map((row) => row.emi)).toEqual(Array(4).fill('5000.00'))
    expect(rows.slice(0, 2).map((row) => row.interest)).toEqual(['1000.00', '960.00'])
    await change(id, { end: null })
    expect((await emis(id)).at(-1)?.closing).toBe('0.00')
  })

  it('applies a rate added later to unpaid EMIs only', async () => {
    const id = await add({ amount: 100000 })
    await pay(id, 1, 5000)
    const count = (await emis(id)).length
    await change(id, { rate: 12 })
    const rows = await emis(id)
    expect(rows[0]).toMatchObject({ interest: '0.00', principal: '5000.00' })
    expect(rows[1]).toMatchObject({ interest: '950.00', principal: '4050.00' })
    expect(rows.length).toBeGreaterThan(count)
    expect(rows.at(-1)?.closing).toBe('0.00')
    expect(await report('emiInterest')).toBe('0.00')
    await expect(change(id, { rate: 90 })).rejects.toThrow('EMI does not cover interest')
  })

  it('leaves the schedule alone when only the name changes', async () => {
    const id = await add({ rate: 10 })
    const before = await one(`select jsonb_agg(i order by due_date) as value from loan_installments i`)
    await change(id, {})
    expect(await one(`select jsonb_agg(i order by due_date) as value from loan_installments i`)).toEqual(before)
  })

  it('takes a part-paid EMI into account', async () => {
    const id = await add({ amount: 100000, rate: 12 })
    await pay(id, 1, 3000)
    await change(id, { emi: 6000 })
    const rows = await emis(id)
    expect(rows[0]).toMatchObject({ emi: '5000.00', interest: '1000.00' })
    expect(rows[1]).toMatchObject({ emi: '6000.00', interest: '960.00' })
  })

  it('keeps interest after a loan statement', async () => {
    const id = await add({ amount: 100000, rate: 12 })
    await db.exec(`select apply_loan_statement('${id}', 5000, '${first(1)}', 5, 50000, '${today}')`)
    expect((await emis(id)).filter((row) => row.due >= first(1)).map((row) => row.interest).slice(0, 2)).toEqual(['500.00', '455.00'])
  })

  it('keeps balances and payments when a loan is deleted', async () => {
    const id = await add({ amount: 100000, rate: 12 })
    await pay(id, 1, 5000)
    await pay(id, 2, 2000)
    const figures = async () => [await one(`select cash_position('${today}')::text as value`), await report('emiPayments'), await report('emiInterest'), await one(`select net_worth_balances('${first(-1)}', '${today}')->-1->>'cash' as value`)]
    const before = await figures()
    const closing = async () => (await one<{ closing: string }>(`select month_report('${first(0)}')->'projection' as value`)).closing
    const projected = await closing()
    await db.exec(`insert into family_shares (loan_id) values ('${id}')`)
    await db.exec(`select delete_loan('${id}', '${today}')`)
    expect(await figures()).toEqual(before)
    expect(before[0]).toBe('93000.00')
    expect(await closing()).toBe(projected)
    expect(await one('select loan_overview() as value')).toEqual([])
    expect(await one<number>('select count(*)::int as value from family_shares')).toBe(0)
    expect((await emis(id)).map((row) => row.emi)).toEqual(['5000.00', '2000.00'])
    expect([await report('loanOutstandingPrincipal'), await one(`select loan_owed('${id}', '${today}')::text as value`)]).toEqual(['0.00', '0'].map((value, index) => index ? expect.stringMatching(/^0/) : value))
    await expect(db.exec(`select delete_loan('${id}', '${today}')`)).rejects.toThrow('Active loan not found')
  })

  it('has as many EMIs left as were typed, for a new loan and after a payment', async () => {
    const left = () => one<number>(`select (loan_overview()->0->>'emisRemaining')::int as value`)
    const unpaid = async (id: string) => (await db.query<{ due: string }>(`select due_date::text as due from loan_installments where loan_id = '${id}' and status <> 'paid' order by due_date`)).rows.map((row) => row.due)
    for (const months of [1, 7, 48]) {
      await db.exec('delete from loans')
      await add({ end: endAfter([first(0)], months) })
      expect(await left()).toBe(months)
    }
    await db.exec('delete from loans')
    const id = await add()
    await pay(id, 1, 5000)
    for (const months of [12, 1, 60, 19]) {
      await change(id, { end: endAfter(await unpaid(id), months) })
      expect(await left()).toBe(months)
    }
    await change(id, { end: null })
    expect(await left()).toBe(19)
  })

  it('removes a loan without payments completely, and never lets payments go with a loan', async () => {
    const id = await add()
    await db.exec(`select delete_loan('${id}', '${today}')`)
    expect(await one<number>('select count(*)::int as value from loans')).toBe(0)
    const paid = await add()
    await pay(paid, 1, 5000)
    await expect(db.exec(`delete from loans where id = '${paid}'`)).rejects.toThrow('This loan has recorded payments')
  })

  it("keeps out of other people's loans, and lets a whole account go", async () => {
    const id = await add()
    await pay(id, 1, 5000)
    await actAs(other)
    await expect(db.exec(`select delete_loan('${id}', '${today}')`)).rejects.toThrow('Active loan not found')
    await expect(db.exec(`select change_loan('${id}', 'x', 'x', 1, 0, null, '${today}')`)).rejects.toThrow('Active loan not found')
    // The sign-in service deletes accounts, as a user of its own.
    await actAs('')
    await db.exec(`reset role; create role sign_in_service nologin; grant usage on schema auth to sign_in_service; grant select, delete on auth.users to sign_in_service;
      set role sign_in_service; delete from auth.users where id = '${user}'; reset role;`)
    expect(await one<number>('select count(*)::int as value from loans')).toBe(0)
  })
})
