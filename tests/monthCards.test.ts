import { describe, expect, it } from 'vitest'
import { accountMonth, balanceDate, cardMonth, loanMonth, type AccountMovement } from '../src/domain/monthCards'

const card = { id: 'c1', billingDay: 10, dueDay: 28 }
const buy = (id: string, amount: string, purchaseDate: string, billingDate: string, dueDate: string, cardId = 'c1') => ({ id, cardId, amount, purchaseDate, billingDate, dueDate, paymentMethod: 'credit_card', status: 'pending' })
const today = '2026-12-25'

describe('a credit card in a month', () => {
  const expenses = [
    buy('a', '4000.00', '2026-12-02', '2026-12-10', '2026-12-28'),
    buy('b', '1500.00', '2026-12-15', '2027-01-10', '2027-01-28'),
    buy('other', '999.00', '2026-12-02', '2026-12-10', '2026-12-28', 'c2'),
  ]

  it('separates the bill due from everything outstanding', () => {
    expect(cardMonth(card, expenses, [], '2026-12', today)).toEqual({ due: 400000n, billed: 400000n, billDate: '2026-12-10', dueDate: '2026-12-28', outstanding: 550000n })
  })

  it('takes payments off both, and keeps the bill when it is fully paid', () => {
    const part = cardMonth(card, expenses, [{ cardId: 'c1', amount: '1000.00', paymentDate: '2026-12-20' }], '2026-12', today)
    expect([part.due, part.billed, part.outstanding]).toEqual([300000n, 400000n, 450000n])
    const full = cardMonth(card, expenses, [{ cardId: 'c1', amount: '4000.00', paymentDate: '2026-12-20' }], '2026-12', today)
    expect([full.due, full.billed, full.outstanding]).toEqual([0n, 400000n, 150000n])
  })

  it('leaves later purchases and payments out of a past month', () => {
    const past = [buy('n', '700.00', '2026-11-05', '2026-11-10', '2026-11-28'), ...expenses]
    const result = cardMonth(card, past, [{ cardId: 'c1', amount: '700.00', paymentDate: '2026-12-01' }], '2026-11', today)
    expect([result.due, result.outstanding]).toEqual([0n, 70000n])
  })

  it('uses the saved cycle when there is no bill', () => {
    expect(cardMonth(card, [], [], '2026-12', today)).toMatchObject({ due: 0n, billed: 0n, billDate: '2026-12-10', dueDate: '2026-12-28' })
    expect(cardMonth({ id: 'c1', billingDay: 31, dueDay: 5 }, [], [], '2027-01', today)).toMatchObject({ billDate: '2026-12-31', dueDate: '2027-01-05' })
    expect(cardMonth({ id: 'c1', billingDay: 31, dueDay: 31 }, [], [], '2027-03', today)).toMatchObject({ billDate: '2027-02-28', dueDate: '2027-03-31' })
  })
})

describe('an account in a month', () => {
  const account = { id: 'a1', openingBalance: '1000.00', openingOn: '2026-11-01' }
  const move = (kind: AccountMovement['kind'], amount: string, date: string, accountId = 'a1') => ({ accountId, kind, amount, date })
  const movements = [
    move('received', '500.00', '2026-10-15'),
    move('received', '2000.00', '2026-11-05'),
    move('spent', '300.00', '2026-11-20'),
    move('spent', '450.50', '2026-12-03'),
    move('lent', '100.00', '2026-12-04'),
    move('spent', '50.00', '2026-12-30'),
    move('spent', '999.00', '2026-12-03', 'a2'),
  ]

  it('shows the balance today for the current month', () => {
    expect(accountMonth(account, movements, '2026-12', today)).toEqual({ spent: 50050n, partnerSpent: 0n, received: 0n, lent: 10000n, movedIn: 0n, movedOut: 0n, balance: 214950n })
  })

  it('shows the closing balance for a past month, ignoring anything before the account opened', () => {
    expect(accountMonth(account, movements, '2026-11', today)).toEqual({ spent: 30000n, partnerSpent: 0n, received: 200000n, lent: 0n, movedIn: 0n, movedOut: 0n, balance: 270000n })
    expect(accountMonth(account, movements, '2026-09', today).balance).toBeNull()
  })

  it('takes balances on the last day of a past month and today otherwise', () => {
    expect(balanceDate('2026-11', today)).toBe('2026-11-30')
    expect(balanceDate('2026-12', today)).toBe(today)
    expect(balanceDate('2027-02', today)).toBe(today)
  })
})

describe('a loan in a month', () => {
  const loan = { id: 'l1', tenureMonths: 36, emisRemaining: 34, outstandingPrincipal: '450000.00' }
  const emi = { loanId: 'l1', emiAmount: '13500.00', amountPaid: '0.00', dueDate: '2026-12-07', status: 'overdue', totalEmis: 36, emisRemaining: 34, outstandingPrincipal: '453000.00' }

  it('shows the EMI, what is left on it, and the principal still owed', () => {
    expect(loanMonth(loan, [emi, { ...emi, loanId: 'l2' }])).toEqual({ emi: 1350000n, due: 1350000n, dueDate: '2026-12-07', principal: '453000.00', emisLeft: 34, emisTotal: 36 })
    expect(loanMonth(loan, [{ ...emi, amountPaid: '3500.00', status: 'partial' }]).due).toBe(1000000n)
    expect(loanMonth(loan, [{ ...emi, amountPaid: '13500.00', status: 'paid' }])).toMatchObject({ emi: 1350000n, due: 0n })
  })

  it('owes nothing without an EMI in the month, or once foreclosed', () => {
    expect(loanMonth(loan, [])).toMatchObject({ emi: 0n, due: 0n, dueDate: '', principal: '450000.00', emisLeft: 34 })
    expect(loanMonth(loan, [{ ...emi, status: 'foreclosed' }])).toMatchObject({ emi: 0n, due: 0n })
  })
})
