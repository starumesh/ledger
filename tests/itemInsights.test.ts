import { describe, expect, it } from 'vitest'
import { accountFigures, cardFigures, categoriesOf, entriesOf, itemsOf, loanFigures, monthsOf, personFigures, type ItemData, type ItemEntry } from '../src/domain/itemInsights'

let made = 0
const entry = (fields: Partial<ItemEntry> & Pick<ItemEntry, 'kind' | 'amount'>): ItemEntry => ({ id: String(made += 1), day: '2026-05-10', name: '', notes: '', category: '', accountId: null, toAccountId: null, cardId: null, loanId: null, person: null, principal: 0n, interest: 0n, waiting: false, ...fields })

const data: ItemData = {
  asOf: '2026-06-30',
  accounts: [
    { id: 'a', name: 'HDFC', lastFour: '0042', enabled: true, openingOn: '2026-01-01', balance: 1000n },
    { id: 'b', name: 'Cash', lastFour: null, enabled: true, openingOn: '2026-05-15', balance: 200n },
    { id: 'off', name: 'Old', lastFour: null, enabled: false, openingOn: '2026-01-01', balance: 7n },
  ],
  cards: [{ id: 'c1', name: 'Card', lastFour: '1111', enabled: true, owed: 50n }, { id: 'c2', name: 'Card', lastFour: '2222', enabled: true, owed: 5n }],
  loans: [{ id: 'l1', name: 'Car', enabled: true, owed: 900n, emisLeft: 9 }, { id: 'l2', name: 'Bike', enabled: false, owed: 0n, emisLeft: 0 }],
  people: [{ name: 'Dev', owed: 300n }, { name: 'Meera', owed: 40n }, { name: 'Paid back', owed: 0n }],
  entries: [
    entry({ kind: 'received', amount: 500n, accountId: 'a' }),
    entry({ kind: 'paid', amount: 100n, accountId: 'a' }),
    entry({ kind: 'invested', amount: 60n, accountId: 'a' }),
    entry({ kind: 'card-bill', amount: 30n, accountId: 'a', cardId: 'c1' }),
    entry({ kind: 'emi', amount: 20n, accountId: 'a', loanId: 'l1', principal: 15n, interest: 5n }),
    entry({ kind: 'moved', amount: 80n, accountId: 'a', toAccountId: 'b', day: '2026-06-01' }),
    entry({ kind: 'paid', amount: 999n, accountId: 'b' }),
    entry({ kind: 'purchase', amount: 70n, cardId: 'c1', person: 'Meera', name: 'Food', category: 'Eating out' }),
    entry({ kind: 'purchase', amount: 10n, cardId: 'c2', name: 'Fuel', day: '2026-06-02' }),
    entry({ kind: 'bill', amount: 25n, person: 'Meera', name: 'Rent' }),
    entry({ kind: 'lent', amount: 300n, accountId: 'a', person: 'Dev' }),
    entry({ kind: 'repaid', amount: 12n, accountId: 'a', person: 'Meera' }),
  ],
}

describe('Insights by item', () => {
  it('keeps spending, bills, investments and lending apart on an account', () => {
    expect(accountFigures(data, ['a'])).toEqual({ received: 512n, spent: 100n, bills: 50n, invested: 60n, lent: 300n, movedIn: 0n, movedOut: 80n, balance: 1000n })
  })

  it('counts money moved between two accounts only when one of them is picked', () => {
    expect(accountFigures(data, ['b'])).toMatchObject({ movedIn: 80n, movedOut: 0n })
    expect(accountFigures(data, ['a', 'b'])).toMatchObject({ movedIn: 0n, movedOut: 0n, balance: 1200n })
    expect(accountFigures(data, [])).toMatchObject({ movedIn: 0n, movedOut: 0n })
    expect(entriesOf('accounts', data, ['a', 'b']).filter((item) => item.kind === 'moved')).toHaveLength(1)
  })

  it('leaves out money from before an account opened, and a switched off account unless it is picked', () => {
    expect(accountFigures(data, ['b']).spent).toBe(0n)
    expect(accountFigures(data, []).balance).toBe(1200n)
    expect(accountFigures(data, ['off']).balance).toBe(7n)
    expect(itemsOf('accounts', data, []).map((item) => item.name)).toEqual(['HDFC ••0042', 'Cash'])
    expect(itemsOf('accounts', data, ['off']).map((item) => item.id)).toContain('off')
  })

  it('has no balance before any of the accounts opened', () => {
    expect(accountFigures({ ...data, accounts: [{ ...data.accounts[0], balance: null }] }, ['a']).balance).toBeNull()
  })

  it('adds up several cards, and tells apart two with one name', () => {
    expect(itemsOf('cards', data, []).map((item) => [item.name, item.amount])).toEqual([['Card ••1111', 70n], ['Card ••2222', 10n]])
    expect(cardFigures(data, ['c1'])).toEqual({ purchases: 70n, paid: 30n, owed: 50n })
    expect(cardFigures(data, ['c1', 'c2'])).toEqual({ purchases: 80n, paid: 30n, owed: 55n })
    expect(cardFigures(data, [])).toEqual(cardFigures(data, ['c1', 'c2']))
    expect(categoriesOf('cards', data, [])).toEqual([{ name: 'Eating out', amount: 70n }, { name: 'Fuel', amount: 10n }])
  })

  it('never adds what was spent with a person to what was lent to them', () => {
    expect(personFigures(data, ['Meera'])).toEqual({ spent: 95n, lent: 0n, repaid: 12n, owed: 40n })
    expect(personFigures(data, ['Dev'])).toEqual({ spent: 0n, lent: 300n, repaid: 0n, owed: 300n })
    expect(itemsOf('people', data, [])).toEqual([{ id: 'Meera', name: 'Meera', amount: 95n, owes: 0n }, { id: 'Dev', name: 'Dev', amount: 0n, owes: 300n }])
  })

  it('keeps a picked person who has nothing in the period', () => {
    expect(itemsOf('people', { ...data, entries: [], people: [] }, ['Kiran'])).toEqual([{ id: 'Kiran', name: 'Kiran', amount: 0n, owes: 0n }])
    expect(personFigures({ ...data, entries: [], people: [] }, ['Kiran'])).toEqual({ spent: 0n, lent: 0n, repaid: 0n, owed: 0n })
  })

  it('splits what was paid on loans', () => {
    expect(loanFigures(data, [])).toEqual({ paid: 20n, principal: 15n, interest: 5n, owed: 900n, emisLeft: 9 })
    expect(itemsOf('loans', data, []).map((item) => item.name)).toEqual(['Car'])
  })

  it('has every month of the period, also across a year end', () => {
    expect(monthsOf('cards', data, ['c2'], '2026-05-01', '2026-06-30')).toEqual([{ start: '2026-05-01', amounts: [0n, 0n] }, { start: '2026-06-01', amounts: [10n, 0n] }])
    expect(monthsOf('loans', data, [], '2025-11-15', '2026-02-03').map((month) => month.start)).toEqual(['2025-11-01', '2025-12-01', '2026-01-01', '2026-02-01'])
  })
})
