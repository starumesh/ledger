import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cardHealth } from '../src/domain/cardHealth'
import { cardPurchaseBalances } from '../src/domain/cardPurchase'
import { splitInvested } from '../src/domain/investments'
import { accountFigures, cardFigures, itemsOf, loanFigures, personFigures } from '../src/domain/itemInsights'
import { formatPaise } from '../src/domain/money'
import { waitingEntries } from '../src/domain/recurring'
import { accountTotals, billedInMonth, withCardStatements } from '../src/domain/statements'
import { todayIso } from '../src/lib/format'
import { loadPotData } from '../src/services/potData'
import { loadInsights, loadInvestmentActivity, loadItemInsights, loadLedger } from '../src/services/screens'
import { buildDeck } from '../src/views/ledger/deck'
import { buildLines } from '../src/views/ledger/lines'
import { loadReminders } from '../src/views/reminders'

/** Every screen is loaded twice from the same random entries: in one request, and by reading everything. Both must show the same. */

const db = new PGlite()
const [asha, ravi] = ['1', '2'].map((digit) => `${digit.repeat(8)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(12)}`)
const SCREENS = ['ledger_screen', 'reminder_activity', 'balance_activity', 'investment_activity', 'insights_activity', 'item_insights']
/** While true, the database acts as it does before the file for this has been run. */
let older = false
let requests: string[] = []

const literal = (value: unknown) => value === null ? 'null' : `'${String(value).replaceAll("'", "''")}'`

/** Answers the app's requests from the database in this process, as the hosted one does. */
async function answer(sql: string) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${asha}', false); set role authenticated;`)
  try {
    return { data: (await db.query<{ v: any }>(sql)).rows[0].v, error: null }
  } catch (error) {
    return { data: null, error: { message: (error as Error).message, code: (error as { code?: string }).code } }
  } finally {
    await db.exec('reset role')
  }
}

function from(table: string) {
  let columns = '*'
  const where: string[] = []
  const order: string[] = []
  let page = ''
  let one = false
  const run = async () => {
    requests.push(table)
    const { data, error } = await answer(`select coalesce(jsonb_agg(to_jsonb(q)), '[]') as v from (select ${columns} from ${table} ${where.length ? `where ${where.join(' and ')}` : ''} ${order.length ? `order by ${order.join(', ')}` : ''} ${page}) q`)
    return { data: one && data ? data[0] ?? null : data, error }
  }
  const query = {
    select: (list: string) => { columns = list; return query },
    eq: (column: string, value: unknown) => { where.push(`${column} = ${literal(value)}`); return query },
    gt: (column: string, value: unknown) => { where.push(`${column} > ${literal(value)}`); return query },
    gte: (column: string, value: unknown) => { where.push(`${column} >= ${literal(value)}`); return query },
    in: (column: string, values: unknown[]) => { where.push(`${column} in (${values.map(literal).join(',')})`); return query },
    lte: (column: string, value: unknown) => { where.push(`${column} <= ${literal(value)}`); return query },
    not: (column: string, operator: string, value: string | null) => { where.push(operator === 'is' ? `${column} is not null` : `${column} not in (${value!.slice(1, -1).split(',').map(literal).join(',')})`); return query },
    order: (column: string, options?: { ascending: boolean }) => { order.push(`${column}${options?.ascending === false ? ' desc' : ''}`); return query },
    limit: (count: number) => { page = `limit ${count}`; return query },
    range: (first: number, last: number) => { page = `limit ${last - first + 1} offset ${first}`; return query },
    single: () => { one = true; return query },
    maybeSingle: () => { one = true; return query },
    then: (done: (value: unknown) => unknown, failed: (error: unknown) => unknown) => run().then(done, failed),
  }
  return query
}

