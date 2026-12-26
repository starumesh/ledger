import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Investment, InvestmentMovement } from '../src/domain/investments'
import { axisTicks, holdingValueOn, netWorthPoints, netWorthStart, type Balances, type InvestmentHistory, type InvestmentValue } from '../src/domain/netWorth'

const holding = (extra: Partial<Investment> = {}): Investment => ({
  id: 'h', kind: 'sip', section: '', name: 'Fund', institution: '', invested: '700.00', currentValue: '900.00', valuedOn: '2026-12-10', valuedAt: '2026-12-10T10:00:00Z',
  units: '', annualRate: '', monthlyAmount: '', startedOn: '', maturesOn: '', maturityAmount: '', notes: '', enabled: true, ...extra,
})
const value = (valuedOn: string, currentValue: string | null, invested = '500.00'): InvestmentValue => ({ valuedOn, currentValue, invested, valuedAt: `${valuedOn}T10:00:00Z` })
const history = (values: Record<string, InvestmentValue[]>, closedOn: Record<string, string> = {}): InvestmentHistory => ({ values: new Map(Object.entries(values)), closedOn: new Map(Object.entries(closedOn)) })
const kept = history({ h: [value('2026-10-10', '500.00'), value('2026-12-10', '900.00', '700.00')] })
const paidIn: InvestmentMovement = { entryId: 'e', investmentId: 'h', kind: 'paid-in', amount: 20000n, day: '2026-11-05', recordedAt: '2026-11-05T10:00:00Z', enteredAt: '2026-11-05T10:00:00Z', included: false }
const balance = (day: string, extra: Partial<Balances> = {}): Balances => ({ day, cash: '1000.00', cards: '100.00', loans: '300.00', ...extra })

describe('net worth over time', () => {
  it('uses the figures a holding had then, plus entries up to that day', () => {
    const on = (day: string) => holdingValueOn(holding(), kept, [paidIn], day)
    expect(on('2026-09-30')).toBe(null)
    expect(on('2026-10-31')).toBe(50000n)
    expect(on('2026-11-30')).toBe(70000n)
    expect(on('2026-12-31')).toBe(90000n)
  })

  it('adds accounts and investments and takes off cards and loans', () => {
    const points = netWorthPoints([balance('2026-10-31'), balance('2026-11-30'), balance('2026-12-26')], [holding()], kept, [paidIn], [])
    expect(points.map((point) => point.total)).toEqual([110000n, 130000n, 150000n])
    expect(points.at(-1)).toMatchObject({ cash: 100000n, investments: 90000n, cards: 10000n, loans: 30000n })
  })

  it('keeps a sold holding in the months before it was sold', () => {
    const sold = history({ h: [value('2026-10-10', '500.00')] }, { h: '2026-11-20' })
    const points = netWorthPoints([balance('2026-10-31'), balance('2026-11-30'), balance('2026-12-26')], [holding({ enabled: false })], sold, [], [])
    expect(points.map((point) => point.investments)).toEqual([50000n, 0n, 0n])
  })

  it('starts no earlier than the first saved value, unless the holding was new then', () => {
    expect(netWorthStart([holding()], kept)).toBe('2026-10-10')
    expect(netWorthStart([holding({ startedOn: '2024-01-01' })], kept)).toBe('2026-10-10')
    expect(netWorthStart([holding({ startedOn: '2026-10-02' })], kept)).toBe('0001-01-01')
    expect(netWorthStart([], history({}))).toBe('0001-01-01')
  })

  it('names what is counted for the first time, except a holding bought since the last point', () => {
    const accounts = [{ name: 'Bank', openingBalance: '10.00', openingOn: '2026-01-01' }, { name: 'Second bank', openingBalance: '10.00', openingOn: '2026-11-15' }, { name: 'Empty', openingBalance: '0.00', openingOn: '2026-11-15' }]
    const late = history({ h: [value('2026-11-10', '500.00')] })
    const days = [balance('2026-10-31'), balance('2026-11-30')]
    expect(netWorthPoints(days, [holding()], late, [], accounts).map((point) => point.added)).toEqual([[], ['Second bank', 'Fund']])
    expect(netWorthPoints(days, [holding({ startedOn: '2026-11-10' })], late, [], [])[1].added).toEqual([])
  })

  it('labels the axis with even steps around every total', () => {
    for (const totals of [[0, 0], [100000, 112000], [-50000, 30000], [-900000, -850000], [1.5, 2]]) {
      const ticks = axisTicks(totals)
      expect(ticks[0]).toBeLessThanOrEqual(Math.min(...totals))
      expect(ticks.at(-1)).toBeGreaterThanOrEqual(Math.max(...totals))
      expect(ticks.length).toBeGreaterThan(2)
      expect(ticks.length).toBeLessThan(8)
    }
    expect(axisTicks([0, 1000])[0]).toBe(0)
  })
})

