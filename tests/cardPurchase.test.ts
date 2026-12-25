import { describe, expect, it } from 'vitest'
import { cardBillsDue, cardCycle, expenseInMonth, purchaseDateOf, type DatedExpense } from '../src/domain/cardPurchase'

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

  it('follows a card that bills on the 8th and is due on the 28th', () => {
    expect(cardCycle('2026-12-05', 8, 28)).toEqual({ billDate: '2026-12-08', dueDate: '2026-12-28' })
    expect(cardCycle('2026-12-08', 8, 28)).toEqual({ billDate: '2026-12-08', dueDate: '2026-12-28' })
    expect(cardCycle('2026-12-09', 8, 28)).toEqual({ billDate: '2027-01-08', dueDate: '2027-01-28' })
    expect(cardCycle('2026-12-31', 8, 28)).toEqual({ billDate: '2027-01-08', dueDate: '2027-01-28' })
  })
})

describe('card bills due', () => {
  const buy = (id: string, amount: string, billingDate: string, dueDate: string, cardId = 'a') => ({ ...purchase, id, cardId, amount, billingDate, dueDate })
  const rows = [
    buy('1', '100.00', '2026-12-08', '2026-12-28'),
    buy('2', '40.50', '2027-01-08', '2027-01-28'),
    buy('3', '9.50', '2027-01-08', '2027-01-28'),
    buy('4', '7.00', '2027-01-15', '2027-01-20', 'b'),
    { ...buy('5', '500.00', '2027-01-08', '2027-01-28'), paymentMethod: 'cash' },
  ]

  it('adds up each card bill in the month it is due', () => {
    expect(cardBillsDue(rows, [], '2026-12')).toEqual([{ cardId: 'a', billDate: '2026-12-08', dueDate: '2026-12-28', amount: '100.00', partial: false }])
    expect(cardBillsDue(rows, [], '2027-01')).toEqual([
      { cardId: 'b', billDate: '2027-01-15', dueDate: '2027-01-20', amount: '7.00', partial: false },
      { cardId: 'a', billDate: '2027-01-08', dueDate: '2027-01-28', amount: '50.00', partial: false },
    ])
    expect(cardBillsDue(rows, [], '2027-02')).toEqual([])
  })

  it('removes a bill once it is paid and keeps what is left of a part payment', () => {
    const paid = [{ cardId: 'a', amount: '100.00', paymentDate: '2026-12-28' }]
    expect(cardBillsDue(rows, paid, '2026-12')).toEqual([])
    expect(cardBillsDue(rows, paid, '2027-01').map((bill) => bill.amount)).toEqual(['7.00', '50.00'])
    const more = [...paid, { cardId: 'a', amount: '20.00', paymentDate: '2027-01-10' }]
    expect(cardBillsDue(rows, more, '2027-01')[1]).toMatchObject({ amount: '30.00', partial: true })
  })

  it('does not use a payment against a bill that had not been issued yet', () => {
    const over = [{ cardId: 'a', amount: '900.00', paymentDate: '2026-12-28' }]
    expect(cardBillsDue(rows, over, '2027-01')[1].amount).toBe('50.00')
  })
})
