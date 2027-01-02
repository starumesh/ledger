import { INVESTMENT_ENTRY_KINDS, INVESTMENT_RETURN_ENTRIES, investmentKindOf, isInvestmentReturn } from './investments'

export const EXPENSE_KINDS = [
  'Rent',
  'Maintenance',
  'Electricity',
  'Water',
  'Groceries',
  'Food',
  'Transport',
  'Fuel',
  'Mobile',
  'Internet',
  'Shopping',
  'Subscription',
  'Medical',
  'Insurance',
  'Education',
  'Household',
  'Other expense',
] as const

export const ENTRY_KINDS = [
  ...EXPENSE_KINDS,
  'Salary',
  'Card expense',
  'Card bill payment',
  'Loan EMI',
  'Income',
  'Investment credit',
  'Receivable',
  'Repayment received',
  'Refund',
  'Transfer',
  ...INVESTMENT_ENTRY_KINDS,
  ...INVESTMENT_RETURN_ENTRIES,
]

export const LEDGER_TYPES = [
  'Expense',
  'Card Expense',
  'Card Bill Payment',
  'Loan EMI',
  'Other Payment',
  'Income',
  'Investment Credit',
  'Receivable',
  'Repayment Received',
  'Refund',
  'Transfer',
] as const

export type LedgerType = (typeof LEDGER_TYPES)[number]

export type FieldKey =
  | 'description'
  | 'amount'
  | 'date'
  | 'status'
  | 'category'
  | 'notes'
  | 'paymentMethod'
  | 'dueDate'
  | 'card'
  | 'bank'
  | 'billDate'
  | 'statementRef'
  | 'loan'
  | 'loanType'
  | 'lender'
  | 'account'
  | 'toAccount'
  | 'tenure'
  | 'rate'
  | 'person'
  | 'tag'
  | 'receivable'
  | 'source'
  | 'actualDate'
  | 'investment'

/** Whether a type stands for money in or money out. Empty when the type's own name settles it. */
export type Flow = '' | 'income' | 'expense'

export type EntryDraft = {
  type: string
  flow: Flow
  description: string
  amount: string
  date: string
  status: string
  category: string
  notes: string
  paymentMethod: string
  dueDate: string
  /** Id of the card. Two cards can have the same name. */
  card: string
  bank: string
  billDate: string
  statementRef: string
  /** Id of the loan. */
  loan: string
  loanType: string
  lender: string
  account: string
  /** The account that money is moved to. */
  toAccount: string
  tenure: string
  rate: string
  person: string
  /** Who it was for. Undefined leaves it as it is. */
  tag?: string
  receivable: string
  source: string
  actualDate: string
  /** Id of the holding an investment entry belongs to, or NEW_INVESTMENT. */
  investment: string
  investmentName: string
  /** Whether the holding's figures already have this money. Empty until answered, when the app suggests an answer. */
  investmentIncluded: '' | 'yes' | 'no'
  /** Whether a bill stays out of Family. Undefined leaves it as it is. */
  keepPrivate?: boolean
}

/** Stands for a holding that is created when the entry is saved. */
export const NEW_INVESTMENT = 'new'

export function emptyDraft(type = 'Expense', date = ''): EntryDraft {
  return {
    type,
    flow: '',
    description: '',
    amount: '',
    date,
    status: defaultStatus(type),
    category: '',
    notes: '',
    paymentMethod: 'cash',
    dueDate: '',
    card: '',
    bank: '',
    billDate: '',
    statementRef: '',
    loan: '',
    loanType: 'personal',
    lender: '',
    account: '',
    toAccount: '',
    tenure: '',
    rate: '',
    person: '',
    receivable: '',
    source: '',
    actualDate: '',
    investment: '',
    investmentName: '',
    investmentIncluded: '',
  }
}

export function isLedgerType(value: string): value is LedgerType {
  return (LEDGER_TYPES as readonly string[]).includes(value)
}

const KIND_ALIASES: Record<string, LedgerType> = {
  expense: 'Expense',
  'other expense': 'Expense',
  'card expense': 'Card Expense',
  'card bill payment': 'Card Bill Payment',
  'loan emi': 'Loan EMI',
  'other payment': 'Other Payment',
  income: 'Income',
  salary: 'Income',
  'investment credit': 'Investment Credit',
  receivable: 'Receivable',
  'repayment received': 'Repayment Received',
  refund: 'Refund',
  transfer: 'Transfer',
  ...Object.fromEntries(INVESTMENT_ENTRY_KINDS.map((name) => [name.toLowerCase(), 'Expense' as const])),
  ...Object.fromEntries(INVESTMENT_RETURN_ENTRIES.map((name) => [name.toLowerCase(), 'Investment Credit' as const])),
}

