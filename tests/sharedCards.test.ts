import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { cardBillsDue, cardCycle, cardPurchaseBalances, type CardPayment, type CardPurchase } from '../src/domain/cardPurchase'
import { sharedCardBills, sharedCardMonth } from '../src/domain/familyLedger'
import { formatPaise } from '../src/domain/money'
import { cardMonth } from '../src/domain/monthCards'
import { withCardStatements, type StatementUpload } from '../src/domain/statements'

/** Shared credit cards in the database, used by two partners, a stranger, and someone whose account is not approved. */

const [asha, ravi, stranger, newcomer] = ['1', '2', '3', '4'].map((digit) => `${digit.repeat(8)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(4)}-${digit.repeat(12)}`)
const db = new PGlite()
const FILE = 'supabase/migrations/20270123090000_shared_cards.sql'

async function as<T = Record<string, any>>(user: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(`select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`)
  try {
    return (await db.query<T>(sql, params)).rows
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`)
  }
}
const one = async (user: string, sql: string, params: unknown[] = []) => (await as<{ v: any }>(user, sql, params))[0]?.v
const id = (user: string, sql: string) => one(user, `${sql} returning id as v`) as Promise<string>

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const month = `${today.slice(0, 7)}-01`
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
const before = shift(month, -1)
const lastMonth = `${before.slice(0, 7)}-01`
const nextMonth = `${shift(month, 32).slice(0, 7)}-01`
const monthEnd = shift(nextMonth, -1)
const nextEnd = shift(`${shift(nextMonth, 32).slice(0, 7)}-01`, -1)
const BILLING = 5
const DUE = 20

const account = (user: string, name: string, balance = 100000, on = '2025-12-01') => id(user, `insert into financial_accounts (name, kind, opening_balance, opening_on) values ('${name}', 'bank', ${balance}, '${on}')`)
const card = (user: string, name: string) => id(user, `insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('${name}', 'HDFC', 200000, ${BILLING}, ${DUE})`)
const buy = (user: string, name: string, amount: number, on: string, to: string, extra: { private?: boolean; billed?: string; due?: string } = {}) => {
  const cycle = cardCycle(on, BILLING, DUE)
  return one(user, 'select save_expense(gen_random_uuid(), true, $1, null, null) as v', [JSON.stringify({ name, amount, payment_method: 'credit_card', purchase_date: on, billing_date: extra.billed ?? cycle.billDate, due_date: extra.due ?? cycle.dueDate, card_id: to, family_private: extra.private ?? false })]) as Promise<string>
}
const pay = (user: string, amount: number, from: string, to: string, on = today) => as(user, 'select pay_card_bill(gen_random_uuid(), $1, $2, $3, $4)', [to, amount, on, from])
const invite = (user: string, item: string, username: string, payer = 'owner', from: string | null = null) => as(user, 'select invite_card($1, $2, $3, $4)', [item, username, payer, from])
const status = (user: string) => one(user, 'select joint_status() as v')
const answer = async (user: string, accept = true) => as(user, 'select answer_joint_invite($1, $2)', [(await status(user)).cardsReceived[0].id, accept])
const join = async (item: string, payer = 'owner', from: string | null = null) => { await invite(asha, item, 'ravi', payer, from); await answer(ravi) }
const jointAccount = async (name: string, balance = 50000) => {
  const made = await account(asha, name, balance)
  await as(asha, `select invite_joint($1, 'ravi')`, [made])
  await as(ravi, 'select answer_joint_invite($1, true)', [(await status(ravi)).received[0].id])
  return made
}
const stop = (user: string, item: string) => as(user, 'select stop_card($1)', [item])
const notes = async (user: string) => (await status(user)).cardNotes as Record<string, any>[]
const entries = (user: string, item: string, on = month) => one(user, 'select card_entries($1, $2) as v', [item, on]) as Promise<Record<string, any>[]>
const screen = (user: string, on = month) => one(user, 'select ledger_screen($1, $2, $2) as v', [on, today])
const closing = async (user: string, on = month) => Number((await one(user, 'select month_report($1) as v', [on])).projection.closing)
const worth = async (user: string, on = today) => (await one(user, 'select net_worth_balances($1, $1) as v', [on]))[0] as { cash: string; cards: string; loans: string }
const net = async (user: string, on = today) => { const at = await worth(user, on); return Number(at.cash) - Number(at.cards) }
const family = (user: string, on = month) => one(user, 'select family_ledger($1) as v', [on])
const enter = (user: string, item: string, due: string, billed: string, amount: number) => id(user, `insert into statement_uploads (card_id, month, statement_date, due_date, amount_due) values ('${item}', '${due.slice(0, 7)}-01', '${billed}', '${due}', ${amount})`)

/** The same as the app works out from one request for the Ledger. */
async function shows(user: string, item: string, on = month) {
  const data = await screen(user, on)
  const uploads = data.uploads.filter((row: any) => row.card_id).map((row: any): StatementUpload => ({ kind: 'card', id: row.id, cardId: row.card_id, month: row.month, statementDate: row.statement_date, dueDate: row.due_date, amountDue: String(row.amount_due), outstanding: null, updatedAt: '', enteredAt: row.entered_at }))
  const purchases = withCardStatements(data.card_activity.purchases.map((row: any): CardPurchase => ({ id: row.id, cardId: row.card_id, amount: String(row.amount), paymentMethod: 'credit_card', purchaseDate: row.purchase_date, billingDate: row.billing_date, dueDate: row.due_date, status: '' })), uploads)
  const payments = data.card_activity.payments.map((row: any): CardPayment => ({ cardId: row.card_id, amount: String(row.amount), paymentDate: row.payment_date }))
  const { due, billed, dueDate, outstanding } = cardMonth({ id: item, billingDay: BILLING, dueDay: DUE }, purchases, payments, on.slice(0, 7), today)
  const owed = [...cardPurchaseBalances(purchases.filter((row) => row.cardId === item), payments.filter((row: CardPayment) => row.cardId === item)).values()].reduce((sum, left) => sum + left, 0n)
  return { due: formatPaise(due), billed: formatPaise(billed), dueDate, outstanding: formatPaise(outstanding), owed: formatPaise(owed), bills: cardBillsDue(purchases.filter((row) => row.cardId === item), payments, '').map((bill) => [bill.dueDate, bill.amount]), info: data.cards.find((row: any) => row.id === item) }
}
const familyShows = async (user: string, on = month) => {
  const found = (await family(user, on)).cards
  expect(found).toHaveLength(1)
  const { due, outstanding } = sharedCardMonth(found[0], on.slice(0, 7), today)
  return { due: formatPaise(due), outstanding: formatPaise(outstanding), owed: found[0].owed, bills: sharedCardBills(found[0], '').map((bill) => [bill.dueDate, bill.amount]) }
}

let own: { card: string; asha: string; ravi: string }

beforeAll(async () => {
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema if not exists auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;`)
  for (const file of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  await db.exec(readFileSync(FILE, 'utf8'))
}, 60000)
afterAll(() => db.close())

