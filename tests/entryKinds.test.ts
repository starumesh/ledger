import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ENTRY_KINDS, defaultStatus, emptyDraft, entryOptions, resolveType, validateEntry, visibleFields } from '../src/domain/ledger'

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
    const source = readdirSync('src/services/data').map((file) => readFileSync(`src/services/data/${file}`, 'utf8')).join('\n')
    expect(source).not.toContain('ledger_kind:')
    expect(source).not.toContain('total_due, reference')
  })
})

describe('categories from Settings', () => {
  const category = (name: string, kind: 'income' | 'expense', extra = {}) => ({ name, kind, enabled: true, isSystem: false, ...extra })

  it('lists added categories first, without repeating built-in types', () => {
    const options = entryOptions([category('Pet care', 'expense'), category('Tuition', 'income'), category('rent', 'expense'), category('Freelance', 'income', { isSystem: true })])
    expect(options.slice(0, 2)).toEqual([{ name: 'Pet care', flow: 'expense' }, { name: 'Tuition', flow: 'income' }])
    expect(options.filter((option) => option.name.toLowerCase() === 'rent')).toHaveLength(1)
    expect(options.at(-1)).toEqual({ name: 'Freelance', flow: 'income' })
  })

  it('leaves out categories turned off in Settings', () => {
    const names = entryOptions([category('Pet care', 'expense', { enabled: false }), category('Water', 'expense', { enabled: false, isSystem: true })]).map((option) => option.name)
    expect(names).not.toContain('Pet care')
    expect(names).not.toContain('Water')
    expect(names).toContain('Card expense')
  })

  it('treats an income category as income and an expense category as an expense', () => {
    expect(resolveType('Tuition', 'income')).toBe('Income')
    expect(resolveType('Refund', 'income')).toBe('Refund')
    expect(resolveType('Pet care', 'expense')).toBe('Expense')
    expect(resolveType('Card expense')).toBe('Card Expense')
    expect(defaultStatus('Tuition', 'income')).toBe('expected')
    expect(visibleFields('Pet care', 'pending', 'expense')).toContain('person')
  })
})
