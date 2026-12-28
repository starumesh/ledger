import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { emisAfter, emiSpan, leftAfter, suggestedLeft, type CardEmi } from '../src/domain/cardEmi'
import { cardHealth, cardLimit } from '../src/domain/cardHealth'
import { withCardStatements, type StatementUpload } from '../src/domain/statements'

const card = { id: 'c1', creditLimit: '100000.00', billingDay: 10, dueDay: 28 }
const emi: CardEmi = { id: 'e', kind: 'expense', cadence: 'monthly', startDate: '2027-01-10', endDate: '2027-06-10', dayOfMonth: 10, name: 'Card EMI', amount: '5000.00', notes: 'Phone', accountId: null, cardId: 'c1', investmentId: null, enabled: true, emi: { left: '30000.00', months: 6, since: '2026-12-26' } }
const buy = (amount: string, purchaseDate: string, billingDate: string, dueDate: string) => ({ id: purchaseDate, cardId: 'c1', amount, purchaseDate, billingDate, dueDate, paymentMethod: 'credit_card', status: 'pending' })
/** What the EMI adds to the card on each bill day. */
const billed = (month: string) => buy('5000.00', `${month}-10`, `${month}-10`, `${month}-28`)
const dec = buy('12000.00', '2026-12-02', '2026-12-10', '2026-12-28')
const both = { card, purchases: [dec, billed('2027-01'), billed('2027-02')], payments: [] as { cardId: string; amount: string; paymentDate: string }[], uploads: [] as StatementUpload[], emis: [emi], monthKey: '2026-12', today: '2026-12-26' }
const limit = (over: Partial<typeof both> = {}) => cardLimit({ ...both, ...over })

describe('what is left on a card EMI', () => {
  it('starts with the first bill after today and ends with the last', () => {
    expect(emiSpan(10, 6, '2026-12-26')).toEqual({ first: '2027-01-10', end: '2027-06-10' })
    expect(emiSpan(10, 1, '2026-12-10')).toEqual({ first: '2027-01-10', end: '2027-01-10' })
    expect(emiSpan(31, 3, '2026-12-26')).toEqual({ first: '2026-12-31', end: '2027-02-28' })
  })

  it('falls evenly with each bill, to nothing', () => {
    expect(['2026-12-26', '2027-01-09', '2027-01-10', '2027-06-09', '2027-06-10'].map((day) => [emisAfter(emi, day), leftAfter(emi, day)])).toEqual([[6, 3000000n], [6, 3000000n], [5, 2500000n], [1, 500000n], [0, 0n]])
  })

  it('is suggested from the EMI and months, and keeps the share it had', () => {
    expect(suggestedLeft('5000.00', 6)).toBe('30000.00')
    const saved = { amount: '5000.00', months: 6, left: 2700000n }
    expect([suggestedLeft('5000.00', 6, saved), suggestedLeft('5000.00', 3, saved)]).toEqual(['27000.00', '13500.00'])
  })
})