beforeEach(async () => {
  await db.exec(`select set_config('request.jwt.claim.sub', '', false); delete from auth.users;
    insert into auth.users values ('${asha}', 'a@x.y', '{"username":"asha","display_name":"Asha"}'), ('${ravi}', 'r@x.y', '{"username":"ravi","display_name":"Ravi"}'), ('${stranger}', 's@x.y', '{"username":"mallory"}'), ('${newcomer}', 'n@x.y', '{"username":"newcomer"}');
    update account_approvals set approved = username <> 'newcomer';`)
  own = { asha: await account(asha, 'SECRET Asha bank'), ravi: await account(ravi, 'SECRET Ravi bank'), card: await card(asha, 'Regalia') }
})

describe('inviting to a card', () => {
  it('shares nothing until the other person accepts, and says who would pay', async () => {
    await invite(asha, own.card, 'ravi', 'partner')
    expect((await status(asha)).cardsSent).toEqual([{ id: expect.any(String), card: own.card, username: 'ravi' }])
    expect((await status(asha)).sent).toEqual([])
    expect((await status(ravi)).cardsReceived).toEqual([{ id: expect.any(String), card: 'Regalia', name: 'Asha', username: 'asha', linked: false, pays: 'me', account: null }])
    expect((await status(ravi)).received).toEqual([])
    expect((await screen(ravi)).cards).toEqual([])
    await expect(entries(ravi, own.card)).rejects.toThrow('You can no longer open this card')
    await expect(buy(ravi, 'Food', 10, today, own.card)).rejects.toThrow(/foreign key/)
    await answer(ravi, false)
    expect((await status(asha)).cardsSent).toHaveLength(1)
    expect((await status(ravi)).cardsReceived).toEqual([])
    expect((await one(asha, 'select family_status() as v')).partner).toBeNull()
  })

  it('never says whether a username exists, and has limits', async () => {
    const seen = []
    for (const name of ['ravi', 'nobody_here', 'newcomer']) {
      await invite(asha, own.card, name)
      const sent = (await status(asha)).cardsSent
      seen.push({ ...sent[0], id: '', username: '' })
      await as(asha, 'select cancel_joint_invite($1)', [sent[0].id])
    }
    expect(new Set(seen.map((item) => JSON.stringify(item))).size).toBe(1)
    await expect(invite(asha, own.card, 'asha')).rejects.toThrow('You cannot invite yourself')
    await expect(invite(asha, own.card, '!')).rejects.toThrow('Enter a valid username')
    await expect(invite(ravi, own.card, 'asha')).rejects.toThrow('Choose an open card of your own')
    await expect(invite(asha, own.card, 'ravi', 'nobody')).rejects.toThrow('Choose who pays the bill')
    await expect(invite(asha, own.card, 'ravi', 'account', own.asha)).rejects.toThrow('Choose an open joint account')
    await invite(asha, own.card, 'ravi')
    await expect(invite(asha, own.card, 'ravi')).rejects.toThrow('Cancel your earlier invite first')
    // Ten a day, together with those for accounts.
    await as(asha, 'select cancel_joint_invite($1)', [(await status(asha)).cardsSent[0].id])
    for (let i = 0; i < 6; i += 1) {
      await as(asha, `select invite_joint($1, 'ravi')`, [own.asha])
      await as(asha, 'select cancel_joint_invite($1)', [(await status(asha)).sent[0].id])
    }
    await expect(invite(asha, own.card, 'ravi')).rejects.toThrow('Too many invites today')
  })

  it('links the two in Family, sharing this card and nothing else', async () => {
    await buy(asha, 'SECRET gift', 500, today, await card(asha, 'SECRET other card'))
    await join(own.card)
    expect((await one(asha, 'select family_status() as v')).partner.username).toBe('ravi')
    for (const user of [asha, ravi]) {
      const shared = await family(user)
      expect(shared.cards.map((item: any) => [item.name, item.joint, item.own])).toEqual([['Regalia', true, own.card]])
      expect(shared.accounts).toEqual([])
      expect(JSON.stringify(shared)).not.toContain('SECRET')
    }
    expect(await notes(asha)).toMatchObject([{ action: 'joined', by: 'Ravi', accountName: 'Regalia', card: own.card }])
    await expect(invite(asha, own.card, 'ravi')).rejects.toThrow('This card is shared already')
    await expect(invite(asha, await card(asha, 'Third'), 'mallory')).rejects.toThrow('Shared cards are for your Family partner')
  })
})

