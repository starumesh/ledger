import { describe, expect, it } from 'vitest'
import { entryRows, optionGroups } from '../src/domain/entryLayout'
import { ENTRY_KINDS, entryOptions, visibleFields } from '../src/domain/ledger'

const rowsOf = (type: string, status: string, flow: '' | 'income' | 'expense' = '') => entryRows(visibleFields(type, status, flow).filter((field) => field !== 'paymentMethod' && field !== 'statementRef'))

describe('entryRows', () => {
  it('puts the account and the person side by side, and lets a field on its own fill the row', () => {
    expect(rowsOf('Rent', 'pending')).toEqual([['amount', 'notes'], ['account', 'person'], ['date', 'dueDate'], ['status']])
    expect(rowsOf('Rent', 'paid')).toEqual([['amount', 'notes'], ['account', 'person'], ['date', 'dueDate'], ['status', 'actualDate']])
    expect(rowsOf('Card expense', 'pending')).toEqual([['amount', 'notes'], ['card', 'person'], ['date', 'category'], ['billDate', 'dueDate'], ['status']])
    expect(rowsOf('Loan EMI', 'pending')).toEqual([['amount'], ['loan', 'account'], ['date']])
    expect(rowsOf('Transfer', 'pending')).toEqual([['amount', 'notes'], ['account', 'toAccount'], ['date']])
  })

  it('keeps the dates together when there is nobody to put beside the account', () => {
    expect(rowsOf('Mutual fund / SIP', 'paid', 'expense')).toEqual([['amount', 'notes'], ['investment'], ['account'], ['date', 'dueDate'], ['status', 'actualDate']])
    expect(rowsOf('Repayment received', 'received')).toEqual([['amount', 'notes'], ['receivable'], ['date', 'status']])
  })

  it('shows every field once for every type and status', () => {
    for (const type of [...ENTRY_KINDS, 'Pet care']) for (const status of ['pending', 'paid', 'received', 'expected']) {
      const fields = visibleFields(type, status)
      expect(entryRows(fields).flat().sort()).toEqual([...fields].sort())
    }
  })
})

describe('optionGroups', () => {
  it('sorts every type into one group, with the person’s own first', () => {
    const options = entryOptions([{ name: 'Pet care', kind: 'expense', enabled: true, isSystem: false }, { name: 'Side job', kind: 'income', enabled: true, isSystem: false }])
    const groups = optionGroups(options)
    expect(groups.map((group) => group.name)).toEqual(['Spending', 'Income', 'Cards and loans', 'Investments', 'Lending and transfers'])
    expect(groups.flatMap((group) => group.options)).toHaveLength(options.length)
    expect(groups[0].options[0].name).toBe('Pet care')
    expect(groups[1].options.map((option) => option.name)).toEqual(['Side job', 'Salary', 'Income', 'Refund'])
    expect(groups[2].options.map((option) => option.name)).toEqual(['Card expense', 'Card bill payment', 'Loan EMI'])
  })
})
