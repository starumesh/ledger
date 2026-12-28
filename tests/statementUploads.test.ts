import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { cardBillsDue, type CardPurchase } from '../src/domain/cardPurchase'
import { billDateFor, cardBillNotes, cardBillProblems, statementMovements, withCardStatements, type StatementUpload } from '../src/domain/statements'

const user = '11111111-1111-1111-1111-111111111111'
const other = '22222222-2222-2222-2222-222222222222'
const card = 'aaaaaaaa-0000-0000-0000-000000000000'
const bank = 'cccccccc-0000-0000-0000-000000000000'
let db: PGlite

const one = async <T>(sql: string): Promise<T> => (await db.query<{ value: T }>(sql)).rows[0].value
const part = (month: string, key: string) => one<string>(`select month_report('${month}')->'projection'->>'${key}' as value`)
const closing = (month: string) => part(month, 'closing')
const actAs = (id: string) => db.exec(`select set_config('request.jwt.claim.sub', '${id}', false)`)

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
  `)
  const files = readdirSync('supabase/migrations').sort()
  for (const file of files) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  // Running the last file twice must be harmless, because it is pasted into the SQL editor by hand.
  await db.exec(readFileSync(`supabase/migrations/${files[files.length - 1]}`, 'utf8'))
  await db.exec(`
    grant usage on schema auth to authenticated;
    grant execute on function auth.uid() to authenticated;
    -- New accounts here are approved. tests/approval.test.ts covers the ones that are not.
    alter table account_approvals alter approved set default true;
    insert into auth.users values ('${user}', 'a@example.com', '{"username":"usera","display_name":"User A"}'), ('${other}', 'b@example.com', '{"username":"userb","display_name":"User B"}');
    set role authenticated;`)
  await actAs(user)
  await db.exec(`
    insert into financial_accounts (id, name, kind, opening_balance, opening_on) values ('${bank}', 'Bank', 'bank', 1000, '2030-01-01');
    insert into credit_cards (id, name, bank, credit_limit, billing_day, due_day) values ('${card}', 'A', 'Bank', 100000, 8, 28);`)
}, 60000)

beforeEach(async () => {
  await actAs(user)
  await db.exec('delete from statement_uploads; delete from expenses; delete from income_entries; delete from card_statement_payments; delete from card_statements; delete from loan_installment_payments; delete from loans')
})

const bill = (amount: string) => db.exec(`
  insert into statement_uploads (card_id, month, statement_date, due_date, amount_due) values ('${card}', '2030-02-01', '2030-02-08', '2030-02-26', ${amount})
  on conflict (user_id, card_id, month) do update set amount_due = excluded.amount_due`)
const buy = (amount: string) => db.exec(`
  insert into expenses (card_id, name, amount, payment_method, purchase_date, billing_date, due_date) values ('${card}', 'Card expense', ${amount}, 'credit_card', '2030-01-20', '2030-02-08', '2030-02-28')`)
const pay = (amount: string, date: string) => db.exec(`
  with s as (insert into card_statements (card_id, statement_date, due_date, total_due, minimum_due) values ('${card}', '${date}', '${date}', ${amount}, 0) returning id)
  insert into card_statement_payments (statement_id, account_id, amount, payment_date) select id, '${bank}', ${amount}, '${date}' from s`)
const account = (spent: string, received: string) => db.exec(`insert into statement_uploads (account_id, month, spent, received) values ('${bank}', '2030-01-01', ${spent}, ${received})`)
const spend = async (amount: string, paid: boolean) => {
  const id = await one<string>(`insert into expenses (account_id, name, amount, payment_method, billing_date, due_date) values ('${bank}', 'Rent', ${amount}, 'bank', '2030-01-05', '2030-01-05') returning id::text as value`)
  if (paid) await db.exec(`insert into expense_payments (expense_id, account_id, amount, payment_date) values ('${id}', '${bank}', ${amount}, '2030-01-05')`)
}

describe('uploaded card bill', () => {
  it('counts the statement total once, whatever is already entered', async () => {
    await bill('250')
    expect(await closing('2030-02-01')).toBe('750.00')
    await buy('100')
    expect(await closing('2030-02-01')).toBe('750.00')
    expect(await closing('2030-01-01')).toBe('1000.00')
  })

  it('replaces the earlier figure for the same month', async () => {
    await bill('250')
    await bill('300')
    expect(await closing('2030-02-01')).toBe('700.00')
  })

  it('is settled by a card bill payment', async () => {
    await buy('100')
    await bill('250')
    await pay('250', '2030-02-20')
    expect(await closing('2030-02-01')).toBe('750.00')
    expect(await closing('2030-03-01')).toBe('750.00')
    expect(await one<string>(`select sum(balance)::text as value from card_purchase_balances('2030-02-28')`)).toBe('0.00')
  })

  it('never lowers a bill below the purchases entered', async () => {
    await buy('100')
    await bill('60')
    expect(await closing('2030-02-01')).toBe('900.00')
  })
})

describe('uploaded account totals', () => {
  it('adds only what the saved entries do not explain', async () => {
    await spend('300', true)
    await account('500', '0')
    expect(await closing('2030-01-01')).toBe('500.00')
    expect(await closing('2030-02-01')).toBe('500.00')
  })

  it('treats a pending entry as part of the statement', async () => {
    await spend('300', false)
    await account('500', '0')
    expect(await closing('2030-01-01')).toBe('500.00')
    expect(await closing('2030-02-01')).toBe('500.00')
  })

  it('does not count expected income twice', async () => {
    await db.exec(`insert into income_entries (source, account_id, expected_amount, expected_date) values ('Salary', '${bank}', 400, '2030-01-10')`)
    await account('0', '700')
    expect(await part('2030-01-01', 'income')).toBe('700.00')
    expect(await closing('2030-01-01')).toBe('1700.00')
  })

  it('stays out of another person’s totals', async () => {
    await account('500', '0')
    await actAs(other)
    expect(await one<number>('select count(*)::int as value from statement_uploads')).toBe(0)
    expect(await one<number>('select count(*)::int as value from account_statement_gaps()')).toBe(0)
  })
})

describe('uploaded loan terms', () => {
  const loan = () => one<string>(`select create_loan('Car', 'Lender', '', 'car', 1200, 0, '2030-01-07', 12, 100, '2030-01-07')::text as value`)
  const overview = () => one<Record<string, unknown>>('select loan_overview()->0 as value')

  it('replaces the rest of the schedule and keeps one EMI in the month', async () => {
    const id = await loan()
    await db.exec(`select apply_loan_statement('${id}', 150, '2030-03-10', 5, 700, '2026-01-01')`)
    expect(await overview()).toMatchObject({ emisRemaining: 5, emiAmount: '150.00', emiDueDay: 10, endDate: '2030-07-10' })
    expect(await one<string>(`select string_agg(due_date::text || ' ' || emi_amount, ', ' order by due_date) as value from loan_installments where due_date between '2030-02-01' and '2030-04-30'`))
      .toBe('2030-02-07 100.00, 2030-03-10 150.00, 2030-04-10 150.00')
    expect(await part('2030-03-01', 'emis')).toBe('150.00')
  })

  it('uses the outstanding amount from the statement date on', async () => {
    const id = await loan()
    await db.exec(`select apply_loan_statement('${id}', 150, '2030-03-10', 5, 700, '2030-02-20')`)
    expect(await one<string>(`select loan_outstanding('${id}', '2030-02-19')::text as value`)).toBe('1200.00')
    expect(await one<string>(`select loan_outstanding('${id}', '2030-02-20')::text as value`)).toBe('700.00')
  })

  it('can be applied again for the same month and keeps EMIs that have a payment', async () => {
    const id = await loan()
    const terms = (emi: number) => db.exec(`select apply_loan_statement('${id}', ${emi}, '2030-03-10', 5, 700, '2026-01-01')`)
    await terms(150)
    await terms(160)
    await db.exec(`select record_installment_payment(id, 160, '2030-03-10', 'partial', '${bank}') from loan_installments where due_date = '2030-03-10'`)
    await terms(170)
    expect(await one<string>(`select string_agg(emi_amount::text, ',' order by due_date) as value from loan_installments where due_date >= '2030-03-01'`)).toBe('160.00,170.00,170.00,170.00,170.00')
  })

  it('refuses another person’s loan', async () => {
    const id = await loan()
    await actAs(other)
    await expect(db.exec(`select apply_loan_statement('${id}', 150, '2030-03-10', 5, 700, '2026-01-01')`)).rejects.toThrow('Active loan not found')
  })
})

describe('the same rules on the ledger screen', () => {
  const upload: StatementUpload = { kind: 'card', id: 'u1', cardId: card, month: '2030-02-01', statementDate: '2030-02-08', dueDate: '2030-02-26', amountDue: '250.00', outstanding: null, updatedAt: '' }
  const purchase: CardPurchase = { id: 'p1', cardId: card, amount: '100.00', paymentMethod: 'credit_card', purchaseDate: '2030-01-20', billingDate: '2030-02-08', dueDate: '2030-02-28', status: 'pending' }

  it('shows one bill for the statement total', () => {
    expect(cardBillsDue(withCardStatements([purchase], [upload]), [], '2030-02')).toMatchObject([{ dueDate: '2030-02-26', amount: '250.00' }])
    expect(cardBillsDue(withCardStatements([purchase], [{ ...upload, amountDue: '60.00' }]), [], '2030-02')).toMatchObject([{ amount: '100.00' }])
  })

  it('adds the missing account movements on the last day of the month', () => {
    const movements = [{ accountId: bank, kind: 'lent' as const, amount: '200.00', date: '2030-01-05' }, { accountId: bank, kind: 'received' as const, amount: '900.00', date: '2030-01-05' }]
    expect(statementMovements([{ kind: 'account', id: 'u2', accountId: bank, month: '2030-01-01', spent: '500.00', received: '800.00', updatedAt: '' }], movements, [{ id: bank, openingOn: '2030-01-01' }]))
      .toEqual([{ accountId: bank, kind: 'spent', amount: '300.00', date: '2030-01-31' }])
  })

  it('works out the bill date from the card cycle', () => {
    expect(billDateFor('2030-02-28', { billingDay: 8, dueDay: 28 })).toBe('2030-02-08')
    expect(billDateFor('2030-01-05', { billingDay: 18, dueDay: 5 })).toBe('2029-12-18')
  })
})

describe('typing the total of a card bill', () => {
  const buy = (id: string, amount: string, dueDate: string): CardPurchase => ({ id, cardId: card, amount, paymentMethod: 'credit_card', purchaseDate: dueDate, billingDate: dueDate, dueDate, status: 'pending' })
  const notes = (amountDue: string, purchases: CardPurchase[]) => cardBillNotes({ cardId: card, month: '2030-02-01', amountDue, purchases, cardPayments: [], money: (value) => `Rs ${value}` })

  it('says what the due becomes, and what is already entered', () => {
    expect(notes('250.00', [])).toEqual(['Card bill due for February 2030 becomes Rs 250.00.'])
    expect(notes('250.00', [buy('p1', '100.00', '2030-02-28')])).toEqual(['Card bill due for February 2030 becomes Rs 250.00. Rs 100.00 of it is already entered as purchases, so it is not counted again.'])
  })

  it('says when the purchases are more than the total', () => {
    expect(notes('60.00', [buy('p1', '100.00', '2030-02-28')])).toEqual(['Purchases already entered for this bill add up to Rs 100.00, which is more than this total. The higher figure stays as the Card bill due.'])
  })

  it('mentions an earlier bill that is still unpaid', () => {
    expect(notes('250.00', [buy('p1', '40.00', '2030-01-28')])[1]).toMatch(/^Rs 40\.00 from earlier bills on this card is still unpaid here\./)
  })

  it('needs a total and a due date in the month on screen', () => {
    expect(cardBillProblems({ amount: '250.00', dueDate: '2030-02-26', month: '2030-02-01' })).toEqual([])
    expect(cardBillProblems({ amount: null, dueDate: '', month: '2030-02-01' })).toEqual(['Enter the total due, such as 25000.', 'Enter the due date.'])
    expect(cardBillProblems({ amount: '250.00', dueDate: '2030-03-01', month: '2030-02-01' })).toEqual(['Choose a due date in February 2030. For another month’s bill, open that month first.'])
  })
})