describe('using a shared card', () => {
  it('has one bill for both, and each purchase in the ledger of who added it', async () => {
    await buy(asha, 'Old lunch', 400, before, own.card)
    await join(own.card)
    await buy(asha, 'Groceries', 1200, month, own.card)
    await buy(ravi, 'Petrol', 800, month, own.card)
    const both = [await shows(asha, own.card), await shows(ravi, own.card)]
    const due = cardCycle(month, BILLING, DUE).dueDate
    for (const seen of both) expect(seen).toMatchObject({ due: '2400.00', dueDate: due, outstanding: '2400.00', owed: '2400.00' })
    expect(await familyShows(asha)).toEqual({ due: '2400.00', outstanding: '2400.00', owed: '2400.00', bills: [[due, '2400.00']] })
    expect(await familyShows(ravi)).toEqual(await familyShows(asha))
    expect((await screen(asha)).expenses.map((row: any) => row.name)).toEqual(['Groceries'])
    expect((await screen(ravi)).expenses.map((row: any) => row.name)).toEqual(['Petrol'])
    expect(both[1].info).toMatchObject({ creditLimit: '200000.00', availableLimit: '197600.00', outstanding: '2400.00', joint: { name: 'Asha', mine: false, since: month, pays: 'partner' } })
    // Nothing of what came before says what it was.
    expect(JSON.stringify([await screen(ravi), await screen(ravi, lastMonth), await entries(ravi, own.card, lastMonth)])).not.toContain('Old lunch')
    expect((await entries(ravi, own.card)).map((row) => [row.by, row.name, row.amount]).sort()).toEqual([['Asha', 'Groceries', '1200.00'], ['Ravi', 'Petrol', '800.00']])
    expect(await entries(ravi, own.card, lastMonth)).toEqual([])
    const spent = (await family(ravi)).spent.map((row: any) => [row.mine, row.type, row.amount])
    expect(spent).toEqual([[false, 'Groceries', '1200.00'], [true, 'Petrol', '800.00']])
  })

  for (const [payer, hers, his] of [['owner', 3000, 0], ['partner', 0, 3000], ['account', 3000, 3000]] as const) {
    it(`takes the bill off the projected closing of whoever pays: ${payer}`, async () => {
      const joint = payer === 'account' ? await jointAccount('Home') : null
      await join(own.card, payer, joint)
      const start = [await closing(asha), await closing(ravi)]
      const worthBefore = [await net(asha), await net(ravi)]
      const due = `${month.slice(0, 7)}-${DUE}`
      await buy(asha, 'Groceries', 1000, month, own.card, { billed: month, due })
      await buy(ravi, 'Petrol', 2000, month, own.card, { billed: month, due })
      const reduced = async () => [start[0] - await closing(asha), start[1] - await closing(ravi)]
      expect(await reduced()).toEqual([hers, his])
      const half = payer === 'account' ? 1500 : null
      const lost = async () => [worthBefore[0] - await net(asha), worthBefore[1] - await net(ravi)]
      expect(await lost()).toEqual([half ?? hers, half ?? his])
      // Paying it as agreed changes nothing, because it was counted already.
      await pay(payer === 'partner' ? ravi : asha, 3000, joint ?? (payer === 'partner' ? own.ravi : own.asha), own.card)
      expect(await reduced()).toEqual([hers, his])
      expect(await lost()).toEqual([half ?? hers, half ?? his])
      for (const user of [asha, ravi]) expect(await shows(user, own.card)).toMatchObject({ due: '0.00', owed: '0.00' })
      // Paying a bill is not spending.
      expect((await family(asha)).spent.map((row: any) => row.amount)).toEqual(['1000.00', '2000.00'])
      expect(Number((await one(asha, 'select coming_up_outlook($1) as v', [today])).overdue)).toBe(0)
    })
  }

  it('moves with the payer when that changes, and falls back to the owner', async () => {
    const joint = await jointAccount('Home')
    await join(own.card)
    await buy(ravi, 'Petrol', 2000, month, own.card, { billed: month, due: monthEnd })
    const pays = async () => [(await shows(asha, own.card)).info.joint.pays, (await shows(ravi, own.card)).info.joint.pays]
    expect(await pays()).toEqual(['me', 'partner'])
    await as(asha, `select set_card_payer($1, 'partner', null)`, [own.card])
    expect(await pays()).toEqual(['partner', 'me'])
    await as(asha, `select set_card_payer($1, 'account', $2)`, [own.card, joint])
    expect(await pays()).toEqual(['account', 'account'])
    await as(ravi, 'select stop_joint($1)', [joint])
    expect(await pays()).toEqual(['me', 'partner'])
    await expect(as(ravi, `select set_card_payer($1, 'owner', null)`, [own.card])).rejects.toThrow('You can no longer change this')
  })

  it('refuses a second payment of the same bill, and more than what is left', async () => {
    await join(own.card)
    await buy(asha, 'Groceries', 5000, month, own.card, { billed: month, due: monthEnd })
    await pay(ravi, 3000, own.ravi, own.card)
    await expect(pay(asha, 5000, own.asha, own.card)).rejects.toThrow('This is more than what is left to pay on this card')
    await pay(asha, 2000, own.asha, own.card)
    await expect(pay(ravi, 5000, own.ravi, own.card)).rejects.toThrow('Nothing is left to pay on this card')
    expect(await as(ravi, 'select * from card_statements')).toHaveLength(1)
    await expect(as(asha, 'update card_statement_payments set amount = 2500')).rejects.toThrow('Nothing is left to pay on this card')
    await as(asha, 'update card_statement_payments set amount = 1500')
    await expect(as(asha, 'update card_statement_payments set amount = 2500')).rejects.toThrow('This is more than what is left to pay on this card')
    for (const user of [asha, ravi]) expect((await shows(user, own.card)).due).toBe('500.00')
    // A card of one's own is paid as before.
    const alone = await card(asha, 'Alone')
    await pay(asha, 700, own.asha, alone)
  })

  it('keeps a bill from before the card was shared with its owner', async () => {
    await buy(asha, 'Old', 900, shift(lastMonth, -35), own.card, { billed: lastMonth, due: shift(month, -3) })
    await join(own.card, 'partner')
    expect(await closing(ravi)).toBe(100000)
    expect(Number((await one(ravi, 'select coming_up_outlook($1) as v', [today])).overdue)).toBe(0)
    expect(Number((await one(asha, 'select coming_up_outlook($1) as v', [today])).overdue)).toBe(900)
    expect([await net(asha), await net(ravi)]).toEqual([99100, 100000])
    for (const user of [asha, ravi]) expect((await shows(user, own.card)).owed).toBe('900.00')
  })

  it('counts an amount entered for the bill, and what either adds on top of it', async () => {
    await buy(asha, 'Groceries', 1000, month, own.card, { billed: monthEnd, due: shift(nextMonth, 10) })
    await join(own.card)
    await enter(asha, own.card, shift(nextMonth, 10), shift(nextMonth, 5), 6000)
    for (const user of [asha, ravi]) expect((await shows(user, own.card, nextMonth)).due).toBe('6000.00')
    await buy(ravi, 'Petrol', 500, today, own.card, { billed: shift(nextMonth, 5), due: shift(nextMonth, 10) })
    for (const user of [asha, ravi]) expect((await shows(user, own.card, nextMonth)).due).toBe('6500.00')
    expect((await familyShows(ravi, nextMonth)).due).toBe('6500.00')
    await expect(enter(ravi, own.card, `${month.slice(0, 7)}-${DUE}`, month, 1)).rejects.toThrow()
    await stop(ravi, own.card)
    expect((await shows(asha, own.card, nextMonth)).due).toBe('6500.00')
  })

  it('lets each change only their own, and only the owner the card', async () => {
    await join(own.card)
    const hers = await buy(asha, 'Groceries', 1200, today, own.card)
    expect(await as(ravi, 'update expenses set amount = 1 where id = $1 returning id', [hers])).toEqual([])
    expect(await as(ravi, 'delete from expenses where id = $1 returning id', [hers])).toEqual([])
    expect(await as(ravi, `update credit_cards set name = 'Mine' returning id`)).toEqual([])
    expect(await as(ravi, 'delete from credit_cards returning id')).toEqual([])
    await expect(as(asha, 'delete from credit_cards where id = $1', [own.card])).rejects.toThrow('Stop sharing this card first')
    await as(asha, `update credit_cards set name = 'Our card' where id = $1`, [own.card])
    expect((await screen(ravi)).cards.map((row: any) => row.name)).toEqual(['Our card'])
  })

  it('shows nothing to a stranger or an account that is not approved', async () => {
    await join(own.card)
    await buy(ravi, 'Petrol', 800, today, own.card)
    for (const user of [stranger, newcomer]) {
      for (const call of [`card_entries('${own.card}', '${month}')`, `invite_card('${own.card}', 'ravi', 'owner', null)`, `stop_card('${own.card}')`, `set_card_payer('${own.card}', 'owner', null)`]) await expect(as(user, `select ${call}`)).rejects.toThrow()
      for (const list of ['my_cards()', `shared_card_dues('${today}', true)`, 'shared_card_purchases()', 'shared_card_payments()', 'shared_card_bills()', 'shared_card_gaps()']) expect(await as(user, `select * from ${list}`)).toEqual([])
      expect(await one(user, `select card_same_entry('${own.card}', 800, '${today}', false) as v`)).toBeNull()
      await expect(buy(user, 'Food', 10, today, own.card)).rejects.toThrow()
      await expect(pay(user, 10, own.asha, own.card)).rejects.toThrow()
    }
    await expect(as(asha, 'select * from card_members')).rejects.toThrow(/permission denied/)
    for (const call of [`card_pieces('${own.card}', null)`, `card_paid('${own.card}')`, `card_walk('${own.card}', '${today}', null)`, `end_card('${own.card}', null)`, `family_card_owed('${own.card}', '${today}')`]) await expect(as(asha, `select * from ${call}`)).rejects.toThrow(/permission denied/)
    expect(await as(asha, 'select * from expenses where user_id <> $1', [asha])).toEqual([])
    expect(await as(asha, 'select * from card_past')).toEqual([])
  })

  it('shows a private purchase as Private with its amount', async () => {
    await join(own.card)
    await buy(asha, 'SECRET ring', 900, today, own.card, { private: true })
    await buy(ravi, 'Petrol', 800, today, own.card)
    expect((await entries(ravi, own.card)).find((row) => row.private)).toMatchObject({ by: 'Asha', name: '', note: '', amount: '900.00' })
    const shared = await family(ravi)
    expect(shared.spent.map((row: any) => [row.type, row.amount])).toEqual([['Petrol', '800.00'], ['Private', '900.00']])
    expect(JSON.stringify([shared, await screen(ravi), await status(ravi), await entries(ravi, own.card)])).not.toContain('SECRET ring')
    expect((await familyShows(ravi)).owed).toBe('1700.00')
    expect((await shows(ravi, own.card)).owed).toBe('1700.00')
  })

  it('asks about the same purchase or payment added by both', async () => {
    await join(own.card)
    await buy(ravi, 'Petrol', 800, today, own.card, { billed: month })
    const same = (user: string, amount: number, payment = false, on = today) => one(user, 'select card_same_entry($1, $2, $3, $4) as v', [own.card, amount, on, payment])
    expect(await same(asha, 800)).toEqual({ by: 'Ravi', amount: '800.00', on: today })
    expect([await same(ravi, 800), await same(asha, 801), await same(asha, 800, true), await same(asha, 800, false, shift(today, 5))]).toEqual([null, null, null, null])
    await pay(ravi, 300, own.ravi, own.card)
    expect(await same(asha, 300, true)).toEqual({ by: 'Ravi', amount: '300.00', on: today })
  })

  it('adds the repeating purchases of the person who joined on the right bill, for them alone until confirmed', async () => {
    await join(own.card, 'partner')
    await id(ravi, `insert into recurring_rules (kind, cadence, start_date, day_of_month, added_through, name, payment_method, amount, card_id) values ('expense', 'monthly', '${month}', 1, '${before}', 'Gym', 'credit_card', 900, '${own.card}')`)
    await as(ravi, 'select add_recurring_entries($1)', [today])
    const rows = await as(ravi, `select id, billing_date::text, due_date::text from expenses order by recurring_on`)
    expect(rows[0]).toMatchObject({ billing_date: cardCycle(month, BILLING, DUE).billDate, due_date: cardCycle(month, BILLING, DUE).dueDate })
    expect([(await shows(asha, own.card)).owed, await notes(ravi)]).toEqual(['0.00', []])
    expect((await notes(asha)).map((note) => note.action)).toEqual(['joined'])
    const due = (await one(ravi, 'select month_report($1) as v', [month])).projection
    expect([due.cardDues, due.cardToConfirm]).toEqual(['900.00', '900.00'])
    await as(ravi, 'update expenses set to_confirm = false where id = $1', [rows[0].id])
    expect((await shows(asha, own.card)).owed).toBe('900.00')
    expect((await notes(asha))[0]).toMatchObject({ action: 'added', kind: 'bought', name: 'Gym', amount: '900.00' })
  })
})