const client = {
  from,
  rpc: async (name: string, args: Record<string, unknown> = {}) => {
    if (older && SCREENS.includes(name)) return { data: null, error: { message: 'missing', code: 'PGRST202' } }
    requests.push(name)
    const value = (item: unknown) => Array.isArray(item) ? `array[${item.map(literal).join(',')}]` : literal(item)
    return answer(`select ${name}(${Object.entries(args).map(([key, item]) => `${key} => ${value(item)}`).join(', ')}) as v`)
  },
}
vi.mock('../src/services/supabaseClient', () => ({ getSupabase: () => client, isSupabaseConfigured: () => true, supabaseSignedOut: () => client, supabaseWithToken: () => client }))

/** Set SEED to try other entries. */
const SEED = Number(process.env.SEED ?? 7)
const today = todayIso()
/** A day so many months and days from the first of this month. */
const day = (months: number, date: number) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + months, date)).toISOString().slice(0, 10)
const monthStart = (months: number) => day(months, 1)

/** The same numbers in every run. */
function numbers(seed: number) {
  let state = seed
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
  const whole = (low: number, high: number) => low + Math.floor(next() * (high - low + 1))
  return { chance: (share: number) => next() < share, whole, pick: <T>(items: T[]) => items[whole(0, items.length - 1)] }
}