describe('net worth in the database', () => {
  const user = '11111111-1111-1111-1111-111111111111'
  const other = '22222222-2222-2222-2222-222222222222'
  const id = (letter: string) => `${letter.repeat(8)}-0000-0000-0000-000000000000`
  const mine = '20261228150000_net_worth.sql'
  let db: PGlite
  const actAs = (who: string) => db.exec(`select set_config('request.jwt.claim.sub', '${who}', false)`)
  const one = async <T>(sql: string): Promise<T> => (await db.query<{ value: T }>(sql)).rows[0].value
  const balances = (from: string, today: string) => one<Balances[]>(`select net_worth_balances('${from}', '${today}') as value`)
  const values = async () => (await db.query<{ day: string; worth: string }>(`select valued_on::text as day, current_value::text as worth from investment_values where investment_id = '${id('a')}' order by valued_on`)).rows.map((row) => [row.day, row.worth])

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;`)
    const files = readdirSync('supabase/migrations').sort()
    const run = (file: string) => db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
    for (const file of files.filter((file) => file < mine)) await run(file)
    // One holding, and one already closed, from before the file is run.
    await db.exec(`insert into auth.users values ('${user}', 'a@example.com', '{"username":"usera"}'), ('${other}', 'b@example.com', '{"username":"userb"}');
      insert into investments (id, user_id, kind, name, invested, current_value, valued_on, enabled) values
        ('${id('a')}', '${user}', 'sip', 'Fund', 500, 600, '2026-10-10', true), ('${id('b')}', '${user}', 'fd', 'Old', 100, null, '2026-10-01', false);`)
    // Running it twice, and the earlier files after it, must be harmless.
    await run(mine)
    await run(mine)
    await run('20261227090000_investments.sql')
    await db.exec(`grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated; set role authenticated;`)
    await actAs(user)
  }, 60000)

  it('starts with the figures there are, and adds a row only when they change', async () => {
    expect(await values()).toEqual([['2026-10-10', '600.00']])
    expect(await one(`select closed_on is not null as value from investments where id = '${id('b')}'`)).toBe(true)
    await db.exec(`update investments set notes = 'x' where id = '${id('a')}'; update investments set current_value = 700, valued_on = '2026-11-10' where id = '${id('a')}'; update investments set current_value = 900, valued_on = '2026-12-10' where id = '${id('a')}'`)
    expect(await values()).toEqual([['2026-10-10', '600.00'], ['2026-11-10', '700.00'], ['2026-12-10', '900.00']])
    // Figures given for an earlier day are now what the holding follows, so the later ones go.
    await db.exec(`update investments set current_value = 800, valued_on = '2026-11-20' where id = '${id('a')}'`)
    expect(await values()).toEqual([['2026-10-10', '600.00'], ['2026-11-10', '700.00'], ['2026-11-20', '800.00']])
  })

  it('remembers the day a holding was closed until it is held again', async () => {
    const closed = () => one(`select closed_on is not null as value from investments where id = '${id('a')}'`)
    await db.exec(`update investments set enabled = false where id = '${id('a')}'`)
    expect(await closed()).toBe(true)
    await db.exec(`update investments set enabled = true where id = '${id('a')}'`)
    expect(await closed()).toBe(false)
  })

  it('works out what accounts held and what was owed at each month end', async () => {
    await db.exec(`
      insert into financial_accounts (id, name, kind, opening_balance, opening_on) values ('${id('c')}', 'Bank', 'bank', 10000, '2026-10-05');
      insert into credit_cards (id, name, bank, credit_limit, billing_day, due_day) values ('${id('d')}', 'Card', 'Card', 100000, 20, 8);
      insert into income_entries (source, expected_amount, actual_amount, expected_date, actual_date, status, account_id) values ('Salary', 5000, 5000, '2026-11-01', '2026-11-01', 'received', '${id('c')}');
      insert into expenses (name, amount, payment_method, card_id, purchase_date, billing_date, due_date) values
        ('Phone', 2000, 'credit_card', '${id('d')}', '2026-10-25', '2026-11-20', '2026-12-08'), ('Shoes', 700, 'credit_card', '${id('d')}', '2026-12-22', '2027-01-20', '2027-02-08');
      insert into card_statements (id, card_id, statement_date, due_date, total_due, minimum_due) values ('${id('e')}', '${id('d')}', '2026-11-20', '2026-12-08', 2000, 0);
      insert into card_statement_payments (statement_id, account_id, amount, payment_date) values ('${id('e')}', '${id('c')}', 1500, '2026-12-05');
      select create_loan('Car', 'Bank', '', 'car', 3000, 0, '2026-11-10', 3, 1000, '2026-12-10');
      select record_installment_payment((select id from loan_installments where installment_number = 1), 1000, '2026-12-10', 'partial', '${id('c')}');
      select create_loan('Phone EMI', 'Shop', '', 'consumer', null, null, '2026-12-01', 4, 250, '2026-12-15');`)
    expect(await balances('0001-01-01', '2026-12-26')).toEqual([
      { day: '2026-10-31', cash: '10000.00', cards: '2000.00', loans: '0.00' },
      { day: '2026-11-30', cash: '15000.00', cards: '2000.00', loans: '3000.00' },
      { day: '2026-12-26', cash: '12500.00', cards: '1200.00', loans: '3000.00' },
    ])
  })

  it('gives each day once, and today alone when nothing earlier is known', async () => {
    const days = async (from: string, today: string) => (await balances(from, today)).map((row) => row.day)
    expect(await days('2026-11-15', '2026-12-31')).toEqual(['2026-11-30', '2026-12-31'])
    expect(await days('2026-12-26', '2026-12-26')).toEqual(['2026-12-26'])
    await actAs(other)
    expect(await balances('0001-01-01', '2026-12-26')).toEqual([{ day: '2026-12-26', cash: '0.00', cards: '0.00', loans: '0.00' }])
    expect(await one('select count(*)::int as value from investment_values')).toBe(0)
    await actAs(user)
  })

  it('forgets the past figures of a deleted holding', async () => {
    await db.exec(`delete from investments where id = '${id('a')}'`)
    expect(await values()).toEqual([])
  })
})