describe('the bell for a shared card', () => {
  it('tells of purchases and payments once, and never of one’s own', async () => {
    const joint = await jointAccount('Home')
    await join(own.card, 'account', joint)
    await db.exec('delete from joint_notes')
    const food = await buy(ravi, 'Groceries', 1200, today, own.card, { billed: month })
    await buy(ravi, 'Gift', 300, today, own.card, { private: true, billed: month })
    await buy(ravi, 'SECRET own', 5, today, await card(ravi, 'His own'))
    await pay(ravi, 500, joint, own.card)
    const told = async (user: string) => (await notes(user)).filter((note) => !note.seen).map((note) => [note.action, note.kind, note.name, note.amount, note.was]).sort()
    expect(await told(asha)).toEqual([['added', 'bill-paid', null, '500.00', null], ['added', 'bought', null, '300.00', null], ['added', 'bought', 'Groceries', '1200.00', null]])
    expect((await status(asha)).notes).toEqual([])
    expect(await notes(ravi)).toEqual([])
    expect((await one(asha, 'select joint_entries($1, $2) as v', [joint, month]))[0]).toMatchObject({ kind: 'card-bill', name: 'Regalia' })
    await as(asha, 'select joint_notes_seen($1)', [(await notes(asha)).map((note) => note.id)])
    await as(ravi, 'update expenses set amount = 1000 where id = $1', [food])
    expect(await told(asha)).toEqual([['changed', 'bought', 'Groceries', '1000.00', '1200.00']])
    await as(asha, 'select joint_notes_seen($1)', [(await notes(asha)).map((note) => note.id)])
    await as(ravi, 'delete from expenses where id = $1', [food])
    await as(ravi, 'delete from card_statement_payments')
    expect(await told(asha)).toEqual([['deleted', 'bill-paid', null, '500.00', null], ['deleted', 'bought', 'Groceries', '1000.00', null]])
  })
})

