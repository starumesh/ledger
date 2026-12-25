import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ENTRY_KINDS, emptyDraft, validateEntry, visibleFields } from '../src/domain/ledger'

describe('entry kinds', () => {
  it('offers everyday kinds and does not require a separate description', () => {
    for (const kind of ['Rent', 'Electricity', 'Groceries', 'Fuel', 'Salary', 'Card expense', 'Card bill payment', 'Loan EMI', 'Income', 'Receivable', 'Repayment received', 'Refund']) {
      expect(ENTRY_KINDS).toContain(kind)
    }
    const rent = emptyDraft('Electricity', '2026-12-18')
    rent.amount = '1800'
    expect(validateEntry(rent)).toEqual([])
    expect(visibleFields('Electricity', 'pending')).not.toContain('description')
    const missing = emptyDraft('Rent', '2026-12-18')
    expect(validateEntry(missing)).toContain('Enter an amount.')
  })

  it('shows only the fields that belong to card and loan entries', () => {
    expect(visibleFields('Card expense', 'pending')).not.toContain('loan')
    expect(visibleFields('Loan EMI', 'pending')).not.toContain('billDate')
  })

  it('does not insert a ledger_kind column the applied schema does not have', () => {
    const source = readFileSync('src/services/repository.ts', 'utf8')
    expect(source).not.toContain('ledger_kind:')
    expect(source).not.toContain('total_due, reference')
  })
})