export function canonicalType(value: string): LedgerType | 'custom' {
  const trimmed = value.trim()
  const alias = KIND_ALIASES[trimmed.toLowerCase()]
  if (alias) return alias
  if (EXPENSE_KINDS.some((kind) => kind.toLowerCase() === trimmed.toLowerCase())) return 'Expense'
  return isLedgerType(trimmed) ? trimmed : 'custom'
}

const INCOME_TYPES = new Set<string>(['Income', 'Investment Credit', 'Refund'])

/** The type an entry is saved as. A category from Settings can have any name, so its flow decides. */
export function resolveType(type: string, flow: Flow = ''): LedgerType | 'custom' {
  const kind = canonicalType(type)
  // Only the built-in type moves money between accounts. Someone's own category can have the same name.
  if (flow && kind === 'Transfer') return flow === 'income' ? 'Income' : 'Expense'
  if (flow === 'income' && (kind === 'custom' || kind === 'Expense')) return 'Income'
  if (flow === 'expense' && (kind === 'custom' || INCOME_TYPES.has(kind))) return 'Expense'
  return kind
}

/** Whether an entry is about something the person holds. A type can share its name with a category of the other flow. */
export function investmentEntry(type: string, flow: Flow = ''): 'paid-in' | 'return' | null {
  const kind = resolveType(type, flow)
  if (kind === 'Income' || kind === 'Investment Credit') return isInvestmentReturn(type) ? 'return' : null
  return (kind === 'Expense' || kind === 'custom') && investmentKindOf(type) ? 'paid-in' : null
}

export type EntryOption = { name: string; flow: Flow }

/** The types to choose from: the person's own categories, then the built-in types, then the other starting categories. */
export function entryOptions(categories: { name: string; kind: 'income' | 'expense'; enabled: boolean; isSystem: boolean }[]): EntryOption[] {
  const same = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase()
  const builtInFlow = (name: string): Flow => {
    const kind = canonicalType(name)
    return INCOME_TYPES.has(kind) ? 'income' : kind === 'Expense' ? 'expense' : ''
  }
  const builtIn = ENTRY_KINDS
    .map((name) => ({ name, flow: builtInFlow(name) }))
    .filter((option) => !categories.some((category) => !category.enabled && category.kind === option.flow && same(category.name, option.name)))
  const extra = categories.filter((category) => category.enabled && !ENTRY_KINDS.some((name) => same(name, category.name) && (name !== 'Transfer' && builtInFlow(name) === '' || builtInFlow(name) === category.kind)))
  const option = (category: { name: string; kind: 'income' | 'expense' }): EntryOption => ({ name: category.name, flow: category.kind })
  return [...extra.filter((category) => !category.isSystem).map(option), ...builtIn, ...extra.filter((category) => category.isSystem).map(option)]
}

export function defaultStatus(type: string, flow: Flow = ''): string {
  const kind = resolveType(type, flow)
  if (kind === 'Income' || kind === 'Investment Credit' || kind === 'Refund') return 'expected'
  if (kind === 'Loan EMI' || kind === 'Card Bill Payment') return 'pending'
  if (kind === 'Repayment Received') return 'received'
  return 'pending'
}

