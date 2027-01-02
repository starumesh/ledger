import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { exportRows } from '../src/domain/exportData'
import { planAfterExtra, type ExtraKeeps } from '../src/domain/loanExtra'
import { formatPaise, parsePaise } from '../src/domain/money'
import { deleteNote, type Line } from '../src/views/ledger/lines'

const due = (count: number, from = '2027-01-01') => Array.from({ length: count }, (_, i) => new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1 + i, 1)).toISOString().slice(0, 10))
const plan = (loan: { owed: string; extra: string; emi: string; rate?: string; left: number; keeps?: ExtraKeeps }) => {
  const result = planAfterExtra({ owed: parsePaise(loan.owed), extra: parsePaise(loan.extra), emi: parsePaise(loan.emi), rate: loan.rate ?? '0', unpaid: due(loan.left), today: '2027-01-01', keeps: loan.keeps ?? 'emi' })
  return { ...result, emi: formatPaise(result.emi) }
}

describe('what an extra payment changes', () => {
  it('ends the loan sooner, or lowers the EMI', () => {
    expect(plan({ owed: '60000', extra: '20000', emi: '5000', left: 12 })).toEqual({ emi: '5000.00', months: 8, endDate: '', estimated: false })
    expect(plan({ owed: '60000', extra: '20000', emi: '5000', left: 12, keeps: 'months' })).toEqual({ emi: '3334.00', months: 12, endDate: '', estimated: false })
    // 10 lakh at 9% with an EMI of 20,758 runs for 60 months.
    expect(plan({ owed: '1000000', extra: '200000', emi: '20758.36', rate: '9.0000', left: 60 })).toEqual({ emi: '20758.36', months: 46, endDate: '', estimated: false })
    expect(plan({ owed: '1000000', extra: '200000', emi: '20758.36', rate: '9.0000', left: 60, keeps: 'months' })).toEqual({ emi: '16607.00', months: 60, endDate: '', estimated: false })
  })

  it('works the rate out from the months left when it was never entered', () => {
    // The same loan without its rate. Counting 8,00,000 in EMIs of 20,758 alone would end it after 39 months.
    expect(plan({ owed: '1000000', extra: '200000', emi: '20758.36', left: 60 })).toEqual({ emi: '20758.36', months: 46, endDate: due(60)[45], estimated: true })
    expect(plan({ owed: '1000000', extra: '200000', emi: '20758.36', left: 60, keeps: 'months' })).toEqual({ emi: '16607.00', months: 60, endDate: due(60)[59], estimated: true })
  })

  it('never makes a loan longer or its EMI higher', () => {
    for (const keeps of ['emi', 'months'] as const) {
      const { emi, months } = plan({ owed: '100000', extra: '500', emi: '5000', left: 4, keeps })
      expect([Number(emi) <= 5000, months <= 4]).toEqual([true, true])
      expect(plan({ owed: '5000', extra: '4999.99', emi: '5000', left: 1, keeps }).months).toBe(1)
    }
  })
})

it('says what deleting one of these payments does', () => {
  const note = (type: string, who = 'Car') => deleteNote({ key: 'extra-1', type, who } as Line, String)
  expect([note('Extra loan payment'), note('Loan closing payment'), note('Extra loan payment', 'Deleted loan')]).toEqual([expect.stringContaining('adds the amount back'), expect.stringContaining('opens the loan again'), 'The loan stays deleted.'])
})

it('exports these payments, and leaves out EMIs that are no longer due', () => {
  const emi = { id: 'e', loanId: 'l', loanName: 'Car', installmentNumber: 2, dueDate: '2027-01-05', emiAmount: '5000', amountPaid: '0', paymentDate: null, status: 'foreclosed' }
  const rows = exportRows({
    expenses: [], income: [], receivables: [], repayments: [], statements: [], cardPayments: [], uploads: [], movements: [], transfers: [], cards: [], accounts: [{ id: 'a', name: 'Bank', openingOn: '2026-01-01' }],
    installments: [emi as never], loans: [{ id: 'l', name: 'Car' }], loanExtras: [{ id: 'x', loanId: 'l', accountId: 'a', closes: true, amount: '900', paymentDate: '2027-01-02', createdAt: '' }],
  }, { start: '', end: '' }, '2027-01-31')
  expect(rows).toEqual([expect.objectContaining({ Type: 'Loan closing payment', Amount: '900.00', Account: 'Bank', 'Card / Loan': 'Car', Money: 'Out' })])
})

