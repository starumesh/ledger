import { describe, expect, it } from 'vitest'
import { EXPORT_COLUMNS, INVESTMENT_COLUMNS, POT_COLUMNS, exportRange, exportRows, investmentRows, potRows, toCsv, type ExportSource } from '../src/domain/exportData'

const TODAY = '2026-12-26'
const ALL = { start: '', end: '' }

const expense = (patch: Partial<ExportSource['expenses'][number]>): ExportSource['expenses'][number] => ({
  id: 'e1', name: 'Rent', categoryId: null, categoryName: 'Rent', accountId: 'a1', cardId: null, personName: null, amount: '32000.00', amountPaid: '0.00', paymentMethod: 'bank',
  billingDate: '2026-12-03', dueDate: '2026-12-05', paymentDate: null, notes: null, status: 'pending', createdAt: '', updatedAt: '', ledgerKind: null, recurringRuleId: null, ...patch,
})
const emi = (patch: Partial<ExportSource['installments'][number]>): ExportSource['installments'][number] => ({
  id: 'i1', loanId: 'l1', loanName: 'Car loan', lender: 'Bank', installmentNumber: 1, dueDate: '2026-12-07', openingPrincipal: '0', principalComponent: '0', interestComponent: '0',
  emiAmount: '13500.00', closingPrincipal: '0', amountPaid: '0', paymentDate: null, status: 'upcoming', isOverdue: false, ...patch,
})
const source = (patch: Partial<ExportSource>): ExportSource => ({
  expenses: [], income: [], installments: [], receivables: [], repayments: [], statements: [], cardPayments: [], uploads: [], movements: [], transfers: [],
  accounts: [{ id: 'a1', name: 'Salary account', openingOn: '2026-01-01' }], cards: [{ id: 'c1', name: 'Travel card' }], ...patch,
})

describe('export period', () => {
  it('uses the April to March financial year', () => {
    expect(exportRange('this-year', TODAY)).toEqual({ start: '2026-04-01', end: '2027-03-31' })
    expect(exportRange('this-year', '2027-03-31')).toEqual({ start: '2026-04-01', end: '2027-03-31' })
    expect(exportRange('last-year', '2027-04-01')).toEqual({ start: '2026-04-01', end: '2027-03-31' })
  })

  it('steps back over a year end', () => {
    expect(exportRange('last-month', '2027-01-15')).toEqual({ start: '2026-12-01', end: '2026-12-31' })
    expect(exportRange('this-month', '2028-02-10')).toEqual({ start: '2028-02-01', end: '2028-02-29' })
  })
})

describe('export rows', () => {
  it('names who an expense was for', () => {
    const rows = exportRows(source({ expenses: [expense({}), expense({ id: 'e2' })], tags: new Map([['e2', 'Child']]) }), ALL, TODAY)
    expect(rows.map((row) => row.Tag)).toEqual(['', 'Child'])
  })

  it('keeps card purchases apart from cash and dates them by purchase', () => {
    const rows = exportRows(source({
      expenses: [expense({ id: 'p1', name: 'Card expense', accountId: null, cardId: 'c1', amount: '1000.00', paymentMethod: 'credit_card', purchaseDate: '2026-11-20', billingDate: '2026-12-10', dueDate: '2026-12-28', status: 'overdue' })],
      statements: [{ id: 's1', cardId: 'c1', statementDate: '2026-12-12', dueDate: '2026-12-12' }],
      cardPayments: [{ statementId: 's1', accountId: 'a1', amount: '400', paymentDate: '2026-12-12' }],
    }), ALL, TODAY)
    expect(rows.map((row) => [row.Date, row.Type, row.Money, row.Amount, row['Amount settled'], row['Card / Loan'], row.Account])).toEqual([
      ['2026-11-20', 'Card expense', 'On card', '1000.00', '400.00', 'Travel card', ''],
      ['2026-12-12', 'Card bill payment', 'Out', '400.00', '400.00', 'Travel card', 'Salary account'],
    ])
  })

  it('keeps a card purchase that waits to be confirmed off its bill', () => {
    const buy = (id: string) => expense({ id, name: 'Card expense', accountId: null, cardId: 'c1', amount: '100.00', paymentMethod: 'credit_card', purchaseDate: '2026-12-02', billingDate: '2026-12-10', dueDate: '2026-12-28' })
    const rows = exportRows(source({
      expenses: [buy('waits'), buy('done')], waiting: new Set(['waits']),
      uploads: [{ kind: 'card', id: 'u', cardId: 'c1', month: '2026-12-01', statementDate: '2026-12-10', dueDate: '2026-12-28', amountDue: '150.00', outstanding: null, updatedAt: '' }],
      statements: [{ id: 's1', cardId: 'c1', statementDate: '2026-12-12', dueDate: '2026-12-12' }], cardPayments: [{ statementId: 's1', accountId: 'a1', amount: '150', paymentDate: '2026-12-12' }],
    }), ALL, TODAY)
    expect(rows.map((row) => [row.Type, row.Amount, row['Amount settled'], row.Status])).toEqual(expect.arrayContaining([['Card expense', '100.00', '0.00', 'to confirm'], ['Card expense', '100.00', '100.00', 'paid'], ['Card statement, not itemised', '50.00', '50.00', 'paid']]))
  })

  it('includes both ends of the period and nothing outside it', () => {
    const dates = ['2026-11-30', '2026-12-01', '2026-12-31', '2027-01-01']
    const rows = exportRows(source({ expenses: dates.map((date) => expense({ id: date, billingDate: date })) }), exportRange('this-month', TODAY), TODAY)
    expect(rows.map((row) => row.Date)).toEqual(['2026-12-01', '2026-12-31'])
  })

  it('adds what an uploaded statement shows beyond the entries', () => {
    const rows = exportRows(source({
      uploads: [
        { kind: 'card', id: 'u1', cardId: 'c1', month: '2027-01-01', statementDate: '2026-12-18', dueDate: '2027-01-05', amountDue: '900.00', outstanding: null, updatedAt: '' },
        { kind: 'account', id: 'u2', accountId: 'a1', month: '2026-11-01', spent: '500.00', received: '0.00', updatedAt: '' },
      ],
    }), ALL, TODAY)
    expect(rows.map((row) => [row.Date, row.Money, row.Amount, row.Status])).toEqual([['2026-11-30', 'Out', '500.00', 'recorded'], ['2026-12-18', 'On card', '900.00', 'pending']])
  })

  it('takes off what entries add beyond the amount entered for the bill', () => {
    const rows = exportRows(source({
      expenses: ['600.00', '500.00'].map((amount, i) => expense({ id: `p${i}`, accountId: null, cardId: 'c1', amount, paymentMethod: 'credit_card', purchaseDate: '2026-12-01', billingDate: '2026-12-18', dueDate: '2027-01-05' })),
      uploads: [{ kind: 'card', id: 'u1', cardId: 'c1', month: '2027-01-01', statementDate: '2026-12-18', dueDate: '2027-01-05', amountDue: '900.00', outstanding: null, updatedAt: '' }],
    }), ALL, TODAY)
    expect(rows.map((row) => [row.Type, row.Amount, row['Amount settled'], row.Status])).toEqual([['Card expense', '600.00', '0.00', 'pending'], ['Card expense', '500.00', '0.00', 'pending'], ['Card bill, less than its entries', '-200.00', '0.00', 'pending']])
  })

  it('lists a transfer as neither money in nor out', () => {
    const rows = exportRows(source({ transfers: [{ id: 't', from: 'a1', to: 'a1', amount: '200.00', movedOn: '2026-12-05', notes: 'Top-up', updatedAt: '' }] }), ALL, TODAY)
    expect(rows.map((row) => [row.Type, row.Money, row.Amount, row.Account, row.Notes])).toEqual([['Transfer', 'Between accounts', '200.00', 'Salary account to Salary account', 'Top-up']])
  })

  it('leaves out later EMIs that are still unpaid', () => {
    const rows = exportRows(source({ installments: [emi({}), emi({ id: 'i2', dueDate: '2027-01-07' }), emi({ id: 'i3', dueDate: '2027-02-07', amountPaid: '13500.00' })] }), ALL, TODAY)
    expect(rows.map((row) => row.Date)).toEqual(['2026-12-07', '2027-02-07'])
  })
})

