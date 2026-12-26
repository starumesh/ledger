import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Investment } from '../src/domain/investments'
import { accountBalances, accountUse, dueDays, monthsLeft, potFigures, potPace, shortAccounts, unlockWarning, waitingPotMonths, type Pot, type PotBook, type PotMove } from '../src/domain/pots'
import type { RecurringRule } from '../src/domain/recurring'

const today = '2026-12-26'
const pot = (extra: Partial<Pot> = {}): Pot => ({ id: 'trip', name: 'Trip', icon: 'plane', target: '1000.00', targetDate: '', monthlyAmount: '', monthlyDay: null, monthlyAccountId: null, monthlyFrom: '', status: 'saving', keepSaving: false, createdOn: today, endedOn: '', ...extra })
const move = (amount: string, extra: Partial<PotMove> = {}): PotMove => ({ id: 'm', potId: 'trip', kind: 'in', accountId: 'bank', amount, otherPotId: null, investmentName: '', month: '', on: today, ...extra })
const book = (pots: Pot[], moves: PotMove[] = [], links: [string, string][] = []): PotBook => ({ pots, moves, links: new Map(links) })
const holding = (id: string, value: bigint, extra: Partial<Investment> = {}) => ({ value, investment: { id, kind: 'sip', section: '', name: id, institution: '', invested: '0', currentValue: null, valuedOn: today, valuedAt: '', units: '', annualRate: '', monthlyAmount: '', startedOn: '', maturesOn: '', maturityAmount: '', notes: '', enabled: true, ...extra } as Investment })
const rule = (extra: Partial<RecurringRule>): RecurringRule => ({ id: 'r', kind: 'expense', cadence: 'monthly', startDate: '2026-12-05', endDate: null, dayOfMonth: 5, name: 'Mutual fund / SIP', amount: '100.00', notes: null, accountId: null, cardId: null, investmentId: 'fund', enabled: true, ...extra })

describe('what a pot holds', () => {
  it('adds money set aside and the value of its open investments', () => {
    const figures = potFigures(pot(), book([pot()], [move('300.00'), move('-100.00'), move('50.00', { accountId: 'cash' }), move('999.00', { potId: 'other' })], [['fund', 'trip'], ['old', 'trip'], ['gold', 'other']]), [holding('fund', 10000n), holding('old', 90000n, { enabled: false }), holding('gold', 5000n)])
    expect(figures.accounts).toEqual([{ accountId: 'bank', amount: 20000n }, { accountId: 'cash', amount: 5000n }])
    expect(figures.holdings).toHaveLength(2)
    expect([figures.saved, figures.left, figures.percent, figures.reached]).toEqual([35000n, 65000n, 35, false])
  })

  it('shows 100% only once the target is reached', () => {
    const at = (amount: string) => potFigures(pot(), book([pot()], [move(amount)]), [])
    expect([at('999.99').percent, at('1000.00').percent, at('1000.00').reached, at('1200.00').left]).toEqual([99, 100, true, 0n])
  })
})

describe('what an account has free', () => {
  it('takes off what is set aside, and says when the account falls short', () => {
    const opened = [{ id: 'bank', openingBalance: '500.00', openingOn: '2026-01-01' }, { id: 'later', openingBalance: '10.00', openingOn: '2027-06-01' }]
    const spend = (amount: string) => accountBalances(opened, [{ accountId: 'bank', kind: 'spent', amount, date: '2026-12-01' }], today)
    const kept = book([pot()], [move('300.00')])
    expect(accountUse('bank', spend('100.00'), kept)).toMatchObject({ balance: 40000n, setAside: 30000n, free: 10000n, short: 0n })
    expect(shortAccounts(spend('100.00'), kept)).toEqual([])
    expect(shortAccounts(spend('450.00'), kept)).toMatchObject([{ accountId: 'bank', free: 0n, short: 25000n }])
    // An overdrawn account can only be short by what was set aside from it.
    expect(shortAccounts(spend('900.00'), kept)[0].short).toBe(30000n)
    expect(accountUse('later', spend('0'), kept).free).toBe(0n)
  })
})

