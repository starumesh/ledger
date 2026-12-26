import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { describe, expect, it } from 'vitest'
import type { CardPurchase } from '../src/domain/cardPurchase'
import { addDays, dueReminders, owedEmis, type UnpaidEmi } from '../src/domain/reminders'
import { withCardStatements } from '../src/domain/statements'

const today = '2026-12-26'
const cards = [{ id: 'c1', name: 'Regalia' }, { id: 'c2', name: 'Ace' }]
const buy = (id: string, amount: string, billingDate: string, dueDate: string, cardId = 'c1'): CardPurchase => ({ id, cardId, amount, purchaseDate: billingDate, billingDate, dueDate, paymentMethod: 'credit_card', status: 'pending' })
const emi = (id: string, dueDate: string, amountPaid = '0.00', loanId = 'l1'): UnpaidEmi => ({ id, loanId, loanName: 'Car loan', dueDate, emiAmount: '5000.00', amountPaid, paymentDate: null })
const remind = (purchases: CardPurchase[], emis: UnpaidEmi[] = [], cardPayments: { cardId: string; amount: string; paymentDate: string }[] = []) => dueReminders({ purchases, cardPayments, cards, emis, today })

describe('due date reminders', () => {
  it('covers overdue payments and the next seven days, into the next month, soonest first', () => {
    const found = remind(
      [buy('late', '100.00', '2026-11-10', '2026-11-28'), buy('edge', '200.00', '2026-12-10', '2027-01-02', 'c2'), buy('far', '300.00', '2026-12-10', '2027-01-03')],
      [emi('today', '2026-12-26'), emi('next', '2027-01-03')],
    )
    expect(found.map((item) => [item.name, item.dueDate, item.amount])).toEqual([['Regalia bill', '2026-11-28', '100.00'], ['Car loan EMI', '2026-12-26', '5000.00'], ['Ace bill', '2027-01-02', '200.00']])
  })

  it('shows one bill for all of its purchases, less what is paid, and drops it once it is settled', () => {
    const purchases = [buy('a', '100.00', '2026-12-10', '2026-12-28'), buy('b', '50.50', '2026-12-10', '2026-12-28')]
    const paid = (amount: string) => remind(purchases, [], [{ cardId: 'c1', amount, paymentDate: '2026-12-20' }]).map((item) => item.amount)
    expect(paid('40.00')).toEqual(['110.50'])
    expect(paid('150.50')).toEqual([])
  })

  it('includes a bill that is only known from its uploaded statement', () => {
    const billed = withCardStatements([], [{ id: 's', month: '2026-12-01', updatedAt: '', kind: 'card', cardId: 'c2', statementDate: '2026-12-08', dueDate: '2026-12-27', amountDue: '900.00', outstanding: null }])
    expect(remind(billed)).toMatchObject([{ kind: 'card', cardId: 'c2', dueDate: '2026-12-27', amount: '900.00' }])
  })

  it('asks only for the rest of a part paid EMI', () => {
    expect(remind([], [emi('a', '2026-12-28', '1500.00')])[0].amount).toBe('3500.00')
  })

  it('leaves out closed loans and anything a loan statement already settled', () => {
    const emis = [emi('nov', '2026-11-05'), emi('dec', '2026-12-05'), emi('closed', '2026-12-05', '0.00', 'l2')]
    const loans = (statementDue: string | null) => [{ id: 'l1', status: 'active', statementDue }, { id: 'l2', status: 'foreclosed', statementDue: null }]
    expect(owedEmis(emis, loans(null)).map((item) => item.id)).toEqual(['nov', 'dec'])
    expect(owedEmis(emis, loans('2026-12-07')).map((item) => item.id)).toEqual(['dec'])
  })

  it('counts days across a year end', () => {
    expect(addDays('2026-12-26', 7)).toBe('2027-01-02')
  })
})

describe('recording an EMI from its reminder', () => {
  it('can be paid and taken back, for a loan entered by hand and one set by a statement', async () => {
    const user = '11111111-1111-1111-1111-111111111111'
    const db = new PGlite()
    await db.exec(`create schema auth; create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;`)
    for (const file of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
    await db.exec(`grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
      -- New accounts here are approved. tests/approval.test.ts covers the ones that are not.
      alter table account_approvals alter approved set default true;
      insert into auth.users values ('${user}', 'a@example.com', '{"username":"usera","display_name":"User A"}');
      set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false);
      insert into financial_accounts (name, kind, opening_balance, opening_on) values ('Bank', 'bank', 1000, '2026-01-01');`)
    const one = async <T>(sql: string) => (await db.query<{ value: T }>(sql)).rows[0].value
    const unpaid = () => one<number>(`select count(*)::int as value from loan_installments_v where due_date <= '2027-01-02' and derived_status not in ('paid', 'foreclosed')`)
    const loan = await one<string>(`select create_loan('Car', 'Bank', '', 'car', 1000, 0, '2026-12-28', 1, 1000, '2026-12-28')::text as value`)
    for (const fromStatement of [false, true]) {
      if (fromStatement) await db.exec(`select apply_loan_statement('${loan}', 1000, '2026-12-28', 1, 1000, '2026-12-20')`)
      const id = await one<string>(`select id::text as value from loan_installments_v where loan_id = '${loan}'`)
      expect(await unpaid()).toBe(1)
      await db.exec(`select record_installment_payment('${id}', 1000, '2026-12-26', 'partial', (select id from financial_accounts))`)
      expect(await unpaid()).toBe(0)
      // The same three writes as recordEmiPayment makes to undo it.
      await db.exec(`delete from loan_installment_payments where installment_id = '${id}';
        update loan_installments set amount_paid = 0, payment_date = null, status = 'upcoming' where id = '${id}';
        update loans set status = 'active' where id = '${loan}' and status = 'completed'`)
      expect(await unpaid()).toBe(1)
      expect(await one(`select status as value from loans`)).toBe('active')
    }
  }, 60000)
})
