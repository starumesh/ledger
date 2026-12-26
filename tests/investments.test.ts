import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
import { INVESTMENT_ENTRY_KINDS, INVESTMENT_KINDS, INVESTMENT_RETURN_ENTRIES, holdingFigures, investedPayments, investmentEntries, investmentKindOf, likelyIncluded, movedSince, sameHolding, periodTotals, splitInvested, type EntryLinks, type Investment, type InvestmentMovement } from '../src/domain/investments'
import { NEW_INVESTMENT, emptyDraft, entryOptions, investmentEntry, resolveType, validateEntry, visibleFields } from '../src/domain/ledger'

const holding = (extra: Partial<Investment> = {}): Investment => ({
  id: 'h', kind: 'sip', section: '', name: 'Fund', institution: '', invested: '50000.00', currentValue: '60000.00', valuedOn: '2026-12-20', valuedAt: '2026-12-20T10:00:00Z',
  units: '', annualRate: '', monthlyAmount: '', startedOn: '', maturesOn: '', maturityAmount: '', notes: '', enabled: true, ...extra,
})
const move = (extra: Partial<InvestmentMovement> = {}): InvestmentMovement => ({ entryId: 'e', investmentId: 'h', kind: 'paid-in', amount: 500000n, day: '2026-12-25', recordedAt: '2026-12-25T10:00:00Z', enteredAt: '2026-12-25T10:00:00Z', included: false, ...extra })

describe('entry types', () => {
  it('offers one money-out type for each section and three money-in types', () => {
    const options = entryOptions([])
    for (const name of INVESTMENT_ENTRY_KINDS) expect(options).toContainEqual({ name, flow: 'expense' })
    for (const name of INVESTMENT_RETURN_ENTRIES) expect(options).toContainEqual({ name, flow: 'income' })
    expect(resolveType('PPF', 'expense')).toBe('Expense')
    expect(resolveType('Dividend', 'income')).toBe('Investment Credit')
  })

  it('does not repeat a type that is also a saved category', () => {
    const options = entryOptions([{ name: 'Crypto', kind: 'expense', enabled: true, isSystem: true }, { name: 'NSC', kind: 'expense', enabled: false, isSystem: true }])
    expect(options.filter((option) => option.name === 'Crypto')).toHaveLength(1)
    expect(options.some((option) => option.name === 'NSC')).toBe(false)
  })

  it('asks for a holding only on investment entries', () => {
    expect(visibleFields('Mutual fund / SIP', 'pending', 'expense')).toContain('investment')
    expect(visibleFields('Dividend', 'expected', 'income')).toContain('investment')
    expect(visibleFields('Dividend', 'expected', 'income')).not.toContain('source')
    expect(visibleFields('Investment credit', 'expected')).toContain('source')
    expect(visibleFields('Rent', 'pending', 'expense')).not.toContain('investment')
    expect(investmentEntry('Bonds', 'income')).toBe(null)
  })

  it('recognises the short names people type', () => {
    expect(['FD', 'rd', 'SIP', 'Equity', 'stocks', 'EPF', 'PF', 'constructor'].map(investmentKindOf)).toEqual(['fd', 'rd', 'sip', 'stocks', 'stocks', 'epf', 'epf', null])
  })

  it('needs a name for a new holding', () => {
    const draft = { ...emptyDraft('PPF', '2026-12-25'), flow: 'expense' as const, amount: '500', investment: NEW_INVESTMENT }
    expect(validateEntry(draft)).toEqual(['Enter a name for the new investment.'])
    expect(validateEntry({ ...draft, investmentName: 'My PPF' })).toEqual([])
  })
})

