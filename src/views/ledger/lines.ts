import { emptyDraft, type EntryDraft } from '../../domain/ledger'
import { cardBillsDue, cardPurchaseBalances, expenseInMonth, purchaseDateOf, type CardPurchase } from '../../domain/cardPurchase'
import { CARD_EMI } from '../../domain/cardEmi'
import { paysBill } from '../../domain/joint'
import { lenderOf } from '../../domain/loanMonths'
import { withDigits, type Numbered } from '../../domain/lastFour'
import { formatPaise, parsePaise } from '../../domain/money'
import { billStage, billedInMonth, countsOnTop, paidPurchases, raisedByEntries } from '../../domain/statements'
import { formatDate, todayIso } from '../../lib/format'
import type { Tone } from '../../domain/familyLedger'
import type { IncomeRow } from '../../services/repository'
import type { LedgerData } from '../../services/screens'

export type EditTarget = { table: 'expense' | 'income' | 'receivable'; id: string; amountPaid: string } | { table: 'card-payment' | 'transfer'; id: string }

export type Line = {
  key: string
  type: string
  description: string
  person: string
  who: string
  amount: string
  bill: string
  due: string
  /** The day it was paid, received or put on a card, once that is known. It then shows in place of the due date. */
  doneOn?: string
  status: string
  sortAt: string
  positive: boolean
  /** What is paid of it already, when that is more than its own ledger knows. */
  settled?: string
  /** Who entered it, and their color. Only in Family. */
  by?: string
  tone?: Tone
  family?: { id: string; type: string; /** Added by the caller to the other person's account or card, which was possible earlier. They can take it back. */ changeable: boolean; /** The other person's, and still to pay. */ payable: boolean; /** A note that one paid for the other. */ helped?: boolean; /** The other person paid it for the caller, who can take it back. */ taken?: boolean; note: string; on: string; income: boolean }
  /** Set on money moved between accounts, which is neither in nor out. */
  moved?: boolean
  edit: EditTarget | null
  locked: string | null
  draft: EntryDraft
  incomeRecord?: IncomeRow
  /** The loan an EMI belongs to. */
  loanId?: string
  /** The card whose bill this line is. */
  billCard?: string
  /** Set on an entry that repeats every month. 'waiting' until the person confirms it. */
  recurring?: 'waiting' | 'repeats'
  /** Set on the bill of a shared card that the other person pays. It is not among one's own dues. */
  theirBill?: boolean
  /** What deleting it does to a card bill: lowers it by the amount, leaves it at the amount, or goes back to it. */
  billAfter?: { change: 'lowers' | 'stays' | 'goes back'; amount: string }
  /** True on the month's part of a card EMI. */
  cardEmi?: boolean
  /** The uploaded statement or the entered bill this line comes from. */
  upload?: string
  /** Amounts shown with the description, kept apart so that they can be hidden. */
  figures?: { label: string; amount: string }[]
}

export const LOAN_EXTRA = 'Extra loan payment'
const DELETED_LOAN = 'Deleted loan'
export const LOAN_CLOSING = 'Loan closing payment'

const UNPAID = new Set(['pending', 'partial', 'overdue', 'upcoming'])

/** What Activity lists. An entry that added itself is only under To confirm until the person confirms it. */
export const inActivity = (line: Line): boolean => line.recurring !== 'waiting'

/** The date to show for a line, and what it stands for. */
export function lineDate(line: Line): { on: string; means: 'Due' | 'Expected' | 'Paid' | 'Received' | 'On card' } | null {
  if (line.doneOn) return { on: line.doneOn, means: line.type === 'Card expense' ? 'On card' : line.positive ? 'Received' : 'Paid' }
  return line.due ? { on: line.due, means: line.positive || line.type === 'Receivable' ? 'Expected' : 'Due' } : null
}

