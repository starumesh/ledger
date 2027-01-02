import { expect, it } from 'vitest'
import { accountTypesFor, overdraftUse, usualAccount } from '../src/domain/accounts'
import { emptyDraft, entryOptions, resolveType, validateEntry, visibleFields } from '../src/domain/ledger'
import { accountMonth } from '../src/domain/monthCards'
import { accountTotals } from '../src/domain/statements'

it('offers UPI only to an account that already has it', () => {
  expect(accountTypesFor('bank', true).map((type) => type.label)).toEqual(['Savings', 'Overdraft', 'Pocket', 'Wallet', 'Cash'])
  expect(accountTypesFor('upi', true).map((type) => type.label)).toContain('UPI')
  expect(accountTypesFor('bank', false).map((type) => type.label)).toEqual(['Savings', 'Cash'])
})

it('pays from a wallet or pocket only when nothing else is there', () => {
  const [wallet, bank, closed] = [{ kind: 'wallet' as const, enabled: true }, { kind: 'bank' as const, enabled: true }, { kind: 'cash' as const, enabled: false }]
  expect(usualAccount([closed, wallet, bank])).toBe(bank)
  expect(usualAccount([closed, wallet])).toBe(wallet)
  expect(usualAccount([closed])).toBeUndefined()
})

it('works out what an overdraft owes and has left', () => {
  expect(overdraftUse(500n, 1000n)).toBeNull()
  expect(overdraftUse(-300n, 1000n)).toEqual({ owed: 300n, left: 700n })
  expect(overdraftUse(-1300n, 1000n)).toEqual({ owed: 1300n, left: 0n })
  expect(overdraftUse(-300n, null)).toEqual({ owed: 300n, left: null })
})

it('moves money between accounts without calling it spent or received', () => {
  const account = { id: 'a', openingBalance: '100.00', openingOn: '2026-12-01' }
  const movements = [{ accountId: 'a', kind: 'moved-out' as const, amount: '30.00', date: '2026-12-05' }, { accountId: 'a', kind: 'moved-in' as const, amount: '5.00', date: '2026-12-06' }]
  expect(accountMonth(account, movements, '2026-12', '2026-12-20')).toEqual({ spent: 0n, partnerSpent: 0n, received: 0n, lent: 0n, movedIn: 500n, movedOut: 3000n, balance: 7500n })
  // A bank statement lists it all the same.
  expect(accountTotals(movements, account, '2026-12')).toEqual({ spent: 3000n, received: 500n })
})

it('asks for two different accounts', () => {
  const draft = { ...emptyDraft('Transfer', '2026-12-05'), amount: '30', account: 'a', toAccount: 'a' }
  expect(visibleFields('Transfer', draft.status)).toEqual(['amount', 'date', 'account', 'toAccount', 'notes'])
  expect(validateEntry(draft)).toEqual(['Choose two different accounts.'])
  expect(validateEntry({ ...draft, toAccount: '' })).toEqual(['Choose the account the money went to.'])
  expect(validateEntry({ ...draft, toAccount: 'b' })).toEqual([])
})

it('leaves a category that someone named Transfer as it was', () => {
  expect(resolveType('transfer')).toBe('Transfer')
  expect(resolveType('Transfer', 'expense')).toBe('Expense')
  expect(resolveType('Transfer', 'income')).toBe('Income')
  expect(entryOptions([{ name: 'Transfer', kind: 'expense', enabled: true, isSystem: false }]).filter((option) => option.name === 'Transfer').map((option) => option.flow)).toEqual(['expense', ''])
})