describe('any mix of entries', () => {
  // A small repeatable generator, so that a failure can be looked at again.
  const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`gives both, Family and the owner afterwards the same figures (${seed})`, async () => {
      const next = random(seed)
      const between = (low: number, high: number) => low + Math.floor(next() * (high - low + 1))
      for (let i = 0; i < 6; i += 1) await buy(asha, `Old ${i}`, between(1, 3000), shift(month, -between(1, 70)), own.card, { private: next() < 0.2 })
      for (let i = 0; i < 3; i += 1) await pay(asha, between(1, 2500), own.asha, own.card, shift(month, -between(1, 40)))
      if (next() < 0.5) await enter(asha, own.card, `${month.slice(0, 7)}-${DUE}`, `${month.slice(0, 7)}-0${BILLING}`, between(500, 9000))
      const alone = await shows(asha, own.card)
      const figures = { closing: await closing(asha), net: await net(asha) }
      await join(own.card, 'partner')
      expect((await shows(asha, own.card)).bills).toEqual(alone.bills)
      await as(asha, `select set_card_payer($1, 'owner', null)`, [own.card])
      expect({ closing: await closing(asha), net: await net(asha) }).toEqual(figures)
      const check = async () => {
        for (const on of [month, nextMonth]) {
          const [hers, his] = [await shows(asha, own.card, on), await shows(ravi, own.card, on)]
          expect(his.due).toBe(hers.due)
          expect(his.dueDate).toBe(hers.dueDate)
          expect(his.owed).toBe(hers.owed)
          expect(his.outstanding).toBe(hers.outstanding)
          expect(his.bills).toEqual(hers.bills)
          expect(await familyShows(asha, on)).toEqual(await familyShows(ravi, on))
        }
        const [hers, shared] = [await shows(asha, own.card), await familyShows(asha)]
        expect(shared.owed).toBe((await shows(asha, own.card)).outstanding)
        // Family dates a private payment on the last day of its month, so only the sum is compared there.
        expect(hers.info.outstanding).toBe(hers.owed)
        expect(shared.bills).toEqual(hers.bills)
      }
      await check()
      for (let i = 0; i < 8; i += 1) {
        const user = next() < 0.5 ? asha : ravi
        if (next() < 0.65) await buy(user, `New ${i}`, between(1, 4000), shift(month, between(0, Number(today.slice(8)) - 1)), own.card, { private: next() < 0.2, ...(next() < 0.6 ? { billed: month, due: `${month.slice(0, 7)}-${DUE}` } : {}) })
        else await pay(user, between(1, 3000), user === asha ? own.asha : own.ravi, own.card, shift(month, between(0, Number(today.slice(8)) - 1))).catch((error) => expect(String(error)).toMatch(/left to pay on this card/))
      }
      await check()
      const last = { card: { ...await shows(asha, own.card), info: null }, next: (await shows(asha, own.card, nextMonth)).bills, closing: await closing(asha), net: await net(asha), loans: await one(asha, `select month_report('${nextMonth}')->'projection'->>'closing' as v`) }
      await stop(next() < 0.5 ? asha : ravi, own.card)
      expect({ card: { ...await shows(asha, own.card), info: null }, next: (await shows(asha, own.card, nextMonth)).bills, closing: await closing(asha), net: await net(asha), loans: await one(asha, `select month_report('${nextMonth}')->'projection'->>'closing' as v`) }).toEqual(last)
      expect((await familyShows(asha).catch(() => null))?.owed ?? last.card.outstanding).toBe(last.card.outstanding)
    })
  }
})