describe('export file', () => {
  it('quotes text and stops notes from running as formulas', () => {
    const [row] = exportRows(source({ expenses: [expense({ notes: '=1+1, "two"' })] }), ALL, TODAY)
    const csv = toCsv([row], EXPORT_COLUMNS)
    expect(csv.startsWith(`\uFEFF${EXPORT_COLUMNS.join(',')}\r\n`)).toBe(true)
    expect(csv).toContain(`"'=1+1, ""two"""`)
    expect(csv).toContain(',32000.00,')
  })
})

describe('investments and savings pots', () => {
  const investment = { id: 'fund', kind: 'other' as const, section: 'Gold', name: '=Coins', institution: 'Locker', invested: '1000.00', currentValue: '1200.00', valuedOn: '2026-12-01', valuedAt: '', units: '12.5', annualRate: '', monthlyAmount: '', startedOn: '', maturesOn: '', maturityAmount: '', notes: '', enabled: true }
  const holdings = [
    { investment, figures: { invested: 150000n, value: 170000n, valued: true, since: 50000n } },
    { investment: { ...investment, id: 'old', name: 'Old', currentValue: null, enabled: false }, figures: { invested: 90000n, value: 90000n, valued: false, since: 0n } },
  ]
  const book = {
    pots: [{ id: 'trip', name: 'Trip', icon: 'plane' as const, target: '5000.00', targetDate: '2027-03-31', status: 'saving' as const, keepSaving: false, createdOn: '2026-10-01', endedOn: '' }],
    moves: [{ id: 'm', potId: 'trip', kind: 'in' as const, accountId: 'bank', amount: '800.00', otherPotId: null, investmentName: '', on: '2026-11-01' }],
    links: new Map([['fund', 'trip'], ['old', 'trip']]),
  }

  it('lists what each investment stands at today', () => {
    const rows = investmentRows(holdings, book)
    expect(rows[0]).toMatchObject({ Kind: 'Gold', Status: 'open', Invested: '1500.00', 'Current value': '1700.00', 'Gain or loss': '200.00', 'Savings pot': 'Trip' })
    expect(rows[1]).toMatchObject({ Status: 'closed', Invested: '900.00', 'Current value': '', 'Gain or loss': '' })
    expect(toCsv(rows, INVESTMENT_COLUMNS).split('\r\n')[1]).toMatch(/^'=Coins,Gold,Locker,open,1500\.00/)
  })

  it('lists what each pot holds, without closed investments', () => {
    const rows = potRows(book, holdings, [{ id: 'bank', name: 'Bank' }])
    expect(rows[0]).toMatchObject({ Saved: '2500.00', 'Left to save': '2500.00', 'Set aside in accounts': 'Bank 800.00', Investments: '=Coins 1700.00' })
    expect(toCsv([], POT_COLUMNS)).toContain('Left to save')
  })
})
