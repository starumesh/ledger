import { describe, expect, it } from 'vitest'
import {
  allocatePayment,
  buildSchedule,
  calendarQuarterRange,
  financialQuarterRange,
  indianFinancialYearRange,
  indianFinancialYearStart,
  projectionClosing,
} from '../src/domain/money'
import { planImport, readLegacyBundle } from '../src/domain/importPlan'

describe('amortization', () => {
  it('reduces principal to zero and keeps unpaid EMI above principal when interest remains', () => {
    const rows = buildSchedule({ principal: '12000.00', annualRatePct: '12.00', emi: '1066.19', months: 12, firstDue: '2024-06-05' })
    const principal = rows.reduce((sum, row) => sum + Number(row.principal), 0)
    const unpaid = rows.reduce((sum, row) => sum + Number(row.emi), 0)
    expect(principal).toBeCloseTo(12000, 2)
    expect(rows[0].interest).toBe('120.00')
    expect(unpaid).toBeGreaterThan(12000)
    expect(rows.at(-1)?.closing).toBe('0.00')
  })

  it('allocates an interest-only partial payment without reducing principal', () => {
    const split = allocatePayment('120.00', '0.00', '120.00')
    expect(split).toEqual({ interest: '120.00', principal: '0.00' })
    const next = allocatePayment('120.00', '120.00', '50.00')
    expect(next).toEqual({ interest: '0.00', principal: '50.00' })
  })
})

describe('projection boundaries', () => {
  it('does not subtract outstanding principal from the closing formula', () => {
    const lines = {
      opening: '100000.00',
      income: '20000.00',
      cashExpenses: '2000.00',
      lateExpenses: '0.00',
      emis: '100.00',
      lateEmis: '0.00',
      cardDues: '5000.00',
      lateCard: '0.00',
      lending: '4000.00',
      repayments: '4000.00',
    }
    expect(projectionClosing(lines)).toBe('112900.00')
    const withLateBill = { ...lines, opening: '112400.00', income: '0.00', cashExpenses: '0.00', lateExpenses: '2000.00', emis: '100.00', cardDues: '0.00', lending: '0.00', repayments: '0.00' }
    expect(projectionClosing(withLateBill)).toBe('110300.00')
  })
})

describe('Indian financial year', () => {
  it('puts January in the financial year that started the previous April', () => {
    expect(indianFinancialYearStart('2027-01-15')).toBe(2026)
    expect(indianFinancialYearRange(2026)).toEqual({ start: '2026-04-01', end: '2027-03-31' })
    expect(financialQuarterRange(2026, 4)).toEqual({ start: '2027-01-01', end: '2027-03-31' })
    expect(calendarQuarterRange(2027, 1)).toEqual({ start: '2027-01-01', end: '2027-03-31' })
  })
})

describe('legacy import', () => {
  it('skips duplicate expenses and ignores an empty browser payload', () => {
    expect(readLegacyBundle(null)).toBeNull()
    const bundle = readLegacyBundle({
      accounts: [{ name: 'Cash', kind: 'cash', openingBalance: '0.00', openingOn: '2024-01-01' }],
      expenses: [
        { name: 'Milk', amount: '40.00', dueDate: '2024-01-02', paymentMethod: 'cash', accountName: 'Cash' },
        { name: 'Milk', amount: '40.00', dueDate: '2024-01-02', paymentMethod: 'cash', accountName: 'Cash' },
      ],
    })
    expect(bundle?.expenses).toHaveLength(2)
    const plan = planImport(['expense|milk|40.00|2024-01-02'], bundle!.expenses.map((row) => ({ key: `expense|${row.name.toLowerCase()}|${row.amount}|${row.dueDate}` })))
    expect(plan.insert).toHaveLength(0)
    expect(plan.skipped).toBe(2)
  })
})
