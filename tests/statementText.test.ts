import { describe, expect, it } from 'vitest'
import { readAccountStatement, readAmount, readCardStatement, readDate, readLoanStatement, toLines, type TextLine } from '../src/domain/statementText'

/** Each string is one line. A bar starts a new cell, and its position on the line is its column. */
const page = (...rows: string[]): TextLine[] => rows.map((row) => {
  let x = 0
  return row.split('|').map((part) => {
    const start = x + (part.length - part.trimStart().length)
    x += part.length + 1
    return { text: part.trim(), x: start, right: start + part.trim().length }
  }).filter((cell) => cell.text)
})

describe('reading single values', () => {
  it('reads dates day first and rejects impossible ones', () => {
    for (const text of ['05/01/2027', '5-Jan-27', '05 January, 2027', 'Jan 05, 2027', "5th Jan' 2027", '2027-01-05', '05.01.2027']) expect(readDate(text)).toBe('2027-01-05')
    for (const text of ['31/02/2027', '13/13/2027', '05 Foo 2027', '1234']) expect(readDate(text)).toBe('')
  })

  it('reads Indian amounts and rejects refunds and words', () => {
    expect(['₹ 1,23,456.70', 'Rs. 12,345', 'INR 500.5', 'C12,345.00', '12345.00 Dr', '`99.00'].map(readAmount)).toEqual(['123456.70', '12345.00', '500.50', '12345.00', '12345.00', '99.00'])
    expect(['1,200.00 Cr', 'Nil', '05/01/2027', 'XX1234', '-500'].map(readAmount)).toEqual(['', '', '', '', ''])
  })
})

describe('card statements', () => {
  it('reads values beside their labels', () => {
    expect(readCardStatement(page('Statement Date: 18/12/2026', 'Payment Due Date | 05/01/2027', 'Total Amount Due | ₹ | 25,000.00', 'Minimum Amount Due | 1,250.00', 'Total Outstanding : Rs. 31,400.50')))
      .toEqual({ amountDue: '25000.00', dueDate: '2027-01-05', statementDate: '2026-12-18', outstanding: '31400.50' })
  })

  it('reads values printed under their labels', () => {
    expect(readCardStatement(page(
      'Payment Due Date | Total Dues       | Minimum Amount Due',
      '05 Jan 2027      | 25,000.00        | 1,250.00         ',
    ))).toMatchObject({ amountDue: '25000.00', dueDate: '2027-01-05' })
  })

  it('leaves out figures that are missing, conflicting, refunds or only mentioned in a sentence', () => {
    expect(readCardStatement(page('Minimum Amount Due | 1,250.00')).amountDue).toBe('')
    expect(readCardStatement(page('Total Amount Due | 25,000.00', 'Total Amount Due | 26,000.00')).amountDue).toBe('')
    expect(readCardStatement(page('Total Amount Due | 1,200.00 Cr', '', 'Offers | 500.00')).amountDue).toBe('')
    expect(readCardStatement(page('Total Amount Due is charged at 3.5% when unpaid | 10,000.00')).amountDue).toBe('')
  })
})

describe('loan statements', () => {
  it('reads the terms that are left', () => {
    expect(readLoanStatement(page('EMI Amount (Rs.) | 13,500.00', 'EMI Start Date | 07/10/2026', 'Next EMI Due Date | 07/01/2027', 'Principal Outstanding | 4,39,500.00', 'Balance Tenure (Months) | 33')))
      .toMatchObject({ emi: '13500.00', dueDate: '2027-01-07', outstanding: '439500.00', monthsLeft: '33' })
  })
})

describe('account statements', () => {
  it('uses printed totals and the month', () => {
    expect(readAccountStatement(page('Statement Period : 01/12/2026 to 31/12/2026', 'Total Withdrawals | 50,000.00', 'Total Deposits | 1,28,000.00')))
      .toEqual({ month: '2026-12', spent: '50000.00', received: '128000.00', severalMonths: false })
  })

  it('reads a summary row only when it adds up', () => {
    const summary = (closing: string) => page('Opening Balance | Dr Count | Debits    | Credits     | Closing Bal', `1,000.00        | 3        | 500.00    | 2,000.00    | ${closing}`)
    expect(readAccountStatement(summary('2,500.00'))).toMatchObject({ spent: '500.00', received: '2000.00' })
    expect(readAccountStatement(summary('2,600.00'))).toMatchObject({ spent: '', received: '' })
  })

  it('adds transactions up only when the balance proves each one', () => {
    const table = (last: string) => page('Opening Balance | 1,000.00', 'Date | Details | Withdrawals | Deposits | Balance', '02/12/2026 | Shop | 300.00 | | 700.00', '05/12/2026 | Salary | | 2,000.00 | 2,700.00', `09/12/2026 | Rent | 500.00 | | ${last}`)
    expect(readAccountStatement(table('2,200.00'))).toMatchObject({ spent: '800.00', received: '2000.00' })
    expect(readAccountStatement(table('2,100.00'))).toMatchObject({ spent: '', received: '' })
  })

  it('does not pick a month for a statement that covers several', () => {
    expect(readAccountStatement(page('From 01-Oct-2026 To 31-Dec-2026', 'Total Debits | 10.00', 'Total Credits | 20.00'))).toMatchObject({ month: '', severalMonths: true })
  })
})

describe('page layout', () => {
  it('joins close pieces and splits wide gaps', () => {
    const lines = toLines([
      { text: '25,000.00', x: 200, y: 700.5, width: 50, size: 10 },
      { text: 'Total', x: 20, y: 700, width: 24, size: 10 },
      { text: 'Due', x: 47, y: 700, width: 18, size: 10 },
      { text: 'Next line', x: 20, y: 680, width: 40, size: 10 },
    ])
    expect(lines.map((line) => line.map((cell) => cell.text))).toEqual([['Total Due', '25,000.00'], ['Next line']])
  })
})
