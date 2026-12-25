import { describe, expect, it } from 'vitest'
import { cardDuesInMonth, cardCycle, expenseInMonth, purchaseDateOf, type DatedExpense } from '../src/domain/cardPurchase'

const purchase: DatedExpense = {
  paymentMethod: 'credit_card',
  purchaseDate: '2026-12-25',
  billingDate: '2027-01-15',
  dueDate: '2027-02-05',
  amount: '103.00',
  status: 'pending',
}

describe('card purchase months', () => {
  it('works out the bill and due dates from the card cycle', () => {
    expect(cardCycle('2026-12-25', 15, 5)).toEqual({ billDate: '2027-01-15', dueDate: '2027-02-05' })
    expect(cardCycle('2026-12-10', 15, 5)).toEqual({ billDate: '2026-12-15', dueDate: '2027-01-05' })
    expect(cardCycle('2027-01-31', 31, 20)).toEqual({ billDate: '2027-01-31', dueDate: '2027-02-20' })
  })

  it('lists a card purchase only in the month it was bought', () => {
    expect(expenseInMonth(purchase, '2026-12')).toBe(true)
    expect(expenseInMonth(purchase, '2027-01')).toBe(false)
    expect(expenseInMonth(purchase, '2027-02')).toBe(false)
  })

  it('uses the bill date for older card purchases that have no purchase date', () => {
    const older = { ...purchase, purchaseDate: null }
    expect(purchaseDateOf(older)).toBe('2027-01-15')
    expect(expenseInMonth(older, '2027-01')).toBe(true)
    expect(expenseInMonth(older, '2026-12')).toBe(false)
  })

  it('ignores a leftover purchase date once an expense is no longer on a card', () => {
    expect(purchaseDateOf({ ...purchase, paymentMethod: 'cash' })).toBe('2027-01-15')
  })

  it('still lists other expenses in both their billing and due months', () => {
    const rent = { ...purchase, paymentMethod: 'cash', purchaseDate: null, billingDate: '2026-12-25', dueDate: '2027-01-05' }
    expect(expenseInMonth(rent, '2026-12')).toBe(true)
    expect(expenseInMonth(rent, '2027-01')).toBe(true)
    expect(expenseInMonth(rent, '2027-02')).toBe(false)
  })

  it('counts unpaid card purchases in the month the bill is due', () => {
    const rows = [
      purchase,
      { ...purchase, amount: '10.50', dueDate: null },
      { ...purchase, amount: '7.00', status: 'paid' },
      { ...purchase, amount: '9.00', paymentMethod: 'cash' },
    ]
    expect(cardDuesInMonth(rows, '2026-12')).toBe('0.00')
    expect(cardDuesInMonth(rows, '2027-01')).toBe('10.50')
    expect(cardDuesInMonth(rows, '2027-02')).toBe('103.00')
  })
})
