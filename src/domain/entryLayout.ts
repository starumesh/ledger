import { canonicalType, investmentEntry, resolveType, type EntryOption, type FieldKey } from './ledger'

/** The order of the fields in the entry form. Fields next to each other share a row. */
const FIELD_ORDER: FieldKey[] = ['amount', 'notes', 'investment', 'card', 'loan', 'receivable', 'account', 'toAccount', 'person', 'source', 'date', 'category', 'billDate', 'dueDate', 'status', 'actualDate', 'description']
/** Where the money comes from or goes to. */
const PARTIES: FieldKey[] = ['card', 'loan', 'receivable', 'account', 'toAccount', 'person', 'source']

/**
 * The rows of the entry form: two fields each, or one that fills the row, so that no row is left half empty.
 * With an odd number of fields, the last one fills its row. When there is only one account, card or the like, that one does instead, which keeps the dates together.
 */
export function entryRows(fields: FieldKey[]): FieldKey[][] {
  const sorted = [...fields].sort((left, right) => FIELD_ORDER.indexOf(left) - FIELD_ORDER.indexOf(right))
  const top: FieldKey[] = sorted.filter((field) => field === 'amount' || field === 'notes')
  const rest = sorted.filter((field) => !top.includes(field) && field !== 'investment')
  const rows: FieldKey[][] = [top, ...(fields.includes('investment') ? [['investment' as const]] : [])]
  if (rest.length % 2 === 1 && !PARTIES.includes(rest[1])) rows.push([rest.shift()!])
  for (let at = 0; at < rest.length; at += 2) rows.push(rest.slice(at, at + 2))
  return rows.filter((row) => row.length > 0)
}

const GROUPS = ['Spending', 'Income', 'Cards and loans', 'Investments', 'Lending and transfers'] as const

function groupOf({ name, flow }: EntryOption): (typeof GROUPS)[number] {
  const kind = resolveType(name, flow)
  if (investmentEntry(name, flow) || (kind === 'Investment Credit' && canonicalType(name) === kind)) return 'Investments'
  if (kind === 'Card Expense' || kind === 'Card Bill Payment' || kind === 'Loan EMI') return 'Cards and loans'
  if (kind === 'Receivable' || kind === 'Repayment Received' || kind === 'Transfer') return 'Lending and transfers'
  return kind === 'Income' || kind === 'Refund' ? 'Income' : 'Spending'
}

/** The entry types to choose from, sorted into groups. Each group keeps the order of `options`, and empty ones are left out. */
export function optionGroups(options: EntryOption[]): { name: string; options: EntryOption[] }[] {
  return GROUPS.map((name) => ({ name, options: options.filter((option) => groupOf(option) === name) })).filter((group) => group.options.length > 0)
}
