import { describe, expect, it } from 'vitest'
import { usualAccount } from '../src/domain/accounts'
import { entryBy, entryTitle, movesAtOnce, noteText, ownAccounts, type JointEntry, type JointNote } from '../src/domain/joint'
import { emptyDraft } from '../src/domain/ledger'
import { accountMonth } from '../src/domain/monthCards'

const note = (changes: Partial<JointNote>): JointNote => ({ id: 'n', account: 'a', accountName: 'HDFC Joint', by: 'Priya', action: 'added', kind: 'spent', name: 'Groceries', amount: '1200.00', was: null, private: false, on: '2027-01-02', at: '2027-01-02T08:00:00Z', seen: false, ...changes })
const say = (changes: Partial<JointNote>) => noteText(note(changes), (value) => `₹${value}`)

describe('the notes under the bell', () => {
  it('say what the other person did', () => {
    expect(say({})).toBe('added Groceries ₹1200.00 on HDFC Joint')
    expect(say({ action: 'changed', was: '1000.00' })).toBe('changed Groceries from ₹1000.00 to ₹1200.00 on HDFC Joint')
    expect(say({ action: 'changed' })).toBe('changed Groceries ₹1200.00 on HDFC Joint')
    expect(say({ action: 'deleted', kind: 'card-bill', name: null })).toBe('deleted a credit card bill payment ₹1200.00 on HDFC Joint')
    expect(say({ action: 'joined', amount: null, kind: null })).toBe('joined HDFC Joint. You can both add to it now.')
    expect(say({ action: 'stopped', amount: null, kind: null })).toBe('stopped sharing HDFC Joint.')
  })
  it('say only the amount of a private entry', () => expect(say({ private: true, name: null })).toBe('added a private entry of ₹1200.00 on HDFC Joint'))
})

describe('the entries on a joint account', () => {
  const entry = (changes: Partial<JointEntry>): JointEntry => ({ id: 'e', mine: false, by: 'Priya', kind: 'spent', name: 'Groceries', note: '', amount: '1.00', on: '2027-01-02', income: false, waiting: false, private: false, ...changes })
  it('say whose they are and what they were', () => {
    expect([entryTitle(entry({})), entryBy(entry({}))]).toEqual(['Groceries', 'Priya'])
    expect([entryTitle(entry({ kind: 'emi', name: 'Car loan', mine: true })), entryBy(entry({ mine: true }))]).toEqual(['Car loan EMI', 'You'])
    expect(entryTitle(entry({ kind: 'card-bill', name: '' }))).toBe('Credit card bill payment')
    expect(entryTitle(entry({ private: true, name: '' }))).toBe('Private')
    expect(entryTitle(entry({ kind: 'past', name: '', income: true }))).toBe('Received while this was joint')
  })
})

describe('joint accounts beside one’s own', () => {
  const joint = { name: 'Priya', mine: false, since: '2027-01-01' }
  const shared = { id: 'j', kind: 'bank' as const, enabled: true, joint }
  const own = { id: 'o', kind: 'bank' as const, enabled: true }
  it('are not the usual account while there is another', () => {
    expect(usualAccount([shared, own])?.id).toBe('o')
    expect(usualAccount([shared, { ...own, enabled: false }])?.id).toBe('j')
  })
  it('belong to the one who made them', () => expect(ownAccounts([shared, own, { ...shared, id: 'mine', joint: { ...joint, mine: true } }]).map((account) => account.id)).toEqual(['o', 'mine']))
  it('tell apart who spent, and count both in the balance', () => {
    const month = accountMonth({ id: 'j', openingBalance: '100.00', openingOn: '2027-01-01' }, [
      { accountId: 'j', kind: 'spent', amount: '10.00', date: '2027-01-02' },
      { accountId: 'j', kind: 'spent', amount: '25.00', date: '2027-01-02', partner: true },
      { accountId: 'j', kind: 'received', amount: '5.00', date: '2027-01-02', partner: true },
    ], '2027-01', '2027-01-02')
    expect(month).toMatchObject({ spent: 1000n, partnerSpent: 2500n, received: 500n, balance: 7000n })
  })
})

describe('asking about the same entry', () => {
  const today = '2027-01-02'
  const draft = (type: string, changes = {}) => ({ ...emptyDraft(type, today), account: 'j', amount: '1200', ...changes })
  it('only looks at what moves money now', () => {
    expect(movesAtOnce(draft('Groceries', { status: 'paid' }), today)).toMatchObject({ account: 'j', amount: '1200', on: today, income: false })
    expect(movesAtOnce(draft('Rent', { status: 'pending' }), today)).toBeNull()
    expect(movesAtOnce(draft('Salary', { flow: 'income', status: 'received' }), today)).toMatchObject({ income: true })
    expect(movesAtOnce(draft('Card expense', { status: 'pending' }), today)).toBeNull()
    expect(movesAtOnce(draft('Groceries', { status: 'paid', amount: '' }), today)).toBeNull()
  })
})
