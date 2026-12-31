import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { cardBillsDue, type CardPurchase } from '../src/domain/cardPurchase'
import { billDateFor, billStage, cardBillNotes, cardBillProblems, statementMovements, withCardStatements, type StatementUpload } from '../src/domain/statements'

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
/** Added on the bill date, unless told otherwise. The bill is final by then. */
const buy = (amount: string, added = "'2030-02-08 00:30+05:30'") => db.exec(`
  insert into expenses (card_id, name, amount, payment_method, purchase_date, billing_date, due_date, created_at) values ('${card}', 'Card expense', ${amount}, 'credit_card', '2030-01-20', '2030-02-08', '2030-02-28', ${added})`)
const pay = (amount: string, date: string) => db.exec(`
  with s as (insert into card_statements (card_id, statement_date, due_date, total_due, minimum_due) values ('${card}', '${date}', '${date}', ${amount}, 0) returning id)
  insert into card_statement_payments (statement_id, account_id, amount, payment_date) select id, '${bank}', ${amount}, '${date}' from s`)
const account = (spent: string, received: string) => db.exec(`insert into statement_uploads (account_id, month, spent, received) values ('${bank}', '2030-01-01', ${spent}, ${received})`)
const spend = async (amount: string, paid: boolean) => {
  const id = await one<string>(`insert into expenses (account_id, name, amount, payment_method, billing_date, due_date) values ('${bank}', 'Rent', ${amount}, 'bank', '2030-01-05', '2030-01-05') returning id::text as value`)
  if (paid) await db.exec(`insert into expense_payments (expense_id, account_id, amount, payment_date) values ('${id}', '${bank}', ${amount}, '2030-01-05')`)
}