/** Two years of entries, with bills part paid, paid late, moved to other days, and explained by statements. */
async function fill(user: string, seed: number) {
  const random = numbers(seed)
  const sql: string[] = [`select set_config('request.jwt.claim.sub', '${user}', false);`]
let made = 0
  // In no order, so that nothing relies on entries being added oldest first.
  const id = () => `${random.whole(0, 0xffffff).toString(16).padStart(8, '0')}-0000-4000-8000-${(made += 1).toString(16).padStart(12, '0')}`
  const add = (table: string, row: Record<string, unknown>) => {
    const full = { id: id(), user_id: user, ...row }
    sql.push(`insert into ${table} (${Object.keys(full).join(', ')}) values (${Object.values(full).map(literal).join(', ')});`)
    return full.id as string
  }
  const accounts = ['HDFC', 'Cash', 'Old'].map((name, i) => add('financial_accounts', { name, kind: 'bank', opening_balance: 5000 * (i + 1), opening_on: day(-20 + i * 9, 1 + i * 6), enabled: i < 2, last_four: i ? null : '0042' }))
  const cards = [[8, 28], [20, 5]].map(([billing, due], i) => add('credit_cards', { name: 'Card', last_four: `432${i}`, bank: 'Bank', credit_limit: 60000, billing_day: billing, due_day: due }))
  const holdings = ['sip', 'other'].map((kind, i) => add('investments', { kind, name: `Holding ${i}`, section: i ? 'Gold' : null, invested: 1000, current_value: i ? null : 1500, valued_on: day(-15, 1) }))
  const category = add('categories', { name: 'My SIPs', kind: 'expense' })
  add('categories', { name: 'Mutual funds', kind: 'expense' })
  const rules = ['Rent', 'Netflix', 'Salary'].map((name, i) => add('recurring_rules', { kind: i === 2 ? 'income' : 'expense', cadence: 'monthly', start_date: day(-20, 3), day_of_month: 3, name, amount: 700, account_id: i === 1 ? null : accounts[0], card_id: i === 1 ? cards[0] : null, enabled: false }))
  const statements = cards.map((card) => Array.from({ length: 5 }, (_, i) => add('card_statements', { card_id: card, statement_date: day(-20 + i * 5, 8), due_date: day(-20 + i * 5, 28), total_due: 0, minimum_due: 0 })))
  const date = (months: number) => day(months, random.whole(1, 30))
  for (let months = -20; months <= 2; months += 1) {
    for (let i = random.whole(3, 8); i > 0; i -= 1) {
      const ruled = random.chance(0.15)
      const invested = !ruled && random.chance(0.2)
      const billed = date(months)
      const amount = random.pick([250, 700, 1200.5])
      const entry = add('expenses', {
        name: ruled ? 'Rent' : invested ? random.pick(['Mutual fund / SIP', 'stocks', 'Payment']) : random.pick(['Rent', 'Food', 'rent ']), amount, payment_method: 'bank', account_id: random.pick(accounts), billing_date: billed,
        due_date: random.chance(0.5) ? date(months + random.whole(0, 1)) : null, notes: random.pick([null, 'Flat', 'Rent']), person_name: random.pick([null, 'Meera', ' Kiran ']),
        category_id: invested ? category : null, investment_id: invested && random.chance(0.7) ? random.pick(holdings) : null, investment_included: random.chance(0.1),
        recurring_rule_id: ruled ? rules[0] : null, recurring_on: ruled ? day(months, i) : null, to_confirm: ruled,
      })
      if (random.chance(ruled ? 0.4 : 0.8)) add('expense_payments', { expense_id: entry, account_id: random.pick(accounts), amount: random.chance(0.8) ? amount : 100, payment_date: date(months) })
    }
    for (let i = random.whole(2, 7); i > 0; i -= 1) {
      const ruled = random.chance(0.15)
      const bought = date(months)
      const next = months + random.whole(0, 1)
      add('expenses', { name: ruled ? 'Netflix' : 'Shopping', amount: random.pick([700, 2500, 99.99]), payment_method: 'credit_card', card_id: ruled ? cards[0] : random.pick(cards), purchase_date: random.chance(0.9) ? bought : null, billing_date: random.pick([bought, day(next, 8), day(next, 20)]), due_date: random.chance(0.95) ? random.pick([day(next, 28), day(next + 1, 5), day(next, 26)]) : null, person_name: random.pick([null, 'Meera']), recurring_rule_id: ruled ? rules[1] : null, recurring_on: ruled ? day(months, 10 + i) : null, to_confirm: ruled })
    }
    cards.forEach((card, i) => {
      if (months <= 0 && random.chance(0.75)) add('card_statement_payments', { statement_id: random.pick(statements[i]), account_id: random.pick(accounts), amount: random.pick([1500, 4000, 6000]), payment_date: date(months) })
      if (random.chance(0.25)) add('statement_uploads', { card_id: card, month: monthStart(months), statement_date: day(months - random.whole(0, 2), 9), due_date: day(months, 27), amount_due: random.pick([1000, 9000]), outstanding: random.pick([null, 9500]) })
    })
    accounts.slice(0, 2).forEach((account) => { if (random.chance(0.3)) add('statement_uploads', { account_id: account, month: monthStart(months), spent: random.pick([500, 20000]), received: random.pick([0, 70000]) }) })
    for (let i = random.whole(1, 3); i > 0; i -= 1) {
      const ruled = random.chance(0.3)
      const received = random.chance(0.7)
      add('income_entries', { source: ruled ? 'Salary' : random.pick(['Salary', 'Dividend', 'Investment withdrawal']), expected_amount: 900, expected_date: date(months), account_id: random.pick(accounts), status: received ? 'received' : 'expected', actual_amount: received ? 950 : null, actual_date: received ? date(months) : null, investment_id: !ruled && random.chance(0.4) ? random.pick(holdings) : null, recurring_rule_id: ruled ? rules[2] : null, recurring_on: ruled ? day(months, i) : null, to_confirm: ruled })
    }
    if (months <= 0) add('account_transfers', { from_account_id: accounts[months % 2 ? 1 : 0], to_account_id: accounts[2], amount: 750.5, moved_on: day(months, 12), notes: months % 3 ? null : 'Top-up' })
    if (random.chance(0.4)) {
      const lent = add('receivables', { person_name: random.pick(['Meera', 'Dev']), account_id: accounts[0], amount_lent: 500, date_lent: date(months), expected_repayment_date: random.chance(0.6) ? date(months + 1) : null })
      if (random.chance(0.6)) add('receivable_repayments', { receivable_id: lent, account_id: accounts[1], amount: random.pick([200, 500]), payment_date: date(months + 1) })
    }
  }
  sql.push(`select create_loan('Car loan', 'HDFC', '', 'car', 100000, 9, '${day(-8, 1)}', 24, 4568, '${day(-7, 5)}'); update loans set last_four = '7788' where user_id = '${user}';`)
  await db.exec(sql.join('\n'))
  const emis = (await db.query<{ id: string; due: string }>(`select id, due_date::text as due from loan_installments where user_id = '${user}' order by due_date limit 5`)).rows
  for (const emi of emis) await db.query(`select record_installment_payment($1, 4568, $2, 'partial', $3)`, [emi.id, emi.due, accounts[0]])
  const loan = (await db.query<{ id: string }>(`select id from loans where user_id = '${user}'`)).rows[0].id
  await db.query(`select pay_loan_extra($1, $2, 9000, $3, $4, 4568, null, $5)`, [id(), loan, day(-1, 3), accounts[0], today])
}