/** Said before a line is deleted, when that changes a card bill or a loan. */
export function deleteNote({ key, type, who, billAfter }: Line, money: (value: string) => string): string | undefined {
  if (key.startsWith('extra-')) return who === DELETED_LOAN ? 'The loan stays deleted.' : type === LOAN_CLOSING ? 'This opens the loan again, with the EMIs it had.' : 'This adds the amount back to the loan, and its EMIs change back.'
  if (!billAfter) return undefined
  const amount = money(billAfter.amount)
  if (billAfter.change === 'lowers') return `This also takes ${amount} off the card bill.`
  if (billAfter.change === 'stays') return `The card bill stays at ${amount}.`
  return `This removes the amount you entered. ${Number(billAfter.amount) > 0 ? `The bill goes back to ${amount}, added up from your entries.` : 'No bill is left for this month.'}`
}

/** Card purchases are left out here. They count through the card bill line in the month the bill is due. */
export function stillToPay(line: Line): number {
  if (line.positive || line.type === 'Receivable' || line.type === 'Card expense' || line.theirBill || !UNPAID.has(line.status)) return 0
  const paid = line.settled !== undefined ? Number(line.settled) : line.edit && 'amountPaid' in line.edit ? Number(line.edit.amountPaid) : 0
  return Math.max(0, Number(line.amount) - paid)
}

/** The same in paise. */
export const leftOn = (line: Line): bigint => parsePaise(stillToPay(line).toFixed(2))

/** True for one's own bill that money can be put towards. Card bills and EMIs have their own forms. */
export const canPayPart = (line: Line): boolean => line.edit?.table === 'expense' && line.draft.paymentMethod !== 'credit_card' && stillToPay(line) > 0

/** What is left on something part paid, or an empty text. */
export const leftAfterPart = (line: Line): string => stillToPay(line) > 0 && stillToPay(line) < Number(line.amount) ? stillToPay(line).toFixed(2) : ''

export function pendingDues(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + stillToPay(line), 0)
}

