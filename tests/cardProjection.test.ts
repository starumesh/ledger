import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { cardPurchaseBalances, type CardPayment, type CardPurchase } from '../src/domain/cardPurchase'

const user = '11111111-1111-1111-1111-111111111111'
const cardA = 'aaaaaaaa-0000-0000-0000-000000000000'
const cardB = 'bbbbbbbb-0000-0000-0000-000000000000'
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
  `)
  for (const file of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  await db.exec(`
    grant usage on schema auth to authenticated;
    grant execute on function auth.uid() to authenticated;
    -- New accounts here are approved. tests/approval.test.ts covers the ones that are not.
    alter table account_approvals alter approved set default true;
    insert into auth.users values ('${user}', 'a@example.com', '{"username":"usera","display_name":"User A"}');
    select set_config('request.jwt.claim.sub', '${user}', false);
    set role authenticated;
    insert into financial_accounts (name, kind, opening_balance, opening_on) values ('Bank', 'bank', 1000, '2030-01-01');
    insert into credit_cards (id, name, bank, credit_limit, billing_day, due_day)
    values ('${cardA}', 'A', 'Bank', 100000, 8, 28), ('${cardB}', 'B', 'Bank', 100000, 8, 28);
  `)
}, 60000)

beforeEach(async () => {
  await db.exec('delete from expenses; delete from card_statement_payments; delete from card_statements')
})

async function buy(card: string, amount: string, bought: string, bill: string, due: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(`
    insert into expenses (card_id, name, amount, payment_method, purchase_date, billing_date, due_date)
    values ('${card}', 'Card expense', ${amount}, 'credit_card', '${bought}', '${bill}', '${due}') returning id::text as id`)
  return rows[0].id
}

async function pay(card: string, amount: string, date: string, total = amount): Promise<void> {
  await db.exec(`
    with s as (
      insert into card_statements (card_id, statement_date, due_date, total_due, minimum_due)
      values ('${card}', '${date}', '${date}', ${total}, 0) returning id
    ) insert into card_statement_payments (statement_id, account_id, amount, payment_date)
    select s.id, a.id, ${amount}, '${date}' from s, financial_accounts a`)
}

async function closing(month: string): Promise<string> {
  const { rows } = await db.query<{ closing: string }>(`select month_report('${month}')->'projection'->>'closing' as closing`)
  return rows[0].closing
}

describe('projected closing and card bills', () => {
  it('subtracts an unpaid card bill in the month it is due, not the month of purchase', async () => {
    await buy(cardA, '40', '2030-01-09', '2030-02-08', '2030-02-28')
    expect(await closing('2030-01-01')).toBe('1000.00')
    expect(await closing('2030-02-01')).toBe('960.00')
    expect(await closing('2030-03-01')).toBe('1000.00')
  })

  it('counts a bill once when it is paid in part or in full', async () => {
    await buy(cardA, '40', '2030-01-09', '2030-02-08', '2030-02-28')
    await pay(cardA, '15', '2030-02-20')
    expect(await closing('2030-02-01')).toBe('960.00')
    await pay(cardA, '25', '2030-02-25')
    expect(await closing('2030-02-01')).toBe('960.00')
    expect(await closing('2030-03-01')).toBe('960.00')
  })

  it('moves the cash to the earlier month when a bill is paid before the month it is due', async () => {
    await buy(cardA, '40', '2029-12-20', '2030-01-28', '2030-02-15')
    await pay(cardA, '40', '2030-01-30')
    expect(await closing('2030-01-01')).toBe('960.00')
    expect(await closing('2030-02-01')).toBe('960.00')
  })

  it('does not count a purchase again when its bill is only partly paid', async () => {
    await buy(cardA, '40', '2030-01-09', '2030-02-08', '2030-02-28')
    await pay(cardA, '15', '2030-02-20', '40')
    expect(await closing('2030-02-01')).toBe('960.00')
  })

  it('ignores a leftover bill that has no payment and no purchases', async () => {
    await db.exec(`insert into card_statements (card_id, statement_date, due_date, total_due, minimum_due) values ('${cardA}', '2030-01-25', '2030-02-05', 200, 0)`)
    expect(await closing('2030-01-01')).toBe('1000.00')
    expect(await closing('2030-02-01')).toBe('1000.00')
  })

  it('counts only what was paid when a bill payment is edited down', async () => {
    await pay(cardA, '15', '2030-02-20', '40')
    expect(await closing('2030-02-01')).toBe('985.00')
  })

  it('counts a payment in the month it was made when its bill is due in a later month', async () => {
    await pay(cardA, '20', '2030-01-25')
    await db.exec(`update card_statements set due_date = '2030-02-05'`)
    expect(await closing('2030-01-01')).toBe('980.00')
    expect(await closing('2030-02-01')).toBe('980.00')
  })

  it('removes the bill when its last payment is deleted', async () => {
    const bills = async () => (await db.query<{ count: number }>('select count(*)::int as count from card_statements')).rows[0].count
    await pay(cardA, '20', '2030-01-25', '50')
    await db.exec(`
      insert into card_statement_payments (statement_id, account_id, amount, payment_date)
      select s.id, a.id, 30, '2030-01-26' from card_statements s, financial_accounts a`)
    await db.exec('delete from card_statement_payments where amount = 20')
    expect(await bills()).toBe(1)
    await db.exec('delete from card_statement_payments')
    expect(await bills()).toBe(0)
  })

  it('keeps one card’s payments away from another card’s bill', async () => {
    await buy(cardA, '40', '2030-01-09', '2030-02-08', '2030-02-28')
    await pay(cardB, '15', '2030-02-20')
    expect(await closing('2030-02-01')).toBe('945.00')
  })

  it('works out the same balances as the ledger screen', async () => {
    let seed = 7
    const next = (limit: number) => { seed = (seed * 48271) % 2147483647; return seed % limit }
    const day = (month: number, date: number) => `2030-0${month}-${String(date).padStart(2, '0')}`
    const purchases: CardPurchase[] = []
    const payments: CardPayment[] = []
    for (let i = 0; i < 40; i += 1) {
      const cardId = next(2) ? cardA : cardB
      const month = 1 + next(6)
      const amount = `${1 + next(90)}.${10 + next(90)}`
      const billingDate = day(month, 8)
      const dueDate = day(month + next(2), 28)
      const id = await buy(cardId, amount, billingDate, billingDate, dueDate)
      purchases.push({ id, cardId, amount, billingDate, dueDate, purchaseDate: billingDate, paymentMethod: 'credit_card', status: 'pending' })
    }
    for (let i = 0; i < 15; i += 1) {
      const payment = { cardId: next(2) ? cardA : cardB, amount: `${1 + next(120)}.${10 + next(90)}`, paymentDate: day(1 + next(8), 1 + next(28)) }
      payments.push(payment)
      await pay(payment.cardId, payment.amount, payment.paymentDate)
    }
    const { rows } = await db.query<{ due: string; card: string; owed: string }>(`
      select card_id::text as card, due_date::text as due, sum(balance)::text as owed
      from card_purchase_balances('2030-12-31') group by 1, 2 order by 1, 2`)
    const expected = new Map<string, bigint>()
    const balances = cardPurchaseBalances(purchases, payments)
    for (const item of purchases) expected.set(`${item.cardId} ${item.dueDate}`, (expected.get(`${item.cardId} ${item.dueDate}`) ?? 0n) + (balances.get(item.id) ?? 0n))
    expect(new Map(rows.map((row) => [`${row.card} ${row.due}`, BigInt(row.owed.replace('.', ''))]))).toEqual(expected)
  })
})