/** Runs the same work against both, and gives back what each came to. */
async function bothWays<T>(work: () => Promise<T>): Promise<[T, T]> {
  older = false
  const next = await work()
  older = true
  const before = await work()
  older = false
  return [next, before]
}

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema if not exists auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
  `)
  for (const name of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${name}`, 'utf8'))
  // A file that runs again puts back older functions, so the later ones that change them run again too.
  for (const name of ['20261231180000_lighter_loading.sql', '20270103090000_last_four_digits.sql', '20270106090000_loan_account.sql', '20270107090000_entered_card_bills.sql', '20270108090000_account_types_and_transfers.sql', '20270109090000_family_ledger.sql', '20270110090000_family_everything.sql', '20270111090000_family_pots.sql', '20270112090000_private_one_entry.sql', '20270113090000_confirmed_card_bills.sql', '20270114090000_item_insights.sql', '20270116090000_extra_loan_payments.sql', '20270120090000_category_spending.sql', '20270121090000_expense_tags.sql', '20270122090000_joint_accounts.sql']) await db.exec(readFileSync(`supabase/migrations/${name}`, 'utf8'))
  await db.exec(`insert into auth.users values ('${asha}', 'a@x.y', '{"username":"asha"}'), ('${ravi}', 'r@x.y', '{"username":"ravi"}'); update account_approvals set approved = true;`)
  await fill(asha, SEED)
  await fill(ravi, SEED + 1)
}, 60000)
afterAll(() => db.close())

/** Everything the Ledger works out for a month from what was loaded. */
async function ledger(month: string) {
  const data = await loadLedger(month)
  const billed = withCardStatements(data.purchases, data.uploads ?? [])
  const months = Array.from({ length: 26 }, (_, i) => monthStart(i - 21).slice(0, 7))
  const owed = cardPurchaseBalances(data.purchases, data.cardPayments)
  return {
    report: data.report,
    lines: buildLines(month, data, billed),
    deck: buildDeck(month, data, billed),
    waiting: waitingEntries(data.expenses, data.income, data.marks!, data.links, month),
    health: data.cards.map((card) => cardHealth({ card, purchases: billed, payments: data.cardPayments, uploads: data.uploads ?? [], monthKey: month.slice(0, 7), today })),
    // What the sheet for uploading a statement compares it with, for any month.
    sheet: months.map((key) => [
      ...data.cards.map((card) => [billedInMonth(data.purchases, card.id, key), data.purchases.reduce((sum, item) => item.cardId === card.id && (item.dueDate ?? item.billingDate) < `${key}-01` ? sum + owed.get(item.id)! : sum, 0n)]),
      ...data.accounts.map((account) => accountTotals(data.movements, account, key)),
    ]),
    names: [...new Set(data.receivableNames)].sort(),
    owing: data.receivables.filter((item) => Number(item.outstanding) > 0),
    rest: [data.opening, data.widgets, data.accounts, data.cards, data.loans, data.categories, data.people, data.uploads, data.investments, data.unpaidEmis],
  }
}