describe('what a holding stands at', () => {
  it('adds entries made after its figures', () => {
    expect(holdingFigures(holding(), [move()])).toEqual({ invested: 5500000n, value: 6500000n, valued: true, since: 500000n })
  })

  it('does not add an older entry typed in later, because the figures already include it', () => {
    expect(holdingFigures(holding(), [move({ day: '2026-12-05' })]).value).toBe(6000000n)
  })

  it('counts an entry that was still unpaid when the figures were entered', () => {
    expect(movedSince(holding(), move({ day: '2026-12-05', enteredAt: '2026-12-04T10:00:00Z' }))).toBe(true)
  })

  it('splits the day itself by when each was saved', () => {
    expect(movedSince(holding(), move({ day: '2026-12-20', recordedAt: '2026-12-20T09:00:00Z' }))).toBe(false)
    expect(movedSince(holding(), move({ day: '2026-12-20', recordedAt: '2026-12-20T11:00:00Z' }))).toBe(true)
  })

  it('counts at cost until a value is entered', () => {
    expect(holdingFigures(holding({ currentValue: null }), [move()])).toEqual({ invested: 5500000n, value: 5500000n, valued: false, since: 500000n })
  })

  it('takes a withdrawal off value and the same share off invested, and stops at zero', () => {
    expect(holdingFigures(holding(), [move({ kind: 'withdrawn', amount: 3000000n })])).toMatchObject({ invested: 2500000n, value: 3000000n })
    expect(holdingFigures(holding(), [move({ kind: 'withdrawn', amount: 9000000n })])).toMatchObject({ invested: 0n, value: 0n })
  })

  it('counts an investment added first and entered in the ledger later only once', () => {
    const deposit = holding({ kind: 'fd', invested: '5000.00', currentValue: null })
    expect(holdingFigures(deposit, [move({ included: true })]).value).toBe(500000n)
    expect(holdingFigures(holding(), [move({ kind: 'withdrawn', included: true })]).value).toBe(6000000n)
  })

  it('suggests that an entry is already included only when it looks like the same money', () => {
    const deposit = holding({ invested: '5000.00' })
    const guess = (day: string, amount: string, paysIn = true) => likelyIncluded(deposit, { day, amount, paysIn })
    expect(guess('2026-12-20', '100')).toBe(true)
    expect(guess('2026-12-23', '5000')).toBe(true)
    expect(guess('2026-12-23', '4000')).toBe(false)
    expect(guess('2027-01-20', '5000')).toBe(false)
    expect(guess('2026-12-23', '5000', false)).toBe(false)
  })

  it('spots an investment that is already there', () => {
    expect(sameHolding([holding()], 'sip', ' fund ')?.id).toBe('h')
    expect(sameHolding([holding()], 'ppf', 'Fund')).toBeUndefined()
    expect(sameHolding([holding({ enabled: false })], 'sip', 'Fund')).toBeUndefined()
  })

  it('ignores entries of other holdings', () => {
    expect(holdingFigures(holding(), [move({ investmentId: 'x' })]).since).toBe(0n)
  })
})

describe('entries on the Investments screen', () => {
  const expense = (id: string, name: string, extra = {}) => ({ id, name, categoryName: name, paymentMethod: 'bank', amount: '5000.00', amountPaid: '5000.00', billingDate: '2026-12-05', notes: null, status: 'paid', ...extra })
  const income = (id: string, source: string, extra = {}) => ({ id, source, categoryName: source, description: null, notes: null, expectedAmount: '900.00', actualAmount: '900.00', expectedDate: '2026-12-10', actualDate: '2026-12-11', status: 'received', updatedAt: '2026-12-25T10:00:00Z', ...extra })
  const links: EntryLinks = { expenses: new Map([['a', { investmentId: 'h', enteredAt: '2026-12-25T09:00:00Z', included: false }]]), income: new Map([['w', { investmentId: 'h', included: false }], ['d', { investmentId: 'h', included: false }]]) }

  it('picks out investment entries and moves money only for linked ones', () => {
    const { entries, movements } = investmentEntries(
      [expense('a', 'Mutual fund / SIP'), expense('b', 'FD', { amountPaid: '0.00', status: 'pending' }), expense('c', 'Rent')],
      [income('d', 'Dividend'), income('w', 'Investment withdrawal'), income('s', 'Salary')],
      // Marking an entry paid dates the payment on the day it was marked.
      [{ expenseId: 'a', amount: '5000.00', paymentDate: '2026-12-25', recordedAt: '2026-12-25T10:00:00Z' }], links)
    expect(entries.map((entry) => entry.id).sort()).toEqual(['a', 'b', 'd', 'w'])
    expect(movements.map((item) => [item.kind, item.day])).toEqual([['paid-in', '2026-12-05'], ['withdrawn', '2026-12-11']])
    expect(periodTotals(entries)).toEqual({ paidIn: 500000n, pending: 500000n, returns: 90000n, withdrawn: 90000n })
  })
})

