import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addableDays } from '../src/domain/family'
import { helpedWith, ofMonth, sharedCardMonth, spentBy, spentByType, theirWaiting, toneOf, type FamilyLedger, type SharedCard, type SharedEntry } from '../src/domain/familyLedger'
import { emptyDraft } from '../src/domain/ledger'
import { familyLines } from '../src/views/ledger/familyLines'
import { stillToPay, type Line } from '../src/views/ledger/lines'

beforeEach(() => { vi.useFakeTimers({ now: new Date('2027-02-10T10:00:00Z') }) })
afterEach(() => vi.useRealTimers())

const entry = (patch: Partial<SharedEntry>): SharedEntry => ({ id: 'e1', kind: 'expense', mine: false, byMe: false, type: 'Rent', note: '', amount: '1000.00', paid: '0.00', on: '2027-02-05', bill: '2027-02-05', due: '2027-02-05', income: false, onCard: false, item: null, waiting: false, repeats: false, private: false, changeable: false, ...patch })
const card: SharedCard = { share: 'c', mine: false, name: 'Visa', lastFour: '4321', bank: 'X', open: true, billingDay: 10, dueDay: 28, owed: null, payments: [], statements: [], purchases: [{ id: 'p', amount: '300.00', purchaseDate: '2027-02-05', billingDate: '2027-02-10', dueDate: '2027-02-28' }] }
const ledger = (patch: Partial<FamilyLedger>): FamilyLedger => ({ balanceOn: '2027-02-10', entries: [], helped: [], spent: [], accounts: [], cards: [], loans: [], ...patch })
const own = (key: string): Line => ({ key, type: 'Rent', description: 'Own', person: '', who: 'HDFC', amount: '1000.00', bill: '', due: '2027-02-05', status: 'overdue', sortAt: '', positive: false, edit: { table: 'expense', id: 'e1', amountPaid: '0.00' }, locked: null, draft: emptyDraft() })
const lines = (value: Partial<FamilyLedger>, mine: Line[] = [], first = true) => familyLines(ledger(value), mine, { partner: 'Priya', first, monthKey: '2027-02' })
const helped = [{ id: 'h', byMe: true, expense: 'e1', loan: null, type: 'Rent', note: '', amount: '400.00', on: '2027-02-06' }]

describe('the colors', () => {
  it('stay with the person, whoever is looking', () => {
    // Asha sent the invite. On both phones her entries have the first color.
    expect([toneOf(true, true), toneOf(false, false)]).toEqual(['one', 'one'])
    expect([toneOf(false, true), toneOf(true, false)]).toEqual(['two', 'two'])
  })
})

describe('the entries of both', () => {
  it('say who entered them and whose account they are on', () => {
    const account = { share: 'a', mine: false, name: 'SBI', lastFour: null, kind: 'bank' as const, open: true, balance: null, spent: '0.00', received: '0.00' }
    const [byMe, theirs] = lines({ accounts: [account], entries: [entry({ id: 'x', byMe: true, item: 'a', paid: '1000.00', on: '2027-02-06', changeable: true }), entry({ item: 'a' })] })
    expect(byMe).toMatchObject({ by: 'You', tone: 'one', who: 'Priya’s SBI', status: 'paid', edit: null, family: { changeable: true, payable: false } })
    expect(theirs).toMatchObject({ by: 'Priya', tone: 'two', status: 'overdue', edit: null, family: { changeable: false, payable: true } })
  })

  it('can be changed as in the Ledger only when they are one’s own and entered by oneself', () => {
    const mine = [own('expense-e1')]
    expect(lines({ entries: [entry({ mine: true, byMe: true })] }, mine)[0]).toMatchObject({ key: 'expense-e1', edit: { id: 'e1' }, by: 'You', who: 'HDFC' })
    expect(lines({ entries: [entry({ mine: true, byMe: false })] }, mine)[0]).toMatchObject({ edit: null, by: 'Priya' })
    // A private one looks the same to its owner as to the other person.
    expect(lines({ entries: [entry({ mine: true, byMe: true, private: true, type: 'Private' })] }, mine)[0]).toMatchObject({ edit: null, type: 'Private' })
  })

  it('wait until their owner confirms them', () => {
    const waits = (patch: Partial<SharedEntry>) => lines({ entries: [entry({ waiting: true, repeats: true, ...patch })] })[0].recurring
    expect([waits({}), waits({ onCard: true }), waits({ paid: '1000.00' }), waits({ waiting: false })]).toEqual(['waiting', 'waiting', 'repeats', 'repeats'])
  })

  it('are in the same order for both', () => {
    const both = [entry({ id: 'a', mine: true, byMe: true }), entry({ id: 'b' }), entry({ id: 'e1', mine: true, byMe: true })]
    const ids = (list: Line[]) => list.map((line) => line.family?.id)
    expect(ids(lines({ entries: both }, [own('expense-e1')]))).toEqual(['a', 'b', 'e1'])
  })

  it('leave less to pay once the other person paid part of a bill', () => {
    const [note, rent] = lines({ entries: [entry({})], helped })
    expect(helpedWith(entry({}), helped)).toBe(40000n)
    expect([rent.status, stillToPay(rent)]).toEqual(['overdue', 600])
    expect(note).toMatchObject({ by: 'You', description: 'Paid for Priya', status: 'paid', family: { helped: true } })
    const [, full] = lines({ entries: [entry({})], helped: [{ ...helped[0], amount: '1000.00' }] })
    expect([full.status, stillToPay(full), full.family?.payable]).toEqual(['paid', 0, false])
  })

  it('include card bills and purchases, without counting both', () => {
    const all = lines({ cards: [card], entries: [entry({ id: 'p', type: 'Shoes', onCard: true, item: 'c', amount: '300.00' })] })
    expect(all.find((line) => line.type === 'Card bill due')).toMatchObject({ amount: '300.00', who: 'Priya’s Visa ••4321', tone: 'two' })
    const purchase = all.find((line) => line.type === 'Card expense')!
    expect([purchase.description, stillToPay(purchase)]).toEqual(['Shoes', 0])
    expect(sharedCardMonth(card, '2027-02', '2027-02-10')).toMatchObject({ due: 30000n, dueDate: '2027-02-28' })
  })
})