describe('one request for each screen', () => {
  it('shows the same Ledger as reading every entry, in every month', async () => {
    for (let months = -21; months <= 4; months += 1) {
      const [next, before] = await bothWays(() => ledger(monthStart(months)))
      for (const part of Object.keys(before) as (keyof typeof before)[]) expect(next[part], `${part}, ${monthStart(months)}`).toEqual(before[part])
      // What is not confirmed stays in its own month.
      expect(before.waiting.filter((entry) => entry.date.slice(0, 7) !== monthStart(months).slice(0, 7))).toEqual([])
    }
    const last = (await ledger(monthStart(-1))).waiting
    expect(last.some((entry) => entry.twin)).toBe(true)
    const { lines, deck } = await ledger(monthStart(0))
    expect(lines.length).toBeGreaterThan(8)
    expect(deck).toHaveLength(5)
    expect(new Set(lines.map((line) => line.who))).toEqual(new Set(['Card ••4320', 'Card ••4321', 'HDFC ••0042', 'Cash', 'Old', 'Car loan ••7788', 'HDFC ••0042 to Old']))
  }, 60000)

  it('shows the same reminders and savings pot balances', async () => {
    const [reminders, remindersBefore] = await bothWays(loadReminders)
    expect(reminders).toEqual(remindersBefore)
    expect(reminders.length).toBeGreaterThan(1)
    for (const reminder of reminders) expect(reminder.name).toMatch(/^(Card ••432[01] bill|Car loan ••7788 EMI)$/)
    const [pots, potsBefore] = await bothWays(loadPotData)
    expect(pots).toEqual(potsBefore)
    expect([...pots!.balances.values()].every((balance) => balance !== null)).toBe(true)
  })

  it('shows the same investments', async () => {
    const [next, before] = await bothWays(loadInvestmentActivity)
    expect(next).toEqual(before)
    expect(next.entries.length).toBeGreaterThan(20)
    expect(next.movements.length).toBeGreaterThan(10)
  })

  it('shows the same Insights for any range', async () => {
    for (const [start, end] of [[monthStart(-11), day(1, 0)], [day(-6, 12), day(-2, 9)], [monthStart(0), day(1, 0)], [monthStart(-30), monthStart(-25)]]) {
      const [next, before] = await bothWays(async () => {
        const { invested, breakdown } = await loadInsights(start, end)
        const spans = [{ start, end }, ...Array.from({ length: 12 }, (_, i) => ({ start: monthStart(i - 11), end: day(i - 10, 0) })).filter((span) => span.end >= start && span.start <= end)]
        return { breakdown, split: spans.map((span) => splitInvested({ ...span, expensesPaid: '99999.00' }, invested)) }
      })
      expect(next).toEqual(before)
    }
  })

  it('adds up to the same as Overall for each account, card and person', async () => {
    // Overall counts what an account paid before it opened, and leaves out what only a statement shows.
    const opened = new Map((await loadLedger(monthStart(0))).accounts.map((account) => [account.name, account.openingOn]))
    for (const [start, end] of [[monthStart(1), day(3, 0)], [monthStart(-1), day(0, 0)], [day(-1, 12), day(1, 9)], [monthStart(-11), day(1, 0)]]) {
      const data = (await loadItemInsights(start, end))!
      const { breakdown } = await loadInsights(start, end)
      const rows = (items: { name: string; amount: bigint }[]) => items.filter((item) => item.amount > 0n).map((item) => `${item.name} ${formatPaise(item.amount)}`).sort()
      expect(rows(itemsOf('people', data, []))).toEqual(breakdown.people.map((item) => `${item.name} ${item.amount}`).sort())
      expect(rows(itemsOf('cards', data, [])).map((row) => row.replace(/ ••\d+/, '')).sort()).toEqual(breakdown.cards.map((item) => `${item.name} ${item.amount}`).sort())
      const entered = { ...data, entries: data.entries.filter((entry) => entry.kind !== 'statement-out') }
      const whole = data.accounts.filter((account) => opened.get(account.name)! <= start)
      const spent = whole.map((account) => `${account.name} ${formatPaise(accountFigures(entered, [account.id]).spent)}`)
      expect(spent).toEqual(whole.map((account) => `${account.name} ${breakdown.accounts.find((item) => item.name === account.name)?.amount ?? '0.00'}`))
    }
  })

  it('has the balances of the Ledger in Insights by item, and entries that explain them', async () => {
    for (let months = -19; months <= 0; months += 1) {
      const [start, end] = [monthStart(months), day(months + 1, 0)]
      const data = (await loadItemInsights(start, end))!
      const { deck } = await ledger(start)
      for (const item of deck) {
        if (item.kind === 'account') expect(accountFigures(data, [item.source.id]).balance, `${item.source.name}, ${start}`).toBe(item.month.balance)
        // The Ledger also counts what is dated later this month. This is what is owed today.
        if (item.kind === 'card' && months < 0) expect(cardFigures(data, [item.source.id]).owed, `card, ${start}`).toBe(item.month.outstanding)
      }
      const before = (await loadItemInsights(monthStart(months - 1), day(months, 0)))!
      for (const { id, balance } of before.accounts) {
        const now = accountFigures(data, [id])
        // Entries after today are in the period, but not yet in the balance.
        const later = accountFigures({ ...data, entries: data.entries.filter((entry) => entry.day > data.asOf) }, [id])
        const net = (figures: typeof now) => figures.received + figures.movedIn - figures.spent - figures.bills - figures.invested - figures.lent - figures.movedOut
        if (balance !== null) expect(now.balance, `${id}, ${start}`).toBe(balance + net(now) - net(later))
      }
    }
  }, 60000)

  it('has what is owed on loans and by people, and nothing of anyone else', async () => {
    const data = (await loadItemInsights(monthStart(-23), day(1, 0)))!
    const { loans, receivables } = await loadLedger(monthStart(0))
    expect(formatPaise(loanFigures(data, []).owed)).toBe(loans[0].outstandingPrincipal)
    expect(loanFigures(data, []).emisLeft).toBe(loans[0].emisRemaining)
    const { paid, principal, interest } = loanFigures(data, [])
    expect(paid).toBe(principal + interest)
    expect(paid).toBeGreaterThan(0n)
    const today = receivables.filter((item) => item.dateLent <= todayIso())
    expect(Number(formatPaise(personFigures(data, []).owed))).toBeGreaterThanOrEqual(today.reduce((sum, item) => sum + Number(item.outstanding), 0))
    const theirs = (await db.query<{ id: string }>(`select id from expenses where user_id = '${ravi}' union all select id from financial_accounts where user_id = '${ravi}'`)).rows.map((row) => row.id)
    const ids = new Set([...data.entries.map((entry) => entry.id), ...data.accounts.map((account) => account.id)])
    expect(theirs.filter((id) => ids.has(id))).toEqual([])
  })

  it('says so when the database has no Insights by item yet', async () => {
    older = true
    expect(await loadItemInsights(monthStart(0), day(1, 0))).toBeNull()
    older = false
  })

  it('asks once, and gets one month with the rest added up', async () => {
    requests = []
    const data = await loadLedger(monthStart(-3))
    expect(requests).toEqual(['ledger_screen', 'loan_installment_payments'])
    const total = Number((await answer(`select to_jsonb(count(*)) as v from expenses`)).data)
    expect(data.expenses.length).toBeLessThan(total / 8)
    expect(data.purchases.length).toBeLessThan(Number((await answer(`select to_jsonb(count(*)) as v from expenses where payment_method = 'credit_card'`)).data))
  })
})
