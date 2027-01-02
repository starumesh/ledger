import { describe, expect, it } from 'vitest'
import { canChange, categoryChoices, categoryTotals, comparedWith, isOneMonth, limitIn, limitNamed, limitState, monthTotals, nameProblem, peopleTotals, periodBefore, usualSpending, type CategoryEntry } from '../src/domain/categories'

const entry = (day: string, rupees: number, categoryId: string | null = 'food', person: string | null = null): CategoryEntry => ({ id: `${day}${rupees}`, day, amount: BigInt(rupees * 100), name: 'Food', notes: '', categoryId, person, accountId: null, cardId: null })
const category = (name: string, kind: 'income' | 'expense' = 'expense', enabled = true) => ({ name, kind, enabled, isSystem: false })

describe('limits', () => {
  it('warns from 80% and calls it over only past the limit', () => {
    expect([7999n, 8000n, 10000n, 10001n].map((spent) => limitState(spent, 10000n))).toEqual(['ok', 'near', 'near', 'over'])
  })

  it('applies from its month until the next change, and not before', () => {
    const limits = [{ categoryId: 'food', fromMonth: '2027-03-01', amount: null }, { categoryId: 'food', fromMonth: '2027-01-01', amount: 500n }]
    expect(['2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01', '2027-08-01'].map((month) => limitIn(limits, 'food', month))).toEqual([null, 500n, 500n, null, null])
    expect(limitIn(limits, 'rent', '2027-01-01')).toBeNull()
  })

  it('is found by an earlier name of its category, in any case', () => {
    const status = [{ id: 'food', name: 'Food', names: ['Food', 'Groceries'], limit: 1n, spent: 0n }]
    expect(limitNamed(status, ' groceries ')?.id).toBe('food')
    expect(limitNamed(status, '')).toBeUndefined()
  })
})

describe('totals', () => {
  it('lists the largest first, a limited one without spending, and unsorted ones last', () => {
    const rows = categoryTotals([entry('2027-01-01', 10), entry('2027-01-02', 5), entry('2027-01-02', 90, null), entry('2027-01-03', 40, 'rent')], [{ id: 'food', name: 'Food' }, { id: 'rent', name: 'Rent' }, { id: 'fuel', name: 'Fuel' }], ['fuel'])
    expect(rows.map((row) => [row.name, row.amount, row.count])).toEqual([['Rent', 4000n, 1], ['Food', 1500n, 2], ['Fuel', 0n, 0], ['No category', 9000n, 1]])
  })

  it('adds up a person however their name was typed', () => {
    expect(peopleTotals([entry('2027-01-01', 10, 'food', 'Ravi'), entry('2027-01-02', 5, 'food', 'ravi '), entry('2027-01-02', 1)])).toEqual([{ name: 'Ravi', amount: 1500n }, { name: 'No person or vendor', amount: 100n }])
  })

  it('has a row for each month, also without spending', () => {
    expect(monthTotals([entry('2026-12-31', 10), entry('2027-02-01', 5)], '2026-12-01', '2027-02-28')).toEqual([{ start: '2026-12-01', amount: 1000n }, { start: '2027-01-01', amount: 0n }, { start: '2027-02-01', amount: 500n }])
  })
})

describe('comparing periods', () => {
  it('takes as many whole months, or as many days', () => {
    expect(periodBefore('2027-03-01', '2027-03-31')).toEqual({ start: '2027-02-01', end: '2027-02-28' })
    expect(periodBefore('2026-04-01', '2027-03-31')).toEqual({ start: '2025-04-01', end: '2026-03-31' })
    expect(periodBefore('2027-03-10', '2027-03-12')).toEqual({ start: '2027-03-07', end: '2027-03-09' })
    expect([isOneMonth('2028-02-01', '2028-02-29'), isOneMonth('2028-02-01', '2028-02-28'), isOneMonth('2027-01-01', '2027-02-28')]).toEqual([true, false, false])
  })

  it('compares a running month with the same days of the one before', () => {
    const entries = [entry('2027-02-05', 100), entry('2027-02-25', 900), entry('2027-03-04', 150), entry('2027-03-20', 70)]
    expect(comparedWith(entries, '2027-03-01', '2027-03-31', '2027-03-10')).toMatchObject({ more: 5000n })
    expect(comparedWith(entries, '2027-03-01', '2027-03-31', '2027-04-02')).toMatchObject({ more: -78000n })
    expect(comparedWith(entries, '2027-03-01', '2027-03-31', '2027-02-10')).toBeNull()
    // The 31st has no match in February, so its last day counts.
    expect(comparedWith(entries, '2027-03-01', '2027-03-31', '2027-03-31')).toMatchObject({ more: -78000n })
  })

  it('averages from the first month with an entry, in whole rupees', () => {
    expect(usualSpending([entry('2027-02-03', 100), entry('2027-03-03', 201), entry('2027-04-01', 999)], 'food', '2027-04-10')).toBe(15100n)
    expect(usualSpending([entry('2026-12-31', 100)], 'food', '2027-04-10')).toBeNull()
  })
})

describe('names', () => {
  it('offers expense types and leaves out income, investments and ones turned off', () => {
    const choices = categoryChoices([category('Pets'), category('Old', 'expense', false), category('Bonus', 'income')])
    expect(choices).toContain('Pets')
    for (const name of ['Old', 'Bonus', 'SIP', 'Mutual Fund', 'Card bill payment', 'Transfer', 'Money Lent']) expect(choices).not.toContain(name)
    expect(new Set(choices).size).toBe(choices.length)
  })

  it('does not take a name that means something else', () => {
    expect(nameProblem(' ')).toBe('Enter a name.')
    expect(nameProblem('Food shopping')).toBe('')
    for (const name of ['SIP', 'Salary', 'Transfer']) expect(nameProblem(name)).toContain('already used')
    expect([canChange(category('Pets')), canChange(category('SIP')), canChange(category('Pets', 'income'))]).toEqual([true, false, false])
  })
})
