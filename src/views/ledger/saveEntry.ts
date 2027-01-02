import { AppError } from '../../services/errors'
import { resolveType, paidOn, type EntryDraft } from '../../domain/ledger'
import { usualAccount } from '../../domain/accounts'
import { canBePlanned, type Planned } from '../../domain/comingUp'
import { withDigits } from '../../domain/lastFour'
import { formatPaise, parsePaise } from '../../domain/money'
import type { Investment } from '../../domain/investments'
import { emiFor } from '../../domain/reminders'
import { formatDate, todayIso } from '../../lib/format'
import * as api from '../../services/repository'
import type { Account, CardRow, Category, LoanRow, ReceivableRow } from '../../services/repository'
import type { EditTarget } from './lines'
import { alreadyIncluded } from './holdings'

/** What is not paid yet on the expense in the form. */
export function leftToPay(draft: EntryDraft, editing: EditTarget | null): bigint {
  const amount = /^\d+(\.\d{1,2})?$/.test(draft.amount.trim()) ? parsePaise(draft.amount.trim()) : 1n
  return amount - (editing?.table === 'expense' ? parsePaise(editing.amountPaid) : 0n)
}

/** Saves the entry. Gives back where it went, or for an EMI what to tell the person, or null for one that cannot repeat. */
export async function saveDraft(draft: EntryDraft, categories: Category[], accounts: Account[], cards: CardRow[], loans: LoanRow[], people: ReceivableRow[], editing: EditTarget | null, investments: Investment[] | null, newId: string, plan?: Pick<Planned, 'id' | 'theirs'>, tagId?: string | null): Promise<{ table: 'expense' | 'income'; id: string } | { text: string; undo: () => Promise<void> } | null> {
  const investmentId = investments ? draft.investment || null : undefined
  const investmentIncluded = alreadyIncluded(draft, investments?.find((investment) => investment.id === draft.investment))
  const amount = Number(draft.amount).toFixed(2)
  const date = draft.date || draft.dueDate || todayIso()
  const kind = resolveType(draft.type, draft.flow)
  const name = draft.type.trim()
  if (plan && !canBePlanned(draft.type, draft.flow)) throw new AppError('Something from Coming up can only be added as an expense. Choose another type.')
  if (editing && (kind === 'Transfer') !== (editing.table === 'transfer')) throw new AppError('A transfer and another kind of entry cannot be turned into each other. Delete this one and add a new one.')
  if (kind === 'Transfer') {
    if (date > todayIso()) throw new AppError('The date of a transfer cannot be in the future.')
    await api.saveTransfer({ id: editing?.id ?? newId, from: draft.account, to: draft.toAccount, amount, movedOn: date, notes: draft.notes, keepPrivate: draft.keepPrivate })
    return null
  }
  if (kind === 'Income' || kind === 'Investment Credit' || kind === 'Refund') {
    const category = await categoryId(draft.category || name, 'income', categories)
    const received = draft.status === 'received' || draft.status === 'paid'
    const accountId = received ? await ensureAccount(accounts, draft.account) : (draft.account || usualAccount(accounts)?.id || null)
    const id = await api.saveIncome({
      id: editing?.table === 'income' ? editing.id : undefined,
      source: draft.source.trim() || name,
      description: draft.notes,
      categoryId: category,
      accountId,
      expectedAmount: amount,
      expectedDate: date,
      notes: draft.notes,
      status: received ? 'received' : 'expected',
      actualAmount: received ? amount : null,
      actualDate: received ? (draft.actualDate || date) : null,
      investmentId,
      investmentIncluded,
      keepPrivate: draft.keepPrivate,
    })
    return { table: 'income', id }
  }
  if (kind === 'Receivable') {
    if (!draft.person.trim()) throw new AppError('Enter a person or vendor for this receivable.')
    const accountId = await ensureAccount(accounts, draft.account)
    const receivableEdit = editing?.table === 'receivable' ? people.find((person) => person.id === editing.id) : undefined
    if (receivableEdit && Number(amount) < Number(receivableEdit.amountRepaid)) throw new AppError('Amount lent cannot be less than repayments already received.')
    await api.saveReceivable({ id: editing?.table === 'receivable' ? editing.id : undefined, personName: draft.person, accountId, amount, dateLent: date, expectedDate: draft.dueDate, notes: draft.notes, keepPrivate: draft.keepPrivate })
    return null
  }
  if (kind === 'Repayment Received') {
    const receivable = people.find((person) => person.id === draft.receivable) ?? people.find((person) => person.personName.toLowerCase() === draft.person.toLowerCase())
    if (!receivable) throw new AppError('Choose the receivable this repayment settles.')
    await api.repayReceivable(receivable.id, amount, date, receivable.accountId, draft.notes)
    return null
  }
  if (kind === 'Loan EMI') {
    const loan = loans.find((item) => item.id === draft.loan)
    if (!loan) throw new AppError('Choose an existing loan. Add loans in Settings.')
    if (date > todayIso()) throw new AppError('The payment date cannot be in the future.')
    const emi = emiFor(await api.listUnpaidEmis('9999-12-31', loan.id), date)
    if (!emi) throw new AppError(`${withDigits(loan)} has no EMI left to pay.`)
    const left = parsePaise(emi.emiAmount) - parsePaise(emi.amountPaid)
    if (parsePaise(amount) > left) throw new AppError(`The EMI due ${formatDate(emi.dueDate)} has ${formatPaise(left)} left to pay. Enter that amount or less.`)
    const accountId = await ensureAccount(accounts, draft.account)
    const undo = await api.recordEmiPayment(emi, amount, date, accountId)
    return { text: `${withDigits(loan)} EMI due ${formatDate(emi.dueDate)} ${parsePaise(amount) < left ? 'part paid' : 'paid'} from ${withDigits(accounts.find((account) => account.id === accountId) ?? { name: 'your account' })}.`, undo }
  }
  if (kind === 'Card Expense' || kind === 'Card Bill Payment') {
    if (kind === 'Card Bill Payment' && editing?.table === 'card-payment') {
      const accountId = await ensureAccount(accounts, draft.account)
      await api.updateCardPayment(editing.id, amount, date, accountId)
      return null
    }
    const card = cards.find((item) => item.id === draft.card)
    if (!card) throw new AppError('Choose an existing card. Add credit cards in Settings.')
    if (kind === 'Card Bill Payment') {
      await api.payCardBill(newId, card.id, amount, date, await ensureAccount(accounts, draft.account))
      return null
    }
    if (draft.status === 'paid') throw new AppError('A card purchase is not marked paid on its own. Record a card bill payment. Until then a past due date stays overdue.')
    const id = await api.saveExpense({
      id: editing?.table === 'expense' ? editing.id : undefined,
      newId,
      planId: plan?.id,
      planIsTheirs: plan?.theirs,
      name: name || card.name,
      // Its name says only that it is a card purchase, so without a category it stays unsorted.
      categoryId: await categoryId(draft.category, 'expense', categories),
      accountId: null,
      cardId: card.id,
      personName: draft.person || null,
      amount,
      paymentMethod: 'credit_card',
      purchaseDate: date,
      billingDate: draft.billDate || date,
      dueDate: draft.dueDate,
      notes: draft.notes,
      tagId,
      keepPrivate: draft.keepPrivate,
    })
    return { table: 'expense', id }
  }
  const category = await categoryId(draft.category || name, 'expense', categories)
  const paid = draft.status === 'paid' && leftToPay({ ...draft, amount }, editing) > 0n
    ? { on: paidOn(draft, !editing, todayIso()), accountId: await ensureAccount(accounts, draft.account) }
    : undefined
  const expenseId = await api.saveExpense({
    id: editing?.table === 'expense' ? editing.id : undefined,
    newId,
    planId: plan?.id,
    planIsTheirs: plan?.theirs,
    name,
    categoryId: category,
    accountId: draft.account || null,
    cardId: null,
    personName: draft.person || null,
    amount,
    paymentMethod: cashMethod(draft.paymentMethod),
    billingDate: date,
    dueDate: draft.dueDate,
    notes: draft.notes,
    investmentId,
    investmentIncluded,
    tagId,
    keepPrivate: draft.keepPrivate,
    paid,
  })
  return { table: 'expense', id: expenseId }
}

export async function ensureAccount(accounts: Account[], preferred: string): Promise<string> {
  if (preferred && accounts.some((account) => account.id === preferred)) return preferred
  const usual = usualAccount(accounts)
  if (usual) return usual.id
  throw new AppError('Add an account in Settings before recording a payment.')
}

function cashMethod(value: string): 'cash' | 'upi' | 'bank' {
  const key = value.trim().toLowerCase()
  if (key === 'upi' || key === 'bank') return key
  return 'cash'
}

async function categoryId(name: string, kind: 'income' | 'expense', categories: Category[]): Promise<string | null> {
  const trimmed = name.trim()
  if (!trimmed) return null
  const found = categories.find((category) => category.kind === kind && category.name.toLowerCase() === trimmed.toLowerCase())
  if (found) return found.id
  await api.saveCategory({ name: trimmed, kind, enabled: true })
  const next = await api.listCategories()
  return next.find((category) => category.kind === kind && category.name.toLowerCase() === trimmed.toLowerCase())?.id ?? null
}