describe('invested money in Insights', () => {
  const expense = (id: string, name: string, extra = {}) => ({ id, name, categoryName: '', paymentMethod: 'upi', amount: '100.00', amountPaid: '100.00', billingDate: '2026-11-30', notes: null, status: 'paid', ...extra })
  const pay = (expenseId: string, amount: string, paymentDate: string) => ({ expenseId, accountId: 'a', amount, paymentDate, recordedAt: '2026-12-01T10:00:00Z' })
  const links: EntryLinks = { expenses: new Map([['coins', { investmentId: 'g', enteredAt: '', included: false }]]), income: new Map() }
  const invested = investedPayments(
    [expense('rent', 'Rent'), expense('sip', 'SIP'), expense('cat', 'Monthly', { categoryName: 'PPF' }), expense('coins', 'Jeweller'), expense('card', 'Crypto', { paymentMethod: 'credit_card' })],
    [pay('rent', '900.00', '2026-12-02'), pay('sip', '50.25', '2026-12-01'), pay('sip', '49.75', '2027-01-01'), pay('cat', '10.00', '2026-12-31'), pay('coins', '20.00', '2026-12-05'), pay('card', '70.00', '2026-12-05')],
    links, [holding({ id: 'g', kind: 'other', section: 'Gold' })])

  it('names each payment by its type and leaves out spending and card purchases', () => {
    expect(invested.map((payment) => [payment.expenseId, payment.type])).toEqual([['sip', 'Mutual funds and SIPs'], ['sip', 'Mutual funds and SIPs'], ['cat', 'Public Provident Fund (PPF)'], ['coins', 'Gold']])
  })

  it('takes only what was paid in the dates out of expenses', () => {
    expect(splitInvested({ start: '2026-12-01', end: '2026-12-31', expensesPaid: '980.25' }, invested)).toEqual({ invested: '80.25', spent: '900.00' })
  })
})

describe('investments in the database', () => {
  const user = '11111111-1111-1111-1111-111111111111'
  const other = '22222222-2222-2222-2222-222222222222'
  const id = 'aaaaaaaa-0000-0000-0000-000000000000'
  let db: PGlite
  const actAs = (who: string) => db.exec(`select set_config('request.jwt.claim.sub', '${who}', false)`)
  const one = async <T>(sql: string): Promise<T> => (await db.query<{ value: T }>(sql)).rows[0].value

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;`)
    const files = readdirSync('supabase/migrations').sort()
    const run = (file: string) => db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
    const mine = '20261227090000_investments.sql'
    for (const file of files.filter((file) => file < mine)) await run(file)
    // One person signs up before the file is run, with a category of their own, and one after.
    await db.exec(`insert into auth.users values ('${user}', 'a@example.com', '{"username":"usera"}'); insert into categories (user_id, name, kind) values ('${user}', 'crypto', 'expense');`)
    await run(mine)
    // The earlier files that are pasted in by hand must still run again after this one.
    for (const file of files.filter((file) => file >= '20261225')) await run(file)
    await db.exec(`grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
      -- New accounts here are approved. tests/approval.test.ts covers the ones that are not.
      alter table account_approvals alter approved set default true;
      insert into auth.users values ('${other}', 'b@example.com', '{"username":"userb"}'); set role authenticated;`)
    await actAs(user)
  }, 60000)

  it('gives everyone the categories once', async () => {
    const names = `lower(name) in (${[...INVESTMENT_ENTRY_KINDS, ...INVESTMENT_RETURN_ENTRIES].map((name) => `'${name.toLowerCase()}'`).join(',')})`
    for (const who of [user, other]) {
      await actAs(who)
      expect(await one(`select count(*)::int as value from categories where ${names}`)).toBe(INVESTMENT_KINDS.length + 3)
    }
    await actAs(user)
  })

  it('takes every kind the app offers', async () => {
    for (const kind of INVESTMENT_KINDS) await db.exec(`insert into investments (kind, name) values ('${kind.id}', 'Try ${kind.id}')`)
    await db.exec(`delete from investments`)
  })

  it('keeps a person to their own holdings', async () => {
    await db.exec(`insert into investments (id, kind, name, invested) values ('${id}', 'sip', 'Fund', 100)`)
    await actAs(other)
    expect(await one('select count(*)::int as value from investments')).toBe(0)
    await expect(db.exec(`insert into expenses (name, amount, payment_method, billing_date, investment_id) values ('SIP', 1, 'bank', '2026-12-25', '${id}')`)).rejects.toThrow()
    await actAs(user)
  })

  it('restamps the figures only when they change, and keeps entries when a holding goes', async () => {
    const stamp = () => one<string>(`select valued_at::text as value from investments where id = '${id}'`)
    const first = await stamp()
    await db.exec(`update investments set notes = 'x' where id = '${id}'`)
    expect(await stamp()).toBe(first)
    await db.exec(`update investments set current_value = 120 where id = '${id}'`)
    expect(await stamp()).not.toBe(first)
    await db.exec(`insert into expenses (name, amount, payment_method, billing_date, investment_id) values ('SIP', 5, 'bank', '2026-12-25', '${id}')`)
    await db.exec(`delete from investments where id = '${id}'`)
    expect(await one(`select count(*)::int as value from expenses where name = 'SIP' and investment_id is null and user_id = '${user}'`)).toBe(1)
  })
})
