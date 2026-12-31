import { describe, expect, it } from 'vitest'
import { cardHealth, cardLimit, healthTip, savedLimit } from '../src/domain/cardHealth'
import { withCardStatements, type StatementUpload } from '../src/domain/statements'

const card = { id: 'c1', creditLimit: '100000.00', billingDay: 10, dueDay: 28 }
const buy = (id: string, amount: string, purchaseDate: string, billingDate: string, dueDate: string, cardId = 'c1') => ({ id, cardId, amount, purchaseDate, billingDate, dueDate, paymentMethod: 'credit_card', status: 'pending' })
const pay = (amount: string, paymentDate: string, cardId = 'c1') => ({ cardId, amount, paymentDate })
const nov = buy('n', '20000.00', '2026-11-02', '2026-11-10', '2026-11-28')
const dec = buy('d', '45000.00', '2026-12-02', '2026-12-10', '2026-12-28')
const jan = buy('j', '5000.00', '2026-12-15', '2027-01-10', '2027-01-28')
const health = (over: Partial<Parameters<typeof cardHealth>[0]> = {}) => cardHealth({ card, purchases: [nov, dec, jan], payments: [pay('20000.00', '2026-11-25')], uploads: [], monthKey: '2026-12', today: '2026-12-26', ...over })

describe('how much of a limit was used', () => {
  it('is what was owed on the bill date, even after the bill is paid', () => {
    expect(health()).toMatchObject({ used: 4500000n, usedOn: '2026-12-10', limit: { percent: 45, healthy: false, healthyAmount: 3000000n } })
    expect(health({ payments: [pay('20000.00', '2026-11-25'), pay('45000.00', '2026-12-20')] }).used).toBe(4500000n)
    expect(health({ monthKey: '2026-11' })).toMatchObject({ used: 2000000n, limit: { percent: 20, healthy: true } })
  })

  it('carries over an older bill that was still unpaid', () => {
    expect(health({ payments: [] }).used).toBe(6500000n)
  })

  it('is what is owed today while the bill date is still to come', () => {
    expect(health({ monthKey: '2027-01' })).toMatchObject({ used: 5000000n, usedOn: '2026-12-26' })
  })

  it('counts an outstanding amount entered before the bill date', () => {
    const uploads: StatementUpload[] = [{ kind: 'card', id: 'u', cardId: 'c1', month: '2027-01-01', statementDate: '2027-01-10', dueDate: '2027-01-28', amountDue: '9000.00', outstanding: null, updatedAt: '', enteredAt: '2026-12-20T10:00:00Z' }]
    const now = { monthKey: '2027-01', uploads, purchases: withCardStatements([jan], uploads), payments: [] }
    expect(health(now).used).toBe(900000n)
    expect(cardLimit({ card, ...now, today: '2026-12-26' }).available?.left).toBe(9100000n)
    expect(cardLimit({ card, ...now, today: '2026-12-19' }).available?.left).toBe(9500000n)
  })

  it('counts what the bank holds the limit for, though it is on no bill yet', () => {
    const now = { purchases: [], held: [dec, { ...dec, id: 'x', cardId: 'c2' }], payments: [] }
    expect(health(now)).toMatchObject({ used: 4500000n, owed: 0n, payment: 'none' })
    expect(cardLimit({ card, ...now, uploads: [], monthKey: '2026-12', today: '2026-12-26' }).available?.left).toBe(5500000n)
  })

  it('leaves other cards out', () => {
    expect(health({ purchases: [dec, { ...dec, id: 'x', cardId: 'c2' }] }).used).toBe(4500000n)
  })

  it('counts exactly 30% as not under it, and never rounds up to it', () => {
    const at = (amount: string) => health({ purchases: [{ ...dec, amount }] }).limit
    expect(at('30000.00')).toMatchObject({ percent: 30, healthy: false })
    expect(at('29999.99')).toMatchObject({ percent: 29, healthy: true })
  })

  it('treats a zero limit as not entered', () => {
    expect(savedLimit('0.00')).toBeNull()
    expect(health({ card: { ...card, creditLimit: '0.00' } })).toMatchObject({ limit: null, payment: 'open' })
  })

  it('uses the total and date from an uploaded statement', () => {
    const upload: StatementUpload = { id: 's', kind: 'card', month: '2026-12-01', updatedAt: '', cardId: 'c1', statementDate: '2026-12-11', dueDate: '2026-12-29', amountDue: '50000.00', outstanding: '62000.00' }
    const read = (outstanding: string | null) => health({ uploads: [{ ...upload, outstanding }], purchases: withCardStatements([nov, dec, jan], [upload]) })
    expect(read('62000.00')).toMatchObject({ used: 6200000n, usedOn: '2026-12-11', dueDate: '2026-12-29' })
    expect(read(null).used).toBe(5000000n)
    expect(read('0.00').used).toBe(5000000n)
  })
})

describe('whether the bill was paid on time', () => {
  const paid = (...payments: ReturnType<typeof pay>[]) => health({ purchases: [dec], payments, today: '2027-01-15' })

  it('goes by the day the last of it was paid', () => {
    expect(paid(pay('45000.00', '2026-12-28'))).toMatchObject({ payment: 'on-time', paidOn: '2026-12-28', owed: 0n })
    expect(paid(pay('40000.00', '2026-12-20'), pay('5000.00', '2027-01-02'))).toMatchObject({ payment: 'late', paidOn: '2027-01-02' })
    expect(paid(pay('40000.00', '2026-12-20'))).toMatchObject({ payment: 'overdue', paidOn: null, owed: 500000n })
  })

  it('is open up to and on the due date', () => {
    expect(health({ purchases: [dec], payments: [], today: '2026-12-28' }).payment).toBe('open')
    expect(health({ purchases: [dec], payments: [], today: '2026-12-29' }).payment).toBe('overdue')
  })

  it('has nothing to judge without a bill', () => {
    expect(health({ purchases: [], payments: [] })).toMatchObject({ payment: 'none', used: 0n, dueDate: '2026-12-28' })
  })
})

describe('the tip', () => {
  const money = (value: string) => `₹${value}`

  it('puts an overdue bill first, then high use', () => {
    expect(healthTip(health({ today: '2026-12-30' }), money)).toContain('₹45000.00')
    expect(healthTip(health(), money)).toContain('under ₹30000.00')
    expect(healthTip(health({ purchases: [{ ...dec, amount: '100000.00' }] }), money)).toContain('at its limit')
  })

  it('asks for a limit only when nothing else is pressing', () => {
    const noLimit = { ...card, creditLimit: '0.00' }
    expect(healthTip(health({ card: noLimit }), money)).toContain('due date')
    expect(healthTip(health({ card: noLimit, purchases: [dec], payments: [pay('45000.00', '2026-12-20')] }), money)).toContain('Add this card’s limit')
  })
})