describe('the available limit', () => {
  it('takes off what is owed and what is left on EMIs', () => {
    expect(limit()).toEqual({ on: '2026-12-26', available: { total: 10000000n, left: 5800000n } })
    expect(limit({ emis: [] })).toMatchObject({ available: { left: 8800000n } })
  })

  it('does not change when an EMI is billed, and frees up when the bill is paid', () => {
    const jan = { monthKey: '2027-01', today: '2027-01-15' }
    expect(limit(jan)).toMatchObject({ available: { left: 5800000n } })
    expect(limit({ ...jan, payments: [{ cardId: 'c1', amount: '17000.00', paymentDate: '2027-01-14' }] })).toMatchObject({ available: { left: 7500000n } })
  })

  it('leaves out an EMI added later, one on another card and one that is over', () => {
    expect(limit({ monthKey: '2026-11' }).available!.left).toBe(10000000n)
    expect(limit({ emis: [{ ...emi, cardId: 'c2' }] }).available!.left).toBe(8800000n)
    expect(limit({ monthKey: '2027-07', today: '2027-07-20' }).available!.left).toBe(7800000n)
  })

  it('trusts the total on a statement, and counts only what came after it', () => {
    const upload: StatementUpload = { id: 's', kind: 'card', month: '2027-01-01', updatedAt: '', cardId: 'c1', statementDate: '2027-01-08', dueDate: '2027-01-28', amountDue: '5000.00', outstanding: '42000.00' }
    const purchases = withCardStatements([...both.purchases, buy('1000.00', '2027-01-12', '2027-02-10', '2027-02-28')], [upload])
    const jan = { monthKey: '2027-01', today: '2027-01-15', uploads: [upload], purchases }
    // 42,000 on the 8th, then 1,000 spent. The EMI of the 10th was already in the 42,000.
    expect(limit(jan).available).toEqual({ total: 10000000n, left: 5700000n })
    expect(limit({ ...jan, payments: [{ cardId: 'c1', amount: '5000.00', paymentDate: '2027-01-14' }] }).available!.left).toBe(6200000n)
    expect(cardHealth({ ...both, ...jan })).toMatchObject({ used: 4200000n, onEmis: 0n, fromBank: true })
  })

  it('is not known without a limit, and never goes under zero', () => {
    expect(limit({ card: { ...card, creditLimit: '0.00' } })).toMatchObject({ available: null })
    expect(limit({ card: { ...card, creditLimit: '20000.00' } }).available!.left).toBe(0n)
  })

  it('says how much of the month’s bill is EMIs', () => {
    expect(cardHealth(both).emiDue).toBe(0n)
    expect(cardHealth({ ...both, monthKey: '2027-01', today: '2027-01-15' })).toMatchObject({ emiDue: 500000n, owed: 500000n })
    expect(cardHealth({ ...both, monthKey: '2027-07', today: '2027-07-20' }).emiDue).toBe(0n)
    expect(cardHealth({ ...both, monthKey: '2027-01', today: '2027-01-15', emis: [{ ...emi, cardId: 'c2' }] }).emiDue).toBe(0n)
  })

  it('goes into card health too', () => {
    expect(cardHealth(both)).toMatchObject({ used: 4200000n, onEmis: 3000000n, limit: { percent: 42, healthy: false } })
    // The bill due in the month can be from the month before the EMI was added.
    expect(cardHealth({ ...both, card: { ...card, billingDay: 20, dueDay: 5 }, purchases: [] })).toMatchObject({ billDate: '2026-11-20', used: 3000000n, onEmis: 3000000n })
    expect(cardHealth({ ...both, monthKey: '2026-11' }).onEmis).toBe(0n)
    expect(cardHealth(both).fromBank).toBe(false)
    expect(cardHealth({ ...both, emis: undefined })).toMatchObject({ used: 1200000n, onEmis: 0n })
  })
})

describe('storing card EMIs', () => {
  const db = new PGlite()
  const [user, id] = ['1', '3'].map((digit) => `${digit.repeat(8)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(12)}`)
  const rows = async (sql: string) => (await db.query<any>(sql)).rows
  beforeAll(async () => {
    await db.exec(`
      create role anon nologin; create role authenticated nologin; create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to authenticated;`)
    for (const name of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${name}`, 'utf8'))
    await db.exec(readFileSync('supabase/migrations/20270105090000_card_emis.sql', 'utf8'))
    await db.exec(`insert into auth.users values ('${user}', 'a@x.y', '{"username":"asha"}'); update account_approvals set approved = true;
      select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;
      insert into credit_cards (id, name, bank, credit_limit, billing_day, due_day) values ('${id}', 'Card', 'Bank', 100000, 10, 28);`)
  }, 60000)
  afterAll(() => db.close())
  const insert = (over: Record<string, string> = {}) => {
    const row: Record<string, string> = { kind: `'expense'`, cadence: `'monthly'`, start_date: `'2027-01-10'`, end_date: `'2027-06-10'`, day_of_month: '10', added_through: `'2027-01-09'`, name: `'Card EMI'`, amount: '5000', card_id: `'${id}'`, payment_method: `'credit_card'`, notes: `'Phone'`, emi_left: '30000', emi_months: '6', ...over }
    return db.exec(`insert into recurring_rules (${Object.keys(row)}) values (${Object.values(row)})`)
  }

  it('bills one each month on the bill day, until the last', async () => {
    await insert()
    for (const day of ['2026-12-26', '2027-02-01', '2027-08-01']) await db.exec(`select add_recurring_entries('${day}')`)
    expect(await rows('select purchase_date::text as bought, billing_date::text as bill, due_date::text as due, amount::text, notes from expenses order by 1')).toEqual(
      ['01', '02', '03', '04', '05', '06'].map((month) => ({ bought: `2027-${month}-10`, bill: `2027-${month}-10`, due: `2027-${month}-28`, amount: '5000.00', notes: 'Phone' })))
  })

  it('refuses one without a card, an end or its months', async () => {
    for (const wrong of [{ card_id: 'null' }, { end_date: 'null' }, { emi_months: 'null' }, { emi_left: '0' }, { cadence: `'yearly'` }]) await expect(insert(wrong)).rejects.toThrow(/violates check constraint/)
    await insert({ emi_left: 'null', emi_months: 'null', card_id: 'null', payment_method: `'bank'` })
  })
})
