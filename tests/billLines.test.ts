import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withCardStatements, type StatementUpload } from '../src/domain/statements'
import type { LedgerData } from '../src/services/screens'
import { buildLines, deleteNote } from '../src/views/ledger/lines'

beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-20T10:00:00Z') }) })
afterEach(() => vi.useRealTimers())

const expense = (id: string, amount: string, createdAt = '2026-12-01T10:00:00Z') => ({ createdAt, id, name: 'Card expense', categoryName: 'Card expense', accountId: null, cardId: 'c1', amount, amountPaid: '0', paymentMethod: 'credit_card', purchaseDate: '2026-12-02', billingDate: '2026-12-14', dueDate: '2026-12-28', paymentDate: null, notes: null, status: 'pending', updatedAt: '' })
const entered = (amountDue: string, statementDate = '2026-12-14'): StatementUpload => ({ kind: 'card', id: 'u1', cardId: 'c1', month: '2026-12-01', statementDate, dueDate: '2026-12-28', amountDue, outstanding: null, updatedAt: '' })

function lines(expenses: ReturnType<typeof expense>[], uploads: StatementUpload[], cardPayments: { cardId: string; amount: string; paymentDate: string }[] = []) {
  const data = { expenses, purchases: expenses, uploads, cardPayments, billPayments: [], income: [], emis: [], receivables: [], cards: [{ id: 'c1', name: 'Coral' }], loans: [], accounts: [], marks: null, addedBy: new Map() } as unknown as LedgerData
  const all = buildLines('2026-12-01', data, withCardStatements(data.purchases, uploads))
  const notes = (line?: typeof all[number]) => line && deleteNote(line, (value) => `Rs ${value}`)
  return { bill: all.find((line) => line.type === 'Card bill due'), records: all.filter((line) => line.type === 'Card expense'), notes }
}

it('says that a bill is added up from entries, and that deleting one lowers it', () => {
  const { bill, records, notes } = lines([expense('a', '8000.00')], [])
  expect(bill).toMatchObject({ amount: '8000.00', description: 'Added up from your entries, bill dated 14 Dec' })
  expect(notes(records[0])).toBe('This also takes Rs 8000.00 off the card bill.')
})

it('says that a bill was entered, with or without entries, and that deleting an entry leaves it alone', () => {
  expect(lines([], [entered('25000.00')]).bill).toMatchObject({ amount: '25000.00', who: 'Coral', description: 'Entered by you, bill dated 14 Dec' })
  const { bill, records, notes } = lines([expense('a', '8000.00')], [entered('25000.00')])
  expect(notes(records[0])).toBe('The card bill stays at Rs 25000.00.')
  expect(notes(bill)).toBe('This removes the amount you entered. The bill goes back to Rs 8000.00, added up from your entries.')
  expect(notes(lines([], [entered('25000.00')]).bill)).toBe('This removes the amount you entered. No bill is left for this month.')
})

it('calls it outstanding until the bill date', () => {
  expect(lines([], [entered('900.00', '2026-12-22')]).bill?.description).toBe('Outstanding entered by you, bill dated 22 Dec')
})

it('is added up again once entries raised the outstanding amount, and those come off when deleted', () => {
  const upload = { ...entered('28000.00', '2026-12-22'), enteredAmount: '25000.00', enteredAt: '2026-12-05T10:00:00Z' } as StatementUpload
  const { bill, records, notes } = lines([expense('a', '8000.00'), expense('b', '3000.00', '2026-12-06T10:00:00Z'), expense('c', '10.00', '2026-12-22T10:00:00Z')], [upload])
  expect(bill).toMatchObject({ amount: '28000.00', description: 'Added up from your outstanding amount and entries, bill dated 22 Dec', figures: [{ label: 'You entered', amount: '25000.00' }] })
  expect(records.map(notes)).toEqual(['The card bill stays at Rs 28000.00.', 'This also takes Rs 3000.00 off the card bill.', 'The card bill stays at Rs 28000.00.'])
})

it('shows no entry as paid while the bill that was entered is still unpaid', () => {
  const both = [expense('a', '8000.00'), expense('b', '5000.00')]
  expect(lines(both, [entered('6000.00')]).records.map((line) => line.status)).toEqual(['pending', 'pending'])
  expect(lines(both, [entered('6000.00')], [{ cardId: 'c1', amount: '6000.00', paymentDate: '2026-12-16' }]).records.map((line) => line.status)).toEqual(['paid', 'paid'])
})