it('adds up what each spent, by type', () => {
  const months = [{ spent: [{ mine: true, type: 'Rent', amount: '700.00' }, { mine: false, type: 'Food', amount: '50.00' }] }, { spent: [{ mine: true, type: 'Food', amount: '900.00' }, { mine: true, type: 'Rent', amount: '100.00' }] }]
  expect([spentBy(months[0], true), spentBy(months[0], false)]).toEqual([70000n, 5000n])
  expect(spentByType(months, true)).toEqual([{ name: 'Food', amount: '900.00' }, { name: 'Rent', amount: '800.00' }])
})

it('lets a goal be added to only on days that are shared and have come', () => {
  const goal = { canAdd: true, open: true, addFrom: '2027-02-01', addTo: '2027-02-10' }
  expect(addableDays(goal, '2027-02')).toEqual({ first: '2027-02-01', last: '2027-02-10' })
  for (const month of ['2027-01', '2027-03']) expect(addableDays(goal, month)).toBeNull()
  expect(addableDays({ ...goal, canAdd: false }, '2027-02')).toBeNull()
})

describe('what the other person has waiting', () => {
  const entry = (values: Partial<SharedEntry>): SharedEntry => ({ id: 'a', kind: 'expense', mine: false, byMe: false, type: 'Internet', note: '', amount: '999.00', paid: '0.00', on: '2026-03-05', bill: '2026-03-05', due: '2026-03-07', income: false, onCard: false, item: null, waiting: true, repeats: true, private: false, changeable: false, ...values })
  const ids = (entries: SharedEntry[], helped: FamilyLedger['helped'] = []) => theirWaiting({ entries, helped }).map((item) => [item.id, item.table, item.date])

  it('is listed by the day it falls due, or was put on the card', () => {
    expect(ids([entry({}), entry({ id: 'b', onCard: true }), entry({ id: 'c', kind: 'income', income: true, bill: null })])).toEqual([['a', 'expense', '2026-03-07'], ['b', 'expense', '2026-03-05'], ['c', 'income', '2026-03-07']])
  })

  it('stays in its own month, also when it is on a card whose bill comes later', () => {
    const entries = [entry({}), entry({ id: 'card', onCard: true, due: '2026-04-07' }), entry({ id: 'late', due: '2026-04-02' }), entry({ id: 'paid', waiting: false })]
    const left = (month: string) => ofMonth(ledger({ entries }), month).entries.map((item) => item.id)
    expect(left('2026-03-01')).toEqual(['a', 'card', 'late', 'paid'])
    expect(left('2026-04-01')).toEqual(['late', 'paid'])
  })

  it('leaves out one’s own, private ones, and what is paid', () => {
    expect(ids([entry({ mine: true }), entry({ private: true }), entry({ waiting: false }), entry({ paid: '10.00' })])).toEqual([])
    expect(ids([entry({})], [{ id: 'n', byMe: true, expense: 'a', loan: null, type: 'Internet', note: '', amount: '999.00', on: '2026-03-05' }])).toEqual([])
  })
})