export function visibleFields(type: string, status: string, flow: Flow = ''): FieldKey[] {
  const kind = resolveType(type, flow)
  let fields: FieldKey[]
  switch (kind) {
    case 'Expense':
    case 'Other Payment':
      fields = ['amount', 'date', 'status', 'person', 'account', 'paymentMethod', 'dueDate', 'notes']
      break
    case 'Card Expense':
      fields = ['amount', 'date', 'status', 'category', 'person', 'card', 'billDate', 'dueDate', 'notes']
      break
    case 'Card Bill Payment':
      fields = ['amount', 'date', 'status', 'card', 'account', 'statementRef', 'notes']
      break
    case 'Loan EMI':
      // An entry of this type is always a payment that was made. Which EMI it is for follows from its date.
      fields = ['amount', 'date', 'loan', 'account']
      break
    case 'Income':
    case 'Investment Credit':
      fields = ['amount', 'date', 'status', 'account', 'source', 'actualDate', 'notes']
      break
    case 'Transfer':
      fields = ['amount', 'date', 'account', 'toAccount', 'notes']
      break
    case 'Receivable':
      fields = ['amount', 'date', 'status', 'person', 'account', 'dueDate', 'notes']
      break
    case 'Repayment Received':
      fields = ['amount', 'date', 'status', 'receivable', 'notes']
      break
    case 'Refund':
      fields = ['amount', 'date', 'status', 'account', 'dueDate', 'actualDate', 'notes']
      break
    default:
      fields = ['amount', 'date', 'status', 'account', 'paymentMethod', 'dueDate', 'notes']
  }
  if (canHaveTag(type, flow)) fields = [...fields, 'tag']
  const invests = investmentEntry(type, flow)
  // The holding says where the money goes or comes from, so a person or a typed source is not asked for as well.
  const named = INVESTMENT_RETURN_ENTRIES.some((name) => name.toLowerCase() === type.trim().toLowerCase())
  if (invests) fields = ['investment', ...fields.filter((field) => field !== 'person' && !(named && field === 'source'))]
  if (PAID_KINDS.includes(kind) && status === 'paid') fields = [...fields, 'actualDate']
  else if (status !== 'received') fields = fields.filter((field) => field !== 'actualDate')
  return fields
}

/** Whether an entry is a bill that Family shares unless it is kept private. A card shares its purchases when it is selected. */
export function isSharedBill(type: string, flow: Flow = ''): boolean {
  return ['Expense', 'Other Payment', 'custom'].includes(resolveType(type, flow)) && investmentEntry(type, flow) === null
}

/** Whether an entry can say who it was for: everything that Insights counts as spending. */
export function canHaveTag(type: string, flow: Flow = ''): boolean {
  return isSharedBill(type, flow) || resolveType(type, flow) === 'Card Expense'
}

/** Where an entry of this type is kept, for those that can be private. EMIs and card bills belong to a loan or card. */
export function privateTable(type: string, flow: Flow = ''): 'expenses' | 'income_entries' | 'receivables' | 'account_transfers' | null {
  const kind = resolveType(type, flow)
  if (kind === 'Transfer') return 'account_transfers'
  if (kind === 'Receivable') return 'receivables'
  if (kind === 'Income' || kind === 'Investment Credit' || kind === 'Refund') return 'income_entries'
  return kind === 'Loan EMI' || kind === 'Card Bill Payment' || kind === 'Repayment Received' ? null : 'expenses'
}

/** Where a saved entry is kept, by what the form edits. */
export const PRIVATE_TABLES = { expense: 'expenses', income: 'income_entries', receivable: 'receivables', transfer: 'account_transfers', 'card-payment': 'card_statement_payments' } as const

/** Kinds whose own payment is recorded when they are marked paid. */
const PAID_KINDS: string[] = ['Expense', 'Other Payment', 'custom']

/** The day an entry marked paid was paid, unless another is chosen: a new entry's own date once it has come, and otherwise today. */
export function paidOn(draft: Pick<EntryDraft, 'actualDate' | 'date'>, isNew: boolean, today: string): string {
  return draft.actualDate || (isNew && draft.date && draft.date < today ? draft.date : today)
}

export function validateEntry(draft: EntryDraft): string[] {
  const errors: string[] = []
  const kind = resolveType(draft.type, draft.flow)
  if (!draft.type.trim()) errors.push('Choose a kind.')
  if (!/^\d+(\.\d{1,2})?$/.test(draft.amount.trim()) || Number(draft.amount) <= 0) errors.push('Enter an amount.')
  if (kind === 'Loan EMI' && !draft.loan) errors.push('Choose a loan.')
  if ((kind === 'Card Expense' || kind === 'Card Bill Payment') && !draft.card.trim()) errors.push('Choose a card.')
  if (kind === 'Transfer') {
    if (!draft.account) errors.push('Choose the account the money came from.')
    if (!draft.toAccount) errors.push('Choose the account the money went to.')
    else if (draft.account === draft.toAccount) errors.push('Choose two different accounts.')
  }
  if (kind === 'Receivable' && !draft.person.trim()) errors.push('Enter a person or vendor.')
  if (kind === 'Repayment Received') {
    if (!draft.receivable) errors.push('Choose the receivable this repayment settles.')
  }
  if (draft.investment === NEW_INVESTMENT && !draft.investmentName.trim()) errors.push('Enter a name for the new investment.')
  return errors
}
