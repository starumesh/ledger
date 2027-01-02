import { describe, expect, it } from 'vitest'
import { emptyDraft } from '../src/domain/ledger'
import { canPayPart, leftAfterPart, leftOn, pendingDues, type Line } from '../src/views/ledger/lines'
import { checkPart } from '../src/views/partPaySheet'

const bill = (amountPaid: string, extra: Partial<Line> = {}) => ({
  type: 'Rent', amount: '1000.00', status: Number(amountPaid) > 0 ? 'partial' : 'pending', positive: false,
  edit: { table: 'expense', id: 'a', amountPaid }, draft: emptyDraft('Rent'), ...extra,
}) as Line

describe('a bill paid in part', () => {
  it('has only the rest left to pay', () => {
    expect(leftOn(bill('400.10'))).toBe(59990n)
    expect(leftAfterPart(bill('400.10'))).toBe('599.90')
    expect(pendingDues([bill('400.00'), bill('0')])).toBe(1600)
    expect(leftAfterPart(bill('0'))).toBe('')
    expect(leftAfterPart(bill('1000.00', { status: 'paid' }))).toBe('')
  })

  it('counts what the other person in Family put towards it', () => {
    expect(leftOn(bill('0', { settled: '250.00' }))).toBe(75000n)
  })

  it('can be paid further until nothing is left, and only from its own entry', () => {
    expect(canPayPart(bill('0'))).toBe(true)
    expect(canPayPart(bill('400.00', { status: 'overdue' }))).toBe(true)
    expect(canPayPart(bill('1000.00', { status: 'paid' }))).toBe(false)
    expect(canPayPart(bill('0', { edit: null }))).toBe(false)
    expect(canPayPart(bill('0', { type: 'Card expense', draft: { ...emptyDraft('Card expense'), paymentMethod: 'credit_card' } }))).toBe(false)
  })
})

describe('checking a part payment', () => {
  const check = (patch: object, left = 60000n) => checkPart({ amount: '400', paymentDate: '2027-01-01', accountId: 'bank', ...patch }, left, '2027-01-01')
  it('takes any amount up to what is left', () => {
    expect(check({})).toEqual({ amount: '400.00' })
    expect(check({ amount: '600' })).toEqual({ amount: '600.00' })
    expect(check({ amount: '600.01' })).toEqual({ error: 'This is more than what is left to pay.' })
  })
  it('asks for an amount, a day that has come, and an account', () => {
    for (const amount of ['', '0', '-5', 'abc']) expect(check({ amount })).toEqual({ error: 'Enter the amount you paid.' })
    expect(check({ paymentDate: '' })).toHaveProperty('error')
    expect(check({ paymentDate: '2027-01-02' })).toEqual({ error: 'The payment date cannot be in the future.' })
    expect(check({ accountId: '' })).toHaveProperty('error')
  })
})
