import { describe, expect, it } from 'vitest'
import { addableDays, familyBills, familyEntries, familyPaid, familyPaidByType, type FamilyItem } from '../src/domain/family'

const base = { name: 'Item', mine: true, open: true, balance: null, balanceOn: '2027-02-28', canAdd: false, addFrom: null, addTo: '2027-02-20', fromPartner: [] }
const entry = { id: 'p1', type: 'Food', note: '', amount: '100.00', on: '2027-02-03', income: false, covered: false, addedBy: '', removable: false, removeId: null }
const account = (entries: Partial<typeof entry>[], extra = {}): FamilyItem => ({ ...base, share: 'bank', kind: 'account', entries: entries.map((item) => ({ ...entry, ...item })), ...extra })
const purchase = { id: 'e1', type: 'Shoes', note: '', amount: '300.00', purchaseDate: '2027-02-05', billingDate: '2027-02-10', dueDate: '2027-02-28', waiting: false, addedBy: '', removable: false }
const card = (extra = {}): FamilyItem => ({ ...base, share: 'card', name: 'Visa', kind: 'card', dueDate: '2027-02-28', billHidden: false, purchases: [purchase], payments: [], statements: [], ...extra })
const rent = (extra = {}): FamilyItem => ({ ...base, share: 'rent', name: 'Rent', kind: 'bill', type: 'Rent', dues: [{ id: 'd1', dueDate: '2027-02-05', amount: '1000.00', paid: '0.00', settled: false }], payments: [], ...extra })
const helped = [{ id: 'f1', amount: '400.00', on: '2027-02-04', note: '' }]

describe('shared bills to pay', () => {
  it('lists what is left, less what the other person paid, soonest first', () => {
    expect(familyBills([card(), rent({ fromPartner: helped })], '2027-02').map((bill) => [bill.name, bill.dueDate, bill.amount])).toEqual([['Rent', '2027-02-05', '600.00'], ['Visa bill', '2027-02-28', '300.00']])
    expect(familyBills([rent({ fromPartner: [{ ...helped[0], amount: '1000.00' }] })], '2027-02')).toEqual([])
  })

  it('takes card payments and uploaded bills into account', () => {
    expect(familyBills([card({ payments: [{ amount: '300.00', on: '2027-02-12' }] })], '2027-02')).toEqual([])
    expect(familyBills([card({ statements: [{ id: 's', month: '2027-02-01', statementDate: '2027-02-10', dueDate: '2027-02-27', amountDue: '450.00' }] })], '2027-02')).toMatchObject([{ dueDate: '2027-02-27', amount: '450.00' }])
  })

  it('gives no amount for a bill that reaches back before the shared months', () => {
    expect(familyBills([card({ billHidden: true })], '2027-02')).toMatchObject([{ name: 'Visa bill', amount: null }])
  })
})

describe('who paid what', () => {
  it('counts a payment once when it is seen through two shared items', () => {
    const items = [rent({ payments: [{ id: 'p1', amount: '100.00', on: '2027-02-03' }], fromPartner: helped }), account([{ type: 'Rent' }])]
    expect(familyEntries(items, '2027-02')).toHaveLength(2)
    expect(familyPaid(items, '2027-02')).toEqual({ mine: 10000n, theirs: 40000n })
  })

  it('does not count a card bill again after its purchases, income, or money for a goal', () => {
    const pot: FamilyItem = { ...base, share: 'pot', name: 'Trip', kind: 'pot', icon: 'plane', target: '500.00', targetDate: null, fromPartner: helped }
    expect(familyPaid([card(), account([{ id: 'p2', covered: true, amount: '300.00' }, { id: 'p3', income: true }]), pot], '2027-02')).toEqual({ mine: 30000n, theirs: 0n })
  })
})

it('adds up what each person paid by type over some months, largest first', () => {
  const months = [
    { monthKey: '2027-01', items: [account([{ id: 'a', type: 'Food', amount: '50.00', on: '2027-01-03' }])] },
    { monthKey: '2027-02', items: [account([{ id: 'b', type: 'Food', amount: '60.00' }, { id: 'c', type: 'Fuel', amount: '100.00' }, { id: 'd', income: true }]), rent({ fromPartner: helped })] },
  ]
  expect(familyPaidByType(months, true)).toEqual([{ name: 'Food', amount: '110.00' }, { name: 'Fuel', amount: '100.00' }])
  expect(familyPaidByType(months, false)).toEqual([{ name: 'Rent', amount: '400.00' }])
})

it('offers only days that are shared and have come', () => {
  expect(addableDays({ ...base, canAdd: true }, '2027-02')).toEqual({ first: '2027-02-01', last: '2027-02-20' })
  expect(addableDays({ ...base, canAdd: true }, '2027-01')).toEqual({ first: '2027-01-01', last: '2027-01-31' })
  expect(addableDays({ ...base, canAdd: true }, '2027-03')).toBeNull()
  expect(addableDays({ ...base, canAdd: true, open: false }, '2027-02')).toBeNull()
  expect(addableDays(base, '2027-02')).toBeNull()
})