describe('staying on track', () => {
  const pace = (own: Partial<Pot>, moves: PotMove[] = [], links: [string, string][] = [], holdings: ReturnType<typeof holding>[] = [], rules: RecurringRule[] = []) => {
    const one = pot({ targetDate: '2027-03-31', ...own })
    const kept = book([one], moves, links)
    return potPace(one, potFigures(one, kept, holdings), kept, rules, today)
  }

  it('counts whole months, and at least one', () => {
    expect([monthsLeft(today, '2027-03-31'), monthsLeft(today, '2027-03-25'), monthsLeft(today, '2026-12-28')]).toEqual([3, 2, 1])
    expect(dueDays(31, '2027-01-31', '2027-04-30')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30'])
  })

  it('rounds the monthly figure up, so that it is enough', () => {
    expect(pace({})!.perMonth).toBe(33400n)
    expect(pace({ targetDate: '' })).toBe(null)
    expect(pace({}, [move('1000.00')])).toBe(null)
    expect(pace({ targetDate: '2026-12-25' })).toEqual({ perMonth: 100000n, state: 'late' })
  })

  it('compares the monthly amounts still to come with what is left', () => {
    const monthly = (amount: string) => ({ monthlyAmount: amount, monthlyDay: 5, monthlyFrom: '2027-01-05' })
    expect(pace(monthly('334.00'))!.state).toBe('on-track')
    expect(pace(monthly('300.00'))!.state).toBe('behind')
    // A skipped month no longer brings anything in.
    expect(pace(monthly('334.00'), [move('0', { kind: 'skipped', accountId: null, month: '2027-01-01' })])!.state).toBe('behind')
  })

  it('counts what a linked SIP brings in, until it ends', () => {
    const withSip = (extra: Partial<RecurringRule>) => pace({}, [move('700.00')], [['fund', 'trip']], [holding('fund', 0n)], [rule(extra)])!.state
    expect(withSip({})).toBe('on-track')
    expect(withSip({ endDate: '2027-02-10' })).toBe('behind')
  })

  it('compares with saving evenly when nothing is planned', () => {
    const since = { createdOn: '2026-10-01', targetDate: '2027-03-31' }
    expect(pace(since, [move('300.00')])!.state).toBe('behind')
    expect(pace(since, [move('600.00')])!.state).toBe('on-track')
  })
})

describe('monthly amounts under To confirm', () => {
  const monthly = pot({ monthlyAmount: '400.00', monthlyDay: 5, monthlyAccountId: 'bank', monthlyFrom: '2026-11-05' })
  const asked = (one: Pot, moves: PotMove[] = [], month = '2026-12-01') => waitingPotMonths(book([one], moves), [], month, today).map((item) => `${item.date} ${item.amount}`)

  it('asks for each month once, and lists earlier ones in the current month', () => {
    expect(asked(monthly)).toEqual(['2026-11-05 400.00', '2026-12-05 400.00'])
    expect(asked(monthly, [move('400.00', { month: '2026-11-01' })])).toEqual(['2026-12-05 400.00'])
    expect(asked(monthly, [], '2026-11-01')).toEqual(['2026-11-05 400.00'])
    expect(asked(monthly, [], '2026-10-01')).toEqual([])
  })

  it('asks only for what is missing, and stops at the target', () => {
    expect(asked(monthly, [move('900.00', { month: '2026-11-01' })])).toEqual(['2026-12-05 100.00'])
    expect(asked(monthly, [move('1000.00')])).toEqual([])
    expect(asked({ ...monthly, keepSaving: true }, [move('1000.00', { month: '2026-11-01' })])).toEqual(['2026-12-05 400.00'])
    expect(asked({ ...monthly, status: 'achieved' })).toEqual([])
  })
})

it('warns about an investment that unlocks after the target date', () => {
  const warn = (extra: Partial<Investment>, targetDate = '2027-03-31') => unlockWarning(holding('x', 0n, extra).investment, targetDate)
  expect([warn({ maturesOn: '2027-04-01' }), warn({ maturesOn: '2027-03-31' }), warn({ kind: 'ppf' }), warn({}), warn({ maturesOn: '2027-04-01' }, ''), warn({ maturesOn: '2027-04-01', enabled: false })]).toEqual(['too-late', null, 'unknown', null, null, null])
})

describe('pots in the database', () => {
  const user = '11111111-1111-1111-1111-111111111111'
  const other = '22222222-2222-2222-2222-222222222222'
  const bank = 'aaaaaaaa-0000-0000-0000-000000000000'
  const trip = 'bbbbbbbb-0000-0000-0000-000000000000'
  const car = 'cccccccc-0000-0000-0000-000000000000'
  const fund = 'dddddddd-0000-0000-0000-000000000000'
  let db: PGlite
  const actAs = (who: string) => db.exec(`select set_config('request.jwt.claim.sub', '${who}', false)`)
  const rows = async (sql: string) => (await db.query<{ value: string }>(sql)).rows.map((row) => row.value)
  const held = async (id: string) => (await rows(`select coalesce(sum(amount), 0)::text as value from pot_moves where pot_id = '${id}'`))[0]
  const kinds = (id: string) => rows(`select kind as value from pot_moves where pot_id = '${id}' order by created_at`)

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;`)
    const files = readdirSync('supabase/migrations').sort()
    for (const file of files) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
    // Pasted in by hand, so it can be run again.
    await db.exec(readFileSync('supabase/migrations/20261229090000_savings_pots.sql', 'utf8'))
    await db.exec(`insert into auth.users values ('${user}', 'a@example.com', '{"username":"usera"}'), ('${other}', 'b@example.com', '{"username":"userb"}');
      grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated; set role authenticated;`)
    await actAs(user)
    await db.exec(`insert into financial_accounts (id, name, kind, opening_balance, opening_on) values ('${bank}', 'Bank', 'bank', 1000, '2026-01-01')`)
  }, 60000)

  beforeEach(async () => {
    await actAs(user)
    await db.exec(`delete from investments; delete from savings_pots;
      insert into savings_pots (id, name, target) values ('${trip}', 'Trip', 1000), ('${car}', 'Car', 5000);
      insert into investments (id, kind, name, invested) values ('${fund}', 'sip', 'Fund', 500);`)
  })

  it('never takes out or moves more than a pot holds', async () => {
    await db.exec(`select set_aside('${trip}', '${bank}', 300)`)
    await expect(db.exec(`select take_from_pot('${trip}', '${bank}', 300.01)`)).rejects.toThrow('The pot does not hold that much')
    await db.exec(`select take_from_pot('${trip}', '${bank}', 100, '${car}'); select take_from_pot('${trip}', '${bank}', 50, null, true)`)
    expect([await held(trip), await held(car)]).toEqual(['150.00', '100.00'])
    expect(await kinds(trip)).toEqual(['in', 'moved', 'reduced'])
    await expect(db.exec(`select take_from_pot('${trip}', '${bank}', 1, '${trip}')`)).rejects.toThrow('Choose a different pot')
    await expect(db.exec(`select set_aside('${trip}', '${bank}', -5)`)).rejects.toThrow('Payment must be positive')
  })

  it('takes one answer for each month, which can be undone', async () => {
    await db.exec(`select set_aside('${trip}', '${bank}', 100, '2026-12-01')`)
    await expect(db.exec(`select set_aside('${trip}', '${bank}', 100, '2026-12-01')`)).rejects.toThrow('already answered')
    await expect(db.exec(`select skip_pot_month('${trip}', '2026-12-01')`)).rejects.toThrow('already answered')
    await db.exec(`select undo_pot_month('${trip}', '2026-12-01'); select skip_pot_month('${trip}', '2026-12-01')`)
    expect([await held(trip), await kinds(trip)]).toEqual(['0.00', ['skipped']])
    await db.exec(`select set_aside('${trip}', '${bank}', 100, '2027-01-01'); select take_from_pot('${trip}', '${bank}', 60)`)
    await expect(db.exec(`select undo_pot_month('${trip}', '2027-01-01')`)).rejects.toThrow('The pot does not hold that much')
  })

  it('keeps an investment in one pot, and notes when it comes and goes', async () => {
    const valued = await rows(`select valued_at::text as value from investments`)
    await db.exec(`update investments set pot_id = '${trip}'; update investments set pot_id = '${car}'`)
    expect(await rows(`select valued_at::text as value from investments`)).toEqual(valued)
    await db.exec('delete from investments')
    expect([await kinds(trip), await kinds(car)]).toEqual([['linked', 'unlinked'], ['linked', 'unlinked']])
  })

  it('frees everything when a pot is closed or deleted, and keeps accounts, entries and investments', async () => {
    const report = () => rows(`select month_report('2026-12-01')::text as value`)
    const before = await report()
    await db.exec(`select set_aside('${trip}', '${bank}', 300); select set_aside('${car}', '${bank}', 200); update investments set pot_id = '${trip}'`)
    expect(await report()).toEqual(before)
    await db.exec(`select close_pot('${trip}')`)
    expect([await held(trip), await kinds(trip)]).toEqual(['0.00', ['in', 'linked', 'out', 'unlinked']])
    await expect(db.exec(`select set_aside('${trip}', '${bank}', 1)`)).rejects.toThrow('This pot is closed')
    await db.exec(`update investments set pot_id = '${car}'; delete from savings_pots`)
    expect(await rows(`select count(*)::text as value from investments where pot_id is null`)).toEqual(['1'])
    expect(await rows(`select count(*)::text as value from pot_moves`)).toEqual(['0'])
  })

  it('keeps an account that a pot still uses', async () => {
    await db.exec(`select set_aside('${trip}', '${bank}', 300)`)
    await expect(db.exec(`delete from financial_accounts`)).rejects.toThrow('foreign key')
  })

  it('shows each person only their own pots', async () => {
    await db.exec(`select set_aside('${trip}', '${bank}', 300)`)
    await actAs(other)
    expect(await rows(`select id::text as value from savings_pots`)).toEqual([])
    expect(await rows(`select id::text as value from pot_moves`)).toEqual([])
    await expect(db.exec(`select set_aside('${trip}', '${bank}', 1)`)).rejects.toThrow('Savings pot not found')
    await expect(db.exec(`insert into investments (kind, name, pot_id) values ('sip', 'Mine', '${trip}')`)).rejects.toThrow('foreign key')
  })

  it('can delete a person who has pots and linked investments', async () => {
    await db.exec(`select set_aside('${trip}', '${bank}', 300); update investments set pot_id = '${trip}'; reset role;`)
    await db.exec(`begin; delete from auth.users where id = '${user}'`)
    expect(await rows(`select count(*)::text as value from pot_moves`)).toEqual(['0'])
    await db.exec(`rollback; set role authenticated`)
  })
})