describe('recording them', () => {
  const user = '11111111-1111-1111-1111-111111111111'
  const other = '22222222-2222-2222-2222-222222222222'
  const bank = '33333333-3333-3333-3333-333333333333'
  const file = 'supabase/migrations/20270116090000_extra_loan_payments.sql'
  let db: PGlite
  const first = (offset: number) => { const now = new Date(); return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)).toISOString().slice(0, 10) }
  const today = new Date().toISOString().slice(0, 10)
  const one = async <T = string>(sql: string) => (await db.query<{ value: T }>(sql)).rows[0]?.value
  const actAs = (id: string) => db.exec(`select set_config('request.jwt.claim.sub', '${id}', false)`)
  const add = ({ amount = 60000, rate = 0, emi = 5000, from = first(0), end = '' } = {}) => one(`select add_loan('Car', 'Bank', ${amount}, ${rate}, ${emi}, '${from}', ${end ? `'${end}'` : 'null'}, '${today}') as value`)
  const pay = (id: string, number: number, amount: number, on = today) => db.exec(`select record_installment_payment(id, ${amount}, '${on}', 'partial', '${bank}') from loan_installments where loan_id = '${id}' and installment_number = ${number}`)
  const rows = async (id: string) => (await db.query<{ due: string; emi: string; interest: string; status: string }>(`
    select due_date::text as due, emi_amount::text as emi, interest_component::text as interest, closing_principal::text as closing, status from loan_installments where loan_id = '${id}' order by due_date`)).rows
  const loan = async () => (await one<Record<string, string>[]>('select loan_overview() as value'))[0]
  /** Pays extra as the app does: with a plan made from what is saved. */
  const extra = async (id: string, amount: string, keeps: ExtraKeeps = 'emi', payment = crypto.randomUUID()) => {
    const now = await loan()
    const unpaid = (await rows(id)).filter((row) => !['paid', 'foreclosed'].includes(row.status)).map((row) => row.due)
    const next = planAfterExtra({ owed: parsePaise(now.outstandingPrincipal), extra: parsePaise(amount), emi: parsePaise(now.emiAmount), rate: now.annualInterestRate, unpaid, today, keeps })
    await db.exec(`select pay_loan_extra('${payment}', '${id}', ${amount}, '${today}', '${bank}', ${formatPaise(next.emi)}, ${next.endDate ? `'${next.endDate}'` : 'null'}, '${today}')`)
    return { payment, next }
  }
  const close = async (id: string, amount: number, on = today, payment = crypto.randomUUID()) => { await db.exec(`select close_loan('${payment}', '${id}', ${amount}, '${on}', '${bank}', '${today}')`); return payment }
  const takeBack = (payment: string) => db.exec(`select remove_loan_payment('${payment}', '${today}')`)
  const cash = () => one(`select cash_position('${today}')::text as value`)
  const closing = async () => (await one<{ closing: string }>(`select month_report('${first(0)}')->'projection' as value`)).closing
  const owes = () => one(`select net_worth_balances('${first(-1)}', '${today}')->-1->>'loans' as value`)

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`create role anon nologin; create role authenticated nologin; create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`)
    for (const name of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${name}`, 'utf8'))
    await db.exec(readFileSync(file, 'utf8'))
    await db.exec(`insert into auth.users values ('${user}', 'a@example.com', '{"username":"usera"}'), ('${other}', 'b@example.com', '{"username":"userb"}'); update account_approvals set approved = true;`)
    await actAs(user)
    await db.exec(`insert into financial_accounts (id, name, kind, opening_balance, opening_on) values ('${bank}', 'Bank', 'bank', 500000, '${first(-12)}');
      grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;`)
  }, 60000)
  beforeEach(async () => {
    await db.exec('reset role; delete from family_shares; delete from family_links; delete from loans; set role authenticated;')
    await actAs(user)
  })

  it('leaves the schedule that was shown before saving, and puts the old one back', async () => {
    for (const terms of [{}, { amount: 250000, rate: 11.25, emi: 7777 }, { amount: 1000000, rate: 9, emi: 20758.36, end: first(59) }, { amount: 300000, rate: 0, emi: 10000, end: first(39) }, { amount: 90000, rate: 10, emi: 5000, from: first(-3) }]) {
      for (const keeps of ['emi', 'months'] as const) {
        await db.exec('reset role; delete from loans; set role authenticated;')
        const id = await add(terms)
        const [before, loanBefore] = [await rows(id), await loan()]
        const { payment, next } = await extra(id, '23456.78', keeps)
        const after = await rows(id)
        const label = `${JSON.stringify(terms)}, ${keeps}`
        expect(after.length, label).toBe(next.months)
        expect(after.filter((row) => row.due >= today).slice(0, -1).every((row) => row.emi === formatPaise(next.emi)), label).toBe(true)
        expect(Number((await loan()).outstandingPrincipal), label).toBeCloseTo((terms.amount ?? 60000) - 23456.78, 2)
        await takeBack(payment)
        expect(await rows(id), label).toEqual(before)
        expect(await loan(), label).toEqual(loanBefore)
      }
    }
  }, 60000)

  it('takes the money from the account and from what is owed', async () => {
    const id = await add()
    const [planned, had] = [Number(await closing()), Number(await cash())]
    const payment = crypto.randomUUID()
    await extra(id, '20000', 'emi', payment)
    // Trying again after a lost connection does not pay twice.
    await extra(id, '20000', 'emi', payment)
    expect([Number(await cash()), Number(await closing()), await owes()]).toEqual([had - 20000, planned - 20000, '40000.00'])
  })

  it('cuts late EMIs to what is owed', async () => {
    const id = await add({ amount: 12000, from: first(-2) })
    const { next } = await extra(id, '8000')
    expect(next.months).toBe(1)
    expect((await rows(id)).map((row) => row.emi)).toEqual(['4000.00'])
  })

  it('keeps terms that were changed after the payment', async () => {
    // Its first EMI is due today, because new terms leave one that is already late as it was.
    const id = await add({ from: today })
    const { payment } = await extra(id, '20000', 'months')
    await db.exec(`select change_loan('${id}', 'Car', 'Bank', 6000, 0, null, '${today}')`)
    await takeBack(payment)
    // An EMI that was due before today keeps its amount, and the last one is what is left.
    const all = await rows(id)
    expect(all.filter((row) => row.due >= today).slice(0, -1).every((row) => row.emi === '6000.00')).toBe(true)
    expect(all.reduce((sum, row) => sum + Number(row.emi), 0)).toBe(60000)
  })

  it('closes a loan, and opens it again as it was', async () => {
    const id = await add({ rate: 12, from: first(-1) })
    await pay(id, 1, 5000)
    await pay(id, 2, 2000)
    const figures = async () => [await rows(id), await loan(), await cash(), await closing(), await owes()]
    const before = await figures()
    const left = Number((await loan()).outstandingPrincipal)
    const payment = await close(id, left + 1500)
    expect(await one(`select interest_applied::text || ' ' || principal_applied as value from loan_installment_payments where id = '${payment}'`)).toBe(`1500.00 ${left.toFixed(2)}`)
    expect([(await loan()).status, (await loan()).emisRemaining, await owes()]).toEqual(['foreclosed', 0, '0.00'])
    // Nothing else is planned for the month, so what is there now is what it ends with. That counts the EMIs paid before closing.
    expect(await closing()).toBe(await cash())
    expect(Number(await cash())).toBeCloseTo(500000 - 7000 - left - 1500, 2)
    await takeBack(payment)
    expect(await figures()).toEqual(before)
  })

  it('counts an EMI that was paid before its loan was closed on the same day', async () => {
    const id = await add({ from: today.slice(0, 8) + String(Math.min(Number(today.slice(8)), 28)).padStart(2, '0') })
    await pay(id, 1, 5000)
    await close(id, 54000)
    // Less than what is left is fine too, because the lender decides.
    expect([await loan(), await owes(), await closing()]).toEqual([expect.objectContaining({ outstandingPrincipal: '0.00' }), '0.00', '441000.00'])
  })

  it('refuses what cannot be right', async () => {
    const id = await add({ rate: 10 })
    await expect(extra(id, '60000')).rejects.toThrow('This pays off the whole loan')
    const raw = (amount: number, on: string) => db.exec(`select pay_loan_extra(gen_random_uuid(), '${id}', ${amount}, '${on}', '${bank}', 5000, null, '${today}')`)
    await expect(raw(0, today)).rejects.toThrow('Payment must be positive')
    await expect(raw(100, first(1))).rejects.toThrow('Choose a date up to today')
    await expect(raw(100, first(-1))).rejects.toThrow('This is before the loan starts')
    await pay(id, 1, 1000)
    await expect(raw(100, today)).rejects.toThrow('Clear the partial installment')
    await pay(id, 1, 4000)
    const { payment } = await extra(id, '5000')
    const last = await close(id, 60000)
    await expect(close(id, 1)).rejects.toThrow('Active loan not found')
    await expect(takeBack(payment)).rejects.toThrow('Take back the payment that closed this loan first')
    await actAs(other)
    await expect(takeBack(last)).rejects.toThrow('Loan payment not found')
    await expect(close(id, 100)).rejects.toThrow('Active loan not found')
    await actAs(user)
    await db.exec(`select delete_loan('${id}', '${today}')`)
    await takeBack(payment)
    expect(await one('select loan_overview() as value')).toEqual([])
  })

  it('does not count a payment that the loan statement already has', async () => {
    const id = await add({ rate: 12, from: first(-1) })
    await db.exec(`select apply_loan_statement('${id}', 5000, '${first(1)}', 11, 50000, '${today}')`)
    await expect(extra(id, '1000')).rejects.toThrow('The loan statement already counts this')
  })

  it('lists them in Family for a shared loan', async () => {
    const id = await add()
    await db.exec(`reset role; insert into family_links (inviter_id, invitee_id, username, accepted_at) values ('${user}', '${other}', 'userb', now()); insert into family_shares (user_id, loan_id) values ('${user}', '${id}');`)
    await pay(id, 1, 5000)
    await extra(id, '20000')
    await db.exec('select agree_family_ledger()')
    await actAs(other)
    await db.exec('select agree_family_ledger()')
    const entries = (await one<{ entries: { type: string; amount: string; mine: boolean }[] }>(`select family_ledger('${first(0)}') as value`)).entries
    expect(entries.map(({ type, amount }) => [type, amount]).sort()).toEqual([['Car EMI', '5000.00'], ['Car extra payment', '20000.00']])
  })
})