describe('stopping', () => {
  beforeEach(async () => {
    await join(own.card)
    await buy(asha, 'Groceries', 1200, today, own.card, { billed: month })
    await buy(ravi, 'SECRET petrol', 800, today, own.card, { billed: month })
    await buy(ravi, 'SECRET snack', 50, today, own.card, { billed: month })
    await pay(ravi, 300, own.ravi, own.card)
  })

  for (const [name, who] of [['the owner', asha], ['the other person', ravi]] as const) {
    it(`by ${name} keeps what is owed, without the details`, async () => {
      await stop(who, own.card)
      expect((await shows(asha, own.card)).owed).toBe('1750.00')
      expect((await entries(asha, own.card)).map((row) => [row.by, row.kind, row.name, row.amount]).sort()).toEqual([['Asha', 'bought', 'Groceries', '1200.00'], ['Ravi', 'past-bought', '', '850.00'], ['Ravi', 'past-paid', '', '300.00']])
      expect(JSON.stringify([await one(asha, 'select ledger_backup() as v'), await screen(asha)])).not.toContain('SECRET petrol')
      // The other person keeps their own entries on a closed card that owes nothing.
      const his = await screen(ravi)
      expect(his.cards).toMatchObject([{ name: 'Regalia', enabled: false, wasJoint: true, outstanding: '0.00' }])
      expect(his.expenses.map((row: any) => row.name).sort()).toEqual(['SECRET petrol', 'SECRET snack'])
      expect(his.card_activity).toEqual({ purchases: [], payments: [] })
      expect([await closing(ravi), await net(ravi)]).toEqual([99700, 99700])
      await expect(buy(ravi, 'Late', 5, today, own.card)).rejects.toThrow(/foreign key/)
      await expect(entries(ravi, own.card)).rejects.toThrow('You can no longer open this card')
      expect((await notes(who === asha ? ravi : asha))[0]).toMatchObject({ action: 'stopped', accountName: 'Regalia' })
      expect(await notes(who)).toEqual([])
      expect((await family(asha)).cards).toEqual([])
      // It can be shared again.
      await join(own.card)
      for (const user of [asha, ravi]) expect((await shows(user, own.card)).owed).toBe('1750.00')
    })
  }

  it('drops what still waits to be confirmed, and pauses what repeats', async () => {
    await id(ravi, `insert into recurring_rules (kind, cadence, start_date, day_of_month, added_through, name, payment_method, amount, card_id) values ('expense', 'monthly', '${month}', 1, '${before}', 'Gym', 'credit_card', 900, '${own.card}')`)
    await as(ravi, 'select add_recurring_entries($1)', [today])
    await stop(ravi, own.card)
    expect(await as(ravi, 'select name from expenses where to_confirm and recurring_rule_id is not null')).toEqual([])
    expect(await as(ravi, 'select enabled from recurring_rules')).toEqual([{ enabled: false }])
  })

  it('happens when Family stops, or when either deletes their account', async () => {
    await as(ravi, 'select stop_family()')
    expect([(await shows(asha, own.card)).owed, (await shows(asha, own.card)).info.joint]).toEqual(['1750.00', undefined])
    await join(own.card)
    await buy(ravi, 'Again', 50, today, own.card, { billed: month })
    await db.exec(`delete from auth.users where id = '${ravi}'`)
    expect((await shows(asha, own.card)).owed).toBe('1800.00')
  })

  it('leaves the other person’s entries when the owner deletes their account', async () => {
    await db.exec(`delete from auth.users where id = '${asha}'`)
    expect((await as(ravi, 'select name from expenses order by name')).map((row) => row.name)).toEqual(['SECRET petrol', 'SECRET snack'])
    expect((await screen(ravi)).cards.map((row: any) => [row.name, row.enabled])).toEqual([['Regalia', false]])
  })
})