describe('a card purchase that waits to be confirmed', () => {
  const rule = 'dddddddd-0000-0000-0000-000000000000'
  /** Added by itself, before or after an amount was entered for its bill. */
  const wait = (amount: string, added = "'2030-01-20 10:00+05:30'") => one<string>(`
    with r as (insert into recurring_rules (id, kind, cadence, start_date, name, amount, card_id, payment_method, enabled) values ('${rule}', 'expense', 'monthly', '2030-01-20', 'Netflix', ${amount}, '${card}', 'credit_card', false) on conflict (id) do update set amount = excluded.amount returning id)
    insert into expenses (card_id, name, amount, payment_method, purchase_date, billing_date, due_date, created_at, recurring_rule_id, recurring_on, to_confirm)
    select '${card}', 'Netflix', ${amount}, 'credit_card', '2030-01-20', '2030-02-08', '2030-02-28', ${added}, id, '2030-01-20', true from r returning id::text as value`)
  /** A little later than an amount entered just now, because the clock here moves in steps. */
  const LATER = "clock_timestamp() + interval '1 second'"
  const owed = () => one<string>(`select coalesce(sum(balance), 0)::text as value from card_purchase_balances('2030-02-28')`)
  const due = () => one<string>(`select amount_due::text as value from statement_uploads`)
  const listed = () => one<number>(`select jsonb_array_length(card_activity('2030-02-01', '2030-01-25')->'purchases') as value`)
  const confirm = () => db.exec('update expenses set to_confirm = false where to_confirm')
  beforeEach(() => db.exec('delete from recurring_rules'))

  it('joins its bill once it is confirmed, while the projected closing plans for it all along', async () => {
    await buy('100')
    await wait('40')
    expect([await owed(), await listed(), await closing('2030-02-01'), await part('2030-02-01', 'cardToConfirm')]).toEqual(['100.00', 1, '860.00', '40.00'])
    await confirm()
    expect([await owed(), await listed(), await closing('2030-02-01'), await part('2030-02-01', 'cardToConfirm')]).toEqual(['140.00', 2, '860.00', '0.00'])
  })

  it('raises an outstanding amount only when it is confirmed, and lowers it when that is taken back', async () => {
    await bill('250')
    await wait('40', LATER)
    expect([await due(), await owed(), await closing('2030-02-01'), await part('2030-02-01', 'cardToConfirm')]).toEqual(['250.00', '250.00', '710.00', '40.00'])
    await confirm()
    expect([await due(), await owed(), await closing('2030-02-01')]).toEqual(['290.00', '290.00', '710.00'])
    await db.exec('update expenses set to_confirm = true')
    expect(await due()).toBe('250.00')
    await db.exec('delete from expenses')
    expect(await due()).toBe('250.00')
  })

  it('is part of an amount entered after it was added, confirmed or not', async () => {
    await wait('40', "'2020-01-20 10:00+05:30'")
    await bill('250')
    for (const step of [async () => undefined, confirm]) {
      await step()
      expect([await due(), await owed(), await closing('2030-02-01'), await part('2030-02-01', 'cardToConfirm')]).toEqual(['250.00', '250.00', '750.00', '0.00'])
    }
  })

  it('is planned for once when the bill is paid before it is confirmed', async () => {
    await buy('100')
    await wait('40')
    await pay('140', '2030-02-20')
    expect([await closing('2030-02-01'), await part('2030-02-01', 'cardToConfirm')]).toEqual(['860.00', '0.00'])
  })

  it('counts when its rule is gone, because it can no longer be confirmed', async () => {
    await bill('250')
    await wait('40', LATER)
    await db.exec('delete from recurring_rules')
    expect([await due(), await owed()]).toEqual(['290.00', '290.00'])
  })

  it('is taken off an amount it was added to earlier, once, when the update runs', async () => {
    await bill('250')
    await wait('40', LATER)
    const entered = () => one<string>(`select entered_amount || ' ' || entered_at as value from statement_uploads`)
    const before = await entered()
    await db.exec('reset role; alter table statement_uploads disable trigger statement_uploads_entered; update statement_uploads set amount_due = 290; alter table statement_uploads enable trigger statement_uploads_entered')
    try {
      for (let times = 0; times < 2; times += 1) {
        await db.exec(readFileSync('supabase/migrations/20270113090000_confirmed_card_bills.sql', 'utf8'))
        expect([await due(), await entered()]).toEqual(['250.00', before])
      }
    } finally {
      await db.exec('set role authenticated')
    }
  })
})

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

  it('counts the amount entered even when the purchases are more, until that amount is removed', async () => {
    await buy('100')
    await buy('30')
    await bill('60')
    expect(await closing('2030-02-01')).toBe('940.00')
    await pay('60', '2030-02-20')
    expect(await one<string>(`select sum(balance)::text as value from card_purchase_balances('2030-02-28')`)).toBe('0.00')
    await db.exec('delete from card_statement_payments; delete from card_statements; delete from expenses where amount = 100')
    expect(await closing('2030-02-01')).toBe('940.00')
    await db.exec('delete from statement_uploads')
    expect(await closing('2030-02-01')).toBe('970.00')
  })

  it('goes up with entries added before the bill date, and down again when they change or go', async () => {
    const due = () => one<string>(`select amount_due::text || ' of ' || entered_amount::text as value from statement_uploads`)
    await buy('100', 'now()')
    await bill('60')
    expect(await due()).toBe('60.00 of 60.00')
    // Only what is added later counts, and the clock here moves in whole milliseconds.
    await new Promise((done) => setTimeout(done, 5))
    await buy('30', 'now()')
    await buy('7', "'2030-02-07 23:30+05:30'")
    expect(await due()).toBe('97.00 of 60.00')
    expect(await closing('2030-02-01')).toBe('903.00')
    await buy('500')
    expect(await due()).toBe('97.00 of 60.00')
    await db.exec(`update expenses set amount = 40 where amount = 30; update expenses set amount = 90 where amount = 100; update expenses set notes = 'x'`)
    expect(await due()).toBe('107.00 of 60.00')
    await db.exec(`update expenses set billing_date = '2030-03-08', due_date = '2030-03-28' where amount = 7; delete from expenses where amount in (40, 90, 500)`)
    expect(await due()).toBe('60.00 of 60.00')
  })

  it('stays out of the bills of other cards and other people', async () => {
    await bill('60')
    await actAs(other)
    await db.exec(`insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('B', 'Bank', 1, 8, 28);
      insert into expenses (card_id, name, amount, payment_method, billing_date, due_date) select id, 'Card expense', 30, 'credit_card', '2030-02-08', '2030-02-28' from credit_cards`)
    await actAs(user)
    expect(await one<string>('select amount_due::text as value from statement_uploads')).toBe('60.00')
    await db.exec(`insert into credit_cards (id, name, bank, credit_limit, billing_day, due_day) values ('bbbbbbbb-0000-0000-0000-000000000000', 'C', 'Bank', 1, 8, 28);
      insert into expenses (card_id, name, amount, payment_method, billing_date, due_date) values ('bbbbbbbb-0000-0000-0000-000000000000', 'Card expense', 30, 'credit_card', '2030-02-08', '2030-02-28')`)
    expect(await one<string>('select amount_due::text as value from statement_uploads')).toBe('60.00')
  })

  it('is owed from the day it is entered, before the bill is out', async () => {
    await bill('60')
    const owed = (day: string) => one<string>(`select net_worth_balances('${day}', '${day}')->-1->>'cards' as value`)
    expect([await owed('2020-01-31'), await owed('2029-12-31')]).toEqual(['0.00', '60.00'])
  })

  it('starts again from an amount that is entered again', async () => {
    await bill('60')
    await buy('30', 'now()')
    await bill('200')
    expect(await one<string>(`select amount_due::text || ' of ' || entered_amount::text as value from statement_uploads`)).toBe('200.00 of 200.00')
    await db.exec('delete from expenses')
    expect(await closing('2030-02-01')).toBe('800.00')
  })

  it('owes the partner in Family the same amount', async () => {
    await buy('100')
    await buy('30')
    await bill('60')
    await db.exec('reset role')
    try {
      expect(await one<string>(`select family_card_owed('${card}', '2030-02-28')::text as value`)).toBe('60.00')
    } finally {
      await db.exec('set role authenticated')
    }
    await actAs(other)
    expect(await one<number>(`select count(*)::int as value from counted_card_purchases('${user}')`)).toBe(0)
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
    expect(cardBillsDue(withCardStatements([purchase], [{ ...upload, amountDue: '60.00' }]), [], '2030-02')).toMatchObject([{ amount: '60.00' }])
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
    expect(notes('250.00', [buy('p1', '100.00', '2030-02-28')])).toEqual(['Card bill due for February 2030 becomes Rs 250.00. Your entries for it add up to Rs 100.00. They stay as records, and only the amount you enter here counts.'])
    expect(notes('60.00', [buy('p1', '100.00', '2030-02-28')])[0]).toMatch(/^Card bill due for February 2030 becomes Rs 60\.00\./)
  })

  it('is an outstanding amount until the bill date, and a bill from then on', () => {
    expect(billStage('2030-02-08', '2030-02-07')).toBe('outstanding')
    expect(billStage('2030-02-08', '2030-02-08')).toBe('bill')
    expect(cardBillProblems({ amount: null, dueDate: '2030-02-26', month: '2030-02-01', stage: 'outstanding' })).toEqual(['Enter the outstanding amount, such as 25000.'])
  })

  it('mentions an earlier bill that is still unpaid', () => {
    expect(notes('250.00', [buy('p1', '40.00', '2030-01-28')])[1]).toMatch(/^Rs 40\.00 from earlier bills on this card is still unpaid here and counts separately\./)
  })

  it('needs a total and a due date in the month on screen', () => {
    expect(cardBillProblems({ amount: '250.00', dueDate: '2030-02-26', month: '2030-02-01' })).toEqual([])
    expect(cardBillProblems({ amount: null, dueDate: '', month: '2030-02-01' })).toEqual(['Enter the total due, such as 25000.', 'Enter the due date.'])
    expect(cardBillProblems({ amount: '250.00', dueDate: '2030-03-01', month: '2030-02-01' })).toEqual(['Choose a due date in February 2030. For another month’s bill, open that month first.'])
  })
})
