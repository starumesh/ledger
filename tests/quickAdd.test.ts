import { describe, expect, it } from 'vitest'
import { visibleFields } from '../src/domain/ledger'
import { parseQuickAdd, type QuickContext } from '../src/domain/quickAdd'

const base: QuickContext = {
  ledgerMonth: '2026-12-01',
  today: '2026-12-18',
  cards: [{ name: 'HDFC Regalia' }],
  loans: [{ name: 'Home loan', lender: 'SBI' }],
  people: ['Rahul'],
}

describe('quick add', () => {
  it('parses an expense with a due date in the ledger month', () => {
    const draft = parseQuickAdd('Electricity 1800 due 25 Dec', base)
    expect(draft.type).toBe('Expense')
    expect(draft.description).toBe('Electricity')
    expect(draft.amount).toBe('1800.00')
    expect(draft.dueDate).toBe('2026-12-25')
  })

  it('parses received salary as income', () => {
    const draft = parseQuickAdd('Salary 85000 received 1 Dec', base)
    expect(draft.type).toBe('Income')
    expect(draft.description).toBe('Salary')
    expect(draft.amount).toBe('85000.00')
    expect(draft.status).toBe('received')
    expect(draft.date).toBe('2026-12-01')
  })

  it('matches a card and keeps bill and due dates apart', () => {
    const draft = parseQuickAdd('HDFC card 4200 bill 5 Dec due 25 Dec', base)
    expect(draft.type).toBe('Card Expense')
    expect(draft.card).toBe('HDFC Regalia')
    expect(draft.amount).toBe('4200.00')
    expect(draft.billDate).toBe('2026-12-05')
    expect(draft.dueDate).toBe('2026-12-25')
    expect(visibleFields(draft.type, draft.status)).not.toContain('loan')
  })

  it('does not invent a card that is not in the list', () => {
    const draft = parseQuickAdd('HDFC card 4200 bill 5 Dec due 25 Dec', { ...base, cards: [] })
    expect(draft.type).toBe('Card Expense')
    expect(draft.card).toBe('')
  })

  it('matches a loan emi and a day-only due date', () => {
    const draft = parseQuickAdd('Home loan EMI 25000 due 5', { ...base, today: '2026-12-01' })
    expect(draft.type).toBe('Loan EMI')
    expect(draft.loan).toBe('Home loan')
    expect(draft.amount).toBe('25000.00')
    expect(draft.dueDate).toBe('2026-12-05')
    expect(visibleFields(draft.type, draft.status)).not.toContain('billDate')
  })

  it('suggests a repayment without turning an unknown person into a receivable', () => {
    const matched = parseQuickAdd('Rahul repaid 5000', base)
    expect(matched.type).toBe('Repayment Received')
    expect(matched.person).toBe('Rahul')
    expect(matched.amount).toBe('5000.00')
    const unknown = parseQuickAdd('Rahul repaid 5000', { ...base, people: [] })
    expect(unknown.type).toBe('Repayment Received')
    expect(unknown.person).toBe('')
    expect(unknown.type).not.toBe('Receivable')
  })

  it('accepts rupee marks, commas, and a k suffix', () => {
    expect(parseQuickAdd('Tea ₹1,800', base).amount).toBe('1800.00')
    expect(parseQuickAdd('Tea 1.8k', base).amount).toBe('1800.00')
  })

  it('moves a past day-month into the next year and clamps day 31', () => {
    const past = parseQuickAdd('Rent 1000 due 25 Dec', { ...base, today: '2026-12-28' })
    expect(past.dueDate).toBe('2027-12-25')
    const feb = parseQuickAdd('Rent 1000 due 31', { ...base, ledgerMonth: '2024-02-01', today: '2024-02-01' })
    expect(feb.dueDate).toBe('2024-02-29')
    const plain = parseQuickAdd('Rent 1000 due 31', { ...base, ledgerMonth: '2023-02-01', today: '2023-02-01' })
    expect(plain.dueDate).toBe('2023-02-28')
  })

  it('leaves amount or date blank instead of guessing', () => {
    const noAmount = parseQuickAdd('Electricity due 25 Dec', base)
    expect(noAmount.amount).toBe('')
    expect(noAmount.dueDate).toBe('2026-12-25')
    const noDate = parseQuickAdd('Electricity 1800', base)
    expect(noDate.amount).toBe('1800.00')
    expect(noDate.date).toBe('')
    const only = parseQuickAdd('Electricity', base)
    expect(only.type).toBe('Expense')
    expect(only.description).toBe('Electricity')
    expect(only.amount).toBe('')
    expect(only.date).toBe('')
  })
})