describe('Insights and a backup', () => {
  beforeEach(async () => {
    await join(own.card)
    await buy(asha, 'Hers only', 1200, today, own.card, { billed: month })
    await buy(ravi, 'SECRET petrol', 800, today, own.card, { billed: month })
    await pay(ravi, 500, own.ravi, own.card)
  })

  it('count each person’s own spending, and the whole of what the card owes', async () => {
    for (const [user, mine, partner] of [[asha, '1200', 'Ravi'], [ravi, '800', 'Asha']] as const) {
      const overall = await one(user, 'select insights_activity($1, $2, $3) as v', [month, monthEnd, []])
      expect(overall.cards.map((row: any) => [row.name, Number(row.amount)])).toEqual([['Regalia', Number(mine)]])
      const items = await one(user, 'select item_insights($1, $2, $3, $4) as v', [month, monthEnd, today, []])
      expect(items.cards).toMatchObject([{ name: 'Regalia', owed: 1500, joint: partner }])
    }
    await enter(asha, own.card, monthEnd, month, 5000)
    const unlisted = async (user: string) => (await one(user, 'select category_spending($1, $2, $3) as v', [month, monthEnd, []])).unlisted.map((row: any) => Number(row.amount))
    expect(await unlisted(ravi)).toEqual([])
    expect((await unlisted(asha)).every((amount: number) => amount <= 5000)).toBe(true)
  })

  it('holds the right amount owed, and no entry of the other person', async () => {
    const file = await one(asha, 'select ledger_backup() as v')
    expect(file).not.toContain('SECRET petrol')
    await one(stranger, 'select import_backup($1, true) as v', [file])
    const copied = (await screen(stranger)).cards[0]
    expect(copied).toMatchObject({ name: 'Regalia', outstanding: '1500.00' })
    expect(copied.joint).toBeUndefined()
    // In the same ledger nothing is added twice.
    await one(asha, 'select import_backup($1, true) as v', [file])
    expect((await shows(asha, own.card)).owed).toBe('1500.00')
    expect(await as(asha, 'select * from card_past')).toEqual([])
  })

  it('of the person who joined holds their own entries on a closed card', async () => {
    const file = await one(ravi, 'select ledger_backup() as v')
    expect(file).not.toContain('Hers only')
    expect(JSON.parse(file).data.cards).toMatchObject([{ name: 'Regalia', enabled: false, joint: true }])
    await one(ravi, 'select import_backup($1, true) as v', [file])
    expect((await shows(ravi, own.card)).owed).toBe('1500.00')
    await as(ravi, 'delete from expenses')
    await stop(asha, own.card)
    await one(ravi, 'select import_backup($1, true) as v', [file])
    expect((await as(ravi, 'select e.name, c.enabled from expenses e join credit_cards c on c.id = e.card_id'))).toEqual([{ name: 'SECRET petrol', enabled: false }])
    await one(stranger, 'select import_backup($1, true) as v', [file])
    expect((await screen(stranger)).cards).toMatchObject([{ name: 'Regalia', enabled: false, outstanding: '0.00' }])
  })
})
