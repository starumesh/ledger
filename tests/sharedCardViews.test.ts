import { describe, expect, it } from 'vitest'
import { billPaidBy, cardMove, entryTitle, noteText, ownAccounts, payerText, paysBill, type JointCard, type JointEntry, type JointNote } from '../src/domain/joint'
import { emptyDraft } from '../src/domain/ledger'
import { dueReminders } from '../src/domain/reminders'
import { familyLines } from '../src/views/ledger/familyLines'
import type { FamilyLedger } from '../src/domain/familyLedger'

/** What the app itself works out for a credit card that two people share. */

const joint = (pays: JointCard['pays'], mine = true): JointCard => ({ name: 'Ravi', mine, since: '2027-01-01', pays, account: pays === 'account' ? 'home' : null })
const accounts = [{ id: 'home', name: 'Home' }]

describe('who pays the bill', () => {
  it('is as chosen, except for a bill from before the card was shared', () => {
    expect([joint('me'), joint('partner'), joint('account')].map((of) => paysBill(of, '2027-01-20'))).toEqual([true, false, true])
    expect([paysBill(joint('partner', true), '2026-12-20'), paysBill(joint('me', false), '2026-12-20'), paysBill(undefined, '2026-12-20')]).toEqual([true, false, true])
    expect([joint('me'), joint('partner'), joint('account')].map((of) => payerText(of, '2027-01-20', accounts))).toEqual(['You pay the bill', 'Ravi pays the bill', 'Bill is paid from Home'])
    expect([payerText(joint('partner', true), '2026-12-20', accounts), payerText(joint('me', false), '2026-12-20', accounts)]).toEqual(['You pay this bill', 'Ravi pays this bill'])
  })

  it('is the only one reminded of it', () => {
    const purchases = [{ id: 'p', cardId: 'c', amount: '500.00', paymentMethod: 'credit_card', purchaseDate: '2027-01-02', billingDate: '2027-01-05', dueDate: '2027-01-20', status: '' }]
    const due = (of?: JointCard) => dueReminders({ purchases, cardPayments: [], cards: [{ id: 'c', name: 'Regalia', joint: of }], emis: [], today: '2027-01-18' }).length
    expect([due(), due(joint('me')), due(joint('account')), due(joint('partner'))]).toEqual([1, 1, 1, 0])
  })

  it('shows in Family on the one bill', () => {
    const ledger: FamilyLedger = { balanceOn: '2027-01-18', entries: [], helped: [], spent: [], accounts: [], loans: [], cards: [{ share: 's', own: 'c', mine: true, joint: true, name: 'Regalia', bank: 'HDFC', open: true, billingDay: 5, dueDay: 20, owed: '500.00', purchases: [{ id: 'p', amount: '500.00', purchaseDate: '2027-01-02', billingDate: '2027-01-05', dueDate: '2027-01-20' }], payments: [], statements: [] }] }
    const by = (of: JointCard) => familyLines(ledger, [], { partner: 'Ravi', first: true, monthKey: '2027-01', cards: [{ id: 'c', joint: of }] }).map((line) => [line.who, line.by, line.amount])
    expect(by(joint('me'))).toEqual([['Regalia', 'You', '500.00']])
    expect(by(joint('partner'))).toEqual([['Regalia', 'Ravi', '500.00']])
    expect(by(joint('account'))).toEqual([['Regalia', 'Both of you', '500.00']])
  })

  it('says who paid', () => {
    const paid = (...of: [string, boolean][]) => billPaidBy(of.map(([paymentDate, partner]) => ({ cardId: 'c', paymentDate, ...(partner ? { partner: true as const } : {}) })), 'c', '2027-01-05', 'Ravi')
    expect([paid(['2027-01-10', false]), paid(['2027-01-10', true]), paid(['2027-01-10', true], ['2027-01-11', false]), paid(['2027-01-04', true]), paid(['2027-02-06', true])]).toEqual(['you', 'Ravi', 'you and Ravi', '', ''])
  })
})

describe('entries on a shared card', () => {
  it('asks the other person’s entries about a purchase or a bill payment only', () => {
    const draft = { ...emptyDraft('Card expense', '2027-01-02'), card: 'c', amount: '1200' }
    expect(cardMove(draft, '2027-01-18')).toEqual({ card: 'c', amount: '1200', on: '2027-01-02', payment: false })
    expect(cardMove({ ...draft, type: 'Card bill payment' }, '2027-01-18')).toMatchObject({ payment: true })
    expect([cardMove({ ...draft, type: 'Food' }, '2027-01-18'), cardMove({ ...draft, amount: 'x' }, '2027-01-18'), cardMove({ ...draft, card: '' }, '2027-01-18')]).toEqual([null, null, null])
  })

  it('are told in plain words', () => {
    const note: JointNote = { id: 'n', account: 'c', accountName: 'Regalia', by: 'Ravi', action: 'added', kind: 'bought', name: 'Petrol', amount: '800.00', was: null, private: false, on: '2027-01-02', at: '', seen: false }
    const money = (value: string) => `₹${value}`
    expect(noteText(note, money)).toBe('added Petrol ₹800.00 on Regalia')
    expect(noteText({ ...note, kind: 'bill-paid', name: null }, money)).toBe('paid ₹800.00 of the Regalia bill')
    expect(noteText({ ...note, kind: 'bill-paid', name: null, action: 'changed', was: '700.00' }, money)).toBe('changed a bill payment from ₹700.00 to ₹800.00 on Regalia')
    expect(noteText({ ...note, name: null, private: true }, money)).toBe('added a private entry of ₹800.00 on Regalia')
    const entry: JointEntry = { id: 'e', mine: false, by: 'Ravi', kind: 'bought', name: '', note: '', amount: '1.00', on: '2027-01-02', income: false, waiting: false, private: true }
    expect([entryTitle(entry), entryTitle({ ...entry, private: false }), entryTitle({ ...entry, private: false, name: 'Card expense', note: 'Petrol' }), entryTitle({ ...entry, private: false, kind: 'past-bought' })]).toEqual(['Private', 'Purchase', 'Petrol', 'Bought while this was shared'])
  })

  it('leave the card itself to whoever made it', () => {
    expect(ownAccounts([{ id: 'a' }, { id: 'b', joint: joint('me') }, { id: 'c', joint: joint('me', false) }]).map((card) => card.id)).toEqual(['a', 'b'])
  })
})