/** `billed` has the card purchases together with what uploaded statements add to them. */
export function buildLines(month: string, { expenses, income, emis, receivables, cards, loans, accounts, cardPayments, billPayments, links, marks, addedBy, ...data }: LedgerData, billed: CardPurchase[]): Line[] {
  const uploads = data.uploads ?? []
  const monthKey = month.slice(0, 7)
  const within = (date: string | null) => Boolean(date && date.startsWith(monthKey))
  const lines: Line[] = []
  const recurring = (mark: boolean | undefined, open: boolean) => mark === undefined ? undefined : mark && open ? 'waiting' as const : 'repeats' as const
  const balances = cardPurchaseBalances(billed, cardPayments)
  const paid = paidPurchases(billed, balances, uploads)
  const enteredBill = (cardId: string | null, due: string) => uploads.flatMap((upload) => upload.kind === 'card' && upload.cardId === cardId && upload.month.slice(0, 7) === due.slice(0, 7) ? [upload] : [])[0]
  const monthUploads = uploads.filter((upload) => upload.month === month)
  const billUpload = (cardId: string) => monthUploads.find((upload) => upload.kind === 'card' && upload.cardId === cardId)
  const unpaidBills = cardBillsDue(billed, cardPayments, monthKey)
  // A paid bill has no line of its own, but its statement stays listed so that it can be removed.
  const paidBills = monthUploads.flatMap((upload) => upload.kind === 'card' && !unpaidBills.some((bill) => bill.cardId === upload.cardId)
    ? [{ cardId: upload.cardId, billDate: upload.statementDate, dueDate: upload.dueDate, amount: upload.amountDue, partial: false, paid: true }]
    : [])
  for (const bill of [...unpaidBills.map((bill) => ({ ...bill, paid: false })), ...paidBills]) {
    const upload = billUpload(bill.cardId)
    const billDate = upload?.kind === 'card' ? upload.statementDate : bill.billDate
    const raised = upload?.kind === 'card' && raisedByEntries(upload)
    const joint = cards.find((card) => card.id === bill.cardId)?.joint
    // Only the one who made a shared card enters its bill.
    const enteredBy = joint && !joint.mine ? joint.name : 'you'
    const added = upload ? billedInMonth(data.purchases, bill.cardId, monthKey) : 0n
    lines.push({
      key: `card-due-${bill.cardId}-${bill.dueDate}`,
      type: 'Card bill due',
      description: `${!upload ? 'Added up from your entries' : raised ? 'Added up from your outstanding amount and entries' : billStage(billDate, todayIso()) === 'bill' ? `Entered by ${enteredBy}` : `Outstanding entered by ${enteredBy}`}, bill dated ${formatDate(billDate)}${!paysBill(joint, bill.dueDate) && !bill.paid ? ` · ${joint!.name} pays it` : ''}`,
      person: '',
      who: called(cards, bill.cardId),
      amount: bill.amount,
      bill: bill.billDate,
      due: bill.dueDate,
      status: bill.paid ? 'paid' : bill.dueDate < todayIso() ? 'overdue' : bill.partial ? 'partial' : 'pending',
      sortAt: upload?.updatedAt ?? '',
      positive: false,
      edit: null,
      locked: upload ? 'This is the unpaid part of the amount entered for this bill.' : 'This is the unpaid total of the card purchases on this bill.',
      draft: emptyDraft('Card bill payment', bill.dueDate),
      billCard: bill.cardId,
      theirBill: !paysBill(joint, bill.dueDate) || undefined,
      upload: enteredBy === 'you' ? upload?.id : undefined,
      billAfter: upload && { change: 'goes back', amount: formatPaise(added) },
      figures: upload?.kind !== 'card' ? undefined : raised ? [{ label: enteredBy === 'you' ? 'You entered' : `${enteredBy} entered`, amount: upload.enteredAmount! }] : upload.outstanding ? [{ label: 'Outstanding', amount: upload.outstanding }] : undefined,
    })
  }
  for (const upload of monthUploads) {
    if (upload.kind !== 'account') continue
    const net = parsePaise(upload.received) - parsePaise(upload.spent)
    lines.push({
      key: `statement-${upload.id}`,
      type: 'Account statement',
      description: '',
      person: '',
      who: called(accounts, upload.accountId),
      amount: formatPaise(net < 0n ? -net : net),
      bill: '',
      due: '',
      status: 'recorded',
      sortAt: upload.updatedAt,
      positive: net >= 0n,
      edit: null,
      locked: 'These totals come from an uploaded statement.',
      draft: emptyDraft(),
      upload: upload.id,
      figures: [{ label: 'Spent', amount: upload.spent }, { label: 'Received', amount: upload.received }],
    })
  }
  for (const expense of expenses) {
    if (!expenseInMonth(expense, monthKey)) continue
    const card = expense.paymentMethod === 'credit_card'
    const entered = card ? enteredBill(expense.cardId, expense.dueDate ?? expense.billingDate) : undefined
    const expenseDraft = emptyDraft(card ? 'Card expense' : expense.name, card ? purchaseDateOf(expense) : expense.billingDate)
    if (card) expenseDraft.billDate = expense.billingDate
    expenseDraft.flow = card ? '' : 'expense'
    expenseDraft.amount = expense.amount
    expenseDraft.notes = distinctNote(expense.notes, expense.name)
    expenseDraft.dueDate = expense.dueDate ?? ''
    expenseDraft.status = expense.status
    expenseDraft.paymentMethod = expense.paymentMethod
    expenseDraft.account = expense.accountId ?? ''
    expenseDraft.card = expense.cardId ?? ''
    expenseDraft.person = expense.personName ?? ''
    const expenseLink = links?.expenses.get(expense.id)
    expenseDraft.investment = expenseLink?.investmentId ?? ''
    expenseDraft.investmentIncluded = !expenseLink ? '' : expenseLink.included ? 'yes' : 'no'
    expenseDraft.category = !card && expense.categoryName === expense.name ? '' : expense.categoryName
    lines.push({
      key: `expense-${expense.id}`,
      type: card ? 'Card expense' : expense.name,
      description: expenseDraft.notes,
      person: expense.personName ?? '',
      who: card ? called(cards, expense.cardId) : called(accounts, expense.accountId),
      amount: expense.amount,
      bill: card ? expense.billingDate : '',
      due: expense.dueDate ?? '',
      // A card's due date is that of its bill, which says nothing about when a recurring payment went through.
      doneOn: card ? (marks?.expenses.has(expense.id) ? purchaseDateOf(expense) : undefined) : expense.status === 'paid' ? expense.paymentDate ?? undefined : undefined,
      // The bill of a card that is no longer shared is for its owner.
      status: card && (paid(expense) || cards.find((item) => item.id === expense.cardId)?.wasJoint) ? 'paid' : expense.status,
      sortAt: expense.updatedAt,
      positive: false,
      edit: { table: 'expense', id: expense.id, amountPaid: expense.amountPaid },
      // One that waits to be confirmed is on no bill, so deleting it changes none.
      billAfter: !card || marks?.expenses.get(expense.id) ? undefined : entered && !countsOnTop(entered, expense.createdAt) ? { change: 'stays', amount: entered.amountDue } : { change: 'lowers', amount: expense.amount },
      locked: null,
      cardEmi: card && expense.name === CARD_EMI,
      recurring: recurring(marks?.expenses.get(expense.id), Number(expense.amountPaid) === 0),
      draft: expenseDraft,
    })
  }
  for (const entry of income) {
    if (!within(entry.expectedDate) && !within(entry.actualDate)) continue
    const incomeDraft = emptyDraft(entry.source, entry.expectedDate)
    incomeDraft.flow = 'income'
    incomeDraft.amount = entry.actualAmount ?? entry.expectedAmount
    incomeDraft.source = ''
    incomeDraft.notes = distinctNote(entry.notes || entry.description, entry.source)
    incomeDraft.status = entry.status === 'received' ? 'paid' : entry.status
    incomeDraft.actualDate = entry.actualDate ?? ''
    incomeDraft.account = entry.accountId ?? ''
    const incomeLink = links?.income.get(entry.id)
    incomeDraft.investment = incomeLink?.investmentId ?? ''
    incomeDraft.investmentIncluded = !incomeLink ? '' : incomeLink.included ? 'yes' : 'no'
    lines.push({
      key: `income-${entry.id}`,
      type: entry.source,
      description: incomeDraft.notes,
      person: '',
      who: called(accounts, entry.accountId),
      amount: incomeDraft.amount,
      bill: '',
      due: entry.expectedDate,
      doneOn: entry.status === 'received' ? entry.actualDate ?? undefined : undefined,
      status: entry.status,
      sortAt: entry.updatedAt,
      positive: true,
      edit: { table: 'income', id: entry.id, amountPaid: '0' },
      locked: null,
      recurring: recurring(marks?.income.get(entry.id), entry.status !== 'received'),
      draft: incomeDraft,
      incomeRecord: entry,
    })
  }
  for (const emi of emis) {
    // One left when its loan was closed early is no longer due.
    if (emi.status === 'foreclosed') continue
    lines.push({
      key: `emi-${emi.id}`,
      type: 'Loan EMI',
      description: lenderNote(loans.find((loan) => loan.id === emi.loanId) ?? { name: emi.loanName, lender: emi.lender }, accounts),
      person: '',
      who: called(loans, emi.loanId) || emi.loanName,
      amount: emi.emiAmount,
      settled: emi.amountPaid,
      bill: '',
      due: emi.dueDate,
      doneOn: emi.status === 'paid' ? emi.paymentDate ?? undefined : undefined,
      status: emi.status,
      sortAt: '',
      positive: false,
      edit: null,
      locked: 'This EMI comes from the loan schedule.',
      loanId: emi.loanId,
      draft: emptyDraft('Loan EMI', emi.dueDate),
    })
  }
  for (const receivable of receivables) {
    if (!within(receivable.dateLent) && !within(receivable.expectedRepaymentDate)) continue
    const receivableDraft = emptyDraft('Receivable', receivable.dateLent)
    receivableDraft.amount = receivable.amountLent
    receivableDraft.person = receivable.personName
    receivableDraft.account = receivable.accountId
    receivableDraft.dueDate = receivable.expectedRepaymentDate ?? ''
    receivableDraft.notes = receivable.notes ?? ''
    receivableDraft.status = receivable.status
    lines.push({
      key: `receivable-${receivable.id}`,
      type: 'Receivable',
      description: distinctNote(receivable.notes, receivable.personName),
      person: receivable.personName,
      who: called(accounts, receivable.accountId),
      amount: receivable.amountLent,
      bill: '',
      due: receivable.expectedRepaymentDate ?? '',
      status: receivable.status,
      sortAt: receivable.updatedAt,
      positive: false,
      edit: { table: 'receivable', id: receivable.id, amountPaid: receivable.amountRepaid },
      locked: null,
      draft: receivableDraft,
    })
  }
  for (const loan of loans) {
    if (emis.some((emi) => emi.loanId === loan.id)) continue
    if (!loan.emiStartDate.startsWith(monthKey)) continue
    lines.push({
      key: `loan-${loan.id}`,
      type: 'Loan EMI',
      description: lenderNote(loan, accounts),
      person: '',
      who: withDigits(loan),
      amount: loan.emiAmount,
      bill: '',
      due: loan.emiStartDate,
      status: loan.status,
      sortAt: '',
      positive: false,
      edit: null,
      locked: 'This EMI comes from the loan schedule.',
      loanId: loan.id,
      draft: emptyDraft('Loan EMI', loan.emiStartDate),
    })
  }
  for (const payment of billPayments) {
    const paymentDraft = emptyDraft('Card bill payment', payment.paymentDate)
    paymentDraft.amount = payment.amount
    paymentDraft.card = payment.cardId
    paymentDraft.account = payment.accountId
    paymentDraft.status = 'paid'
    lines.push({
      key: `card-pay-${payment.id}`,
      type: 'Card bill payment',
      description: '',
      person: '',
      who: called(cards, payment.cardId),
      amount: payment.amount,
      bill: payment.statementDate,
      due: payment.dueDate,
      doneOn: payment.paymentDate,
      status: 'paid',
      sortAt: payment.updatedAt,
      positive: false,
      edit: { table: 'card-payment', id: payment.id },
      locked: null,
      draft: paymentDraft,
    })
  }
  for (const extra of data.loanExtras ?? []) {
    const type = extra.closes ? LOAN_CLOSING : LOAN_EXTRA
    lines.push({
      key: `extra-${extra.id}`,
      type,
      description: `Paid from ${called(accounts, extra.accountId) || 'a deleted account'}`,
      person: '',
      who: called(loans, extra.loanId) || DELETED_LOAN,
      amount: extra.amount,
      bill: '',
      due: '',
      doneOn: extra.paymentDate,
      status: 'paid',
      sortAt: extra.createdAt,
      positive: false,
      edit: null,
      locked: null,
      loanId: extra.loanId,
      draft: emptyDraft('Loan EMI', extra.paymentDate),
    })
  }
  for (const transfer of data.transfers ?? []) {
    if (!within(transfer.movedOn)) continue
    const transferDraft = { ...emptyDraft('Transfer', transfer.movedOn), amount: transfer.amount, account: transfer.from, toAccount: transfer.to, notes: transfer.notes }
    lines.push({
      key: `transfer-${transfer.id}`,
      type: 'Transfer',
      description: [transfer.notes, `Moved on ${formatDate(transfer.movedOn)}`].filter(Boolean).join(' · '),
      person: '',
      who: `${called(accounts, transfer.from)} to ${called(accounts, transfer.to)}`,
      amount: transfer.amount,
      bill: '',
      due: '',
      status: 'recorded',
      sortAt: transfer.updatedAt,
      positive: false,
      moved: true,
      edit: { table: 'transfer', id: transfer.id },
      locked: null,
      draft: transferDraft,
    })
  }
  return lines
    .map((line) => addedBy.has(line.key) ? { ...line, description: [line.description, `Added by ${addedBy.get(line.key)}`].filter(Boolean).join(' · ') } : line)
    .sort((left, right) => right.sortAt.localeCompare(left.sortAt))
}

/** What a card, account or loan is called in the list, or nothing when it is not there. */
function called(items: ({ id: string } & Numbered)[], id: string | null): string {
  const item = items.find((one) => one.id === id)
  return item ? withDigits(item) : ''
}

/** Left out when it only repeats the loan's name. */
const lenderNote = (loan: { name: string; lender: string; accountId?: string | null }, accounts: Parameters<typeof lenderOf>[1]) => distinctNote(lenderOf(loan, accounts), loan.name)

function distinctNote(note: string | null, kind: string): string {
  const text = (note ?? '').trim()
  if (!text || text.toLowerCase() === kind.trim().toLowerCase()) return ''
  return text
}
