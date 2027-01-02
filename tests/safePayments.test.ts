import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { paidOn, visibleFields } from '../src/domain/ledger'
import { emiFor, type UnpaidEmi } from '../src/domain/reminders'
import { everyRow } from '../src/services/repository'

const [asha, ravi] = ['1', '2'].map((digit) => `${digit.repeat(8)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(12)}`)
const db = new PGlite()
const file = '20261231150000_safe_payments.sql'

async function as<T = Record<string, any>>(user: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(`select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`)
  try {
    return (await db.query<T>(sql, params)).rows
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`)
  }
}

let bank = ''
let card = ''
const rent = { name: 'Rent', account_id: null, card_id: null, category_id: null, person_name: null, amount: '1000.00', payment_method: 'bank', billing_date: '2026-11-05', due_date: null, notes: null }
const save = (id: string, isNew: boolean, entry: object, paid: string | null, user = asha) => as(user, 'select save_expense($1, $2, $3, $4, $5)', [id, isNew, JSON.stringify(entry), paid, paid ? bank : null])
const payments = (id: string) => as(asha, `select amount::text, payment_date::text as on from expense_payments where expense_id = $1 order by created_at`, [id])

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
  await db.exec(`insert into auth.users values ('${asha}', 'a@x.y', '{"username":"asha"}'), ('${ravi}', 'r@x.y', '{"username":"ravi"}')`)
  if ((await db.query(`select 1 from pg_class where relname = 'account_approvals'`)).rows.length) await db.exec('update account_approvals set approved = true')
  bank = (await as(asha, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('Bank', 'bank', 90000, '2026-01-01') returning id`))[0].id
  card = (await as(asha, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('Ace', 'Ace', 1000, 8, 28) returning id`))[0].id
}, 60000)
afterAll(() => db.close())

describe('saving an entry with its payment', () => {
  it('saves both on the day given, and adds nothing when the same save is tried again', async () => {
    const id = crypto.randomUUID()
    await save(id, true, rent, '2026-11-05')
    await save(id, true, rent, '2026-11-05')
    expect(await as(asha, 'select name, amount::text from expenses where id = $1', [id])).toEqual([{ name: 'Rent', amount: '1000.00' }])
    expect(await payments(id)).toEqual([{ amount: '1000.00', on: '2026-11-05' }])
  })

  it('saves neither when the payment is refused', async () => {
    const id = crypto.randomUUID()
    await expect(as(asha, 'select save_expense($1, true, $2, $3, null)', [id, JSON.stringify(rent), '2026-11-05'])).rejects.toThrow()
    expect(await as(asha, 'select 1 from expenses where id = $1', [id])).toEqual([])
  })

  it('pays only what is left after an edit, and keeps what the edit does not mention', async () => {
    const id = crypto.randomUUID()
    await save(id, true, { ...rent, notes: 'flat', purchase_date: '2026-11-04' }, null)
    await as(asha, 'select record_expense_payment($1, 400, $2, $3)', [id, '2026-11-06', bank])
    await save(id, false, { ...rent, amount: '1500.00', notes: 'flat 2' }, '2026-11-09')
    expect(await payments(id)).toEqual([{ amount: '400.00', on: '2026-11-06' }, { amount: '1100.00', on: '2026-11-09' }])
    expect(await as(asha, 'select notes, purchase_date::text as bought from expenses where id = $1', [id])).toEqual([{ notes: 'flat 2', bought: '2026-11-04' }])
  })

  it('does not reach another person’s entry, or bring back a deleted one', async () => {
    const id = crypto.randomUUID()
    await save(id, true, rent, null)
    await expect(save(id, false, { ...rent, name: 'Mine' }, null, ravi)).rejects.toThrow(/Expense not found/)
    await expect(save(id, true, { ...rent, name: 'Mine' }, null, ravi)).rejects.toThrow()
    await as(asha, 'delete from expenses where id = $1', [id])
    await expect(save(id, false, rent, null)).rejects.toThrow(/Expense not found/)
  })

  it('refuses to pay a settled bill again', async () => {
    const id = crypto.randomUUID()
    await save(id, true, rent, '2026-11-05')
    await expect(as(asha, 'select record_expense_payment($1, 1, $2, $3)', [id, '2026-11-06', bank])).rejects.toThrow(/exceeds/)
  })

  it('records a card bill payment once', async () => {
    const id = crypto.randomUUID()
    const pay = () => as(asha, 'select pay_card_bill($1, $2, 500, $3, $4)', [id, card, '2026-12-20', bank])
    await pay()
    await pay()
    expect(await as(asha, 'select amount::text from card_statement_payments')).toEqual([{ amount: '500.00' }])
  })

  it('locks what is being paid in every function that records a payment', async () => {
    const { rows } = await db.query<{ name: string }>(`select proname as name from pg_proc where pronamespace = 'public'::regnamespace and prosrc ~* 'for update' order by 1`)
    expect(rows.map((row) => row.name)).toEqual(expect.arrayContaining(['close_loan', 'pay_loan_extra', 'remove_loan_payment', 'record_card_payment', 'record_expense_payment', 'record_installment_payment', 'record_receivable_repayment']))
  })
})

describe('reading a long list', () => {
  it('gets every row when a request stops at 1,000', async () => {
    const all = Array.from({ length: 2300 }, (_, index) => ({ id: String(index).padStart(5, '0') }))
    const list = () => {
      let after = ''
      const query = { order: () => query, gt: (_: string, id: string) => { after = id; return query }, limit: async (count: number) => ({ data: all.filter((row) => row.id > after).slice(0, Math.min(count, 1000)), error: null }) }
      return query
    }
    expect((await everyRow(list)).data).toEqual(all)
  })

  it('gives back a failure as it is', async () => {
    const error = { code: '42P01' }
    const query = { order: () => query, gt: () => query, limit: async () => ({ data: null, error }) }
    expect(await everyRow(() => query)).toEqual({ data: null, error })
  })
})

describe('which day and which EMI a payment belongs to', () => {
  const today = '2026-12-26'
  it('dates a new paid entry on its own day, and an older entry marked paid now today', () => {
    expect(paidOn({ actualDate: '', date: '2026-11-05' }, true, today)).toBe('2026-11-05')
    expect(paidOn({ actualDate: '', date: '2026-12-30' }, true, today)).toBe(today)
    expect(paidOn({ actualDate: '', date: '2026-11-05' }, false, today)).toBe(today)
    expect(paidOn({ actualDate: '2026-11-20', date: '2026-11-05' }, false, today)).toBe('2026-11-20')
  })

  it('asks when an expense was paid only once it is marked paid', () => {
    expect(visibleFields('Rent', 'paid')).toContain('actualDate')
    expect(visibleFields('Gym', 'paid', 'expense')).toContain('actualDate')
    expect(visibleFields('Rent', 'pending')).not.toContain('actualDate')
    expect(visibleFields('Card expense', 'paid')).not.toContain('actualDate')
  })

  it('picks the EMI of the month it was paid in, or else the nearest', () => {
    const emi = (dueDate: string): UnpaidEmi => ({ id: dueDate, loanId: 'l', loanName: 'Car', dueDate, emiAmount: '1', amountPaid: '0', paymentDate: null })
    const emis = [emi('2024-01-05'), emi('2026-12-05'), emi('2027-01-05')]
    expect(emiFor(emis, '2026-12-28')?.id).toBe('2026-12-05')
    expect(emiFor([emis[0], emis[2]], '2026-12-28')?.id).toBe('2027-01-05')
    expect(emiFor([], '2026-12-28')).toBeUndefined()
  })
})
