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
] as const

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
  | 'tenure'
  | 'rate'
  | 'person'
  | 'receivable'
  | 'source'
  | 'actualDate'

export type EntryDraft = {
  type: string
  description: string
  amount: string
  date: string
  status: string
  category: string
  notes: string
  paymentMethod: string
  dueDate: string
  card: string
  bank: string
  billDate: string
  statementRef: string
  loan: string
  loanType: string
  lender: string
  account: string
  tenure: string
  rate: string
  person: string
  receivable: string
  source: string
  actualDate: string
}

export function emptyDraft(type = 'Expense', date = ''): EntryDraft {
  return {
    type,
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
    tenure: '',
    rate: '',
    person: '',
    receivable: '',
    source: '',
    actualDate: '',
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
}

export function canonicalType(value: string): LedgerType | 'custom' {
  const trimmed = value.trim()
  const alias = KIND_ALIASES[trimmed.toLowerCase()]
  if (alias) return alias
  if (EXPENSE_KINDS.some((kind) => kind.toLowerCase() === trimmed.toLowerCase())) return 'Expense'
  return isLedgerType(trimmed) ? trimmed : 'custom'
}

export function displayKind(value: string): string {
  const match = ENTRY_KINDS.find((kind) => kind.toLowerCase() === value.trim().toLowerCase())
  return match ?? value.trim()
}

export function defaultStatus(type: string): string {
  const kind = canonicalType(type)
  if (kind === 'Income' || kind === 'Investment Credit' || kind === 'Refund') return 'expected'
  if (kind === 'Loan EMI' || kind === 'Card Bill Payment') return 'pending'
  if (kind === 'Repayment Received') return 'received'
  return 'pending'
}

export function visibleFields(type: string, status: string): FieldKey[] {
  const kind = canonicalType(type)
  let fields: FieldKey[]
  switch (kind) {
    case 'Expense':
    case 'Other Payment':
      fields = ['amount', 'date', 'status', 'person', 'account', 'paymentMethod', 'dueDate', 'notes']
      break
    case 'Card Expense':
      fields = ['amount', 'date', 'status', 'person', 'card', 'billDate', 'dueDate', 'notes']
      break
    case 'Card Bill Payment':
      fields = ['amount', 'date', 'status', 'card', 'account', 'statementRef', 'notes']
      break
    case 'Loan EMI':
      fields = ['amount', 'dueDate', 'status', 'loan', 'notes']
      break
    case 'Income':
    case 'Investment Credit':
      fields = ['amount', 'date', 'status', 'account', 'source', 'actualDate', 'notes']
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
  if (status !== 'received') fields = fields.filter((field) => field !== 'actualDate')
  return fields
}

export function validateEntry(draft: EntryDraft): string[] {
  const errors: string[] = []
  const kind = canonicalType(draft.type)
  if (!draft.type.trim()) errors.push('Choose a kind.')
  if (!/^\d+(\.\d{1,2})?$/.test(draft.amount.trim()) || Number(draft.amount) <= 0) errors.push('Enter an amount.')
  if (kind === 'Loan EMI' && !draft.loan) errors.push('Choose a loan.')
  if ((kind === 'Card Expense' || kind === 'Card Bill Payment') && !draft.card.trim()) errors.push('Enter a card name.')
  if (kind === 'Receivable' && !draft.person.trim()) errors.push('Enter a person.')
  if (kind === 'Repayment Received') {
    if (!draft.receivable) errors.push('Choose the receivable this repayment settles.')
  }
  return errors
}

export type CashRole = 'cash_expense' | 'card_purchase' | 'card_payment' | 'emi' | 'lending' | 'repayment' | 'income' | 'other_out'

export function cashRole(type: string): CashRole {
  switch (canonicalType(type)) {
    case 'Card Expense':
      return 'card_purchase'
    case 'Card Bill Payment':
      return 'card_payment'
    case 'Loan EMI':
      return 'emi'
    case 'Receivable':
      return 'lending'
    case 'Repayment Received':
      return 'repayment'
    case 'Income':
    case 'Investment Credit':
    case 'Refund':
      return 'income'
    case 'Other Payment':
      return 'other_out'
    default:
      return 'cash_expense'
  }
}

export const PROJECTION_LINE = 'Projected closing is the opening balance plus expected credits, minus expected cash outflows. A card purchase is not cash. Paying the card bill is cash, not a second expense. Lending is cash out and a receivable, not an expense. A repayment is cash in, not income. An EMI is cash out, not an expense.'
