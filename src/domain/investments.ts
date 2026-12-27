import { formatPaise, parsePaise } from './money'

export type InvestmentKind = 'fd' | 'rd' | 'sip' | 'stocks' | 'crypto' | 'bonds' | 'nsc' | 'ppf' | 'epf' | 'other'

export type InvestmentField = 'institution' | 'units' | 'monthlyAmount' | 'annualRate' | 'startedOn' | 'maturesOn' | 'maturityAmount'

/**
 * The sections a person can add, the ledger entry type that puts money into each, and the details worth keeping for it.
 * The entry names are also categories, added by 20261227090000_investments.sql.
 */
export const INVESTMENT_KINDS: {
  id: InvestmentKind
  label: string
  entry: string
  nameLabel: string
  example: string
  investedLabel: string
  fields: Partial<Record<InvestmentField, string>>
}[] = [
  { id: 'fd', label: 'Fixed deposits (FD)', entry: 'Fixed deposit (FD)', nameLabel: 'Deposit name', example: 'e.g. SBI 2 year FD', investedLabel: 'Amount deposited', fields: { institution: 'Bank', annualRate: 'Interest rate (% a year)', startedOn: 'Opened on', maturesOn: 'Matures on', maturityAmount: 'Maturity amount' } },
  { id: 'rd', label: 'Recurring deposits (RD)', entry: 'Recurring deposit (RD)', nameLabel: 'Deposit name', example: 'e.g. Post office RD', investedLabel: 'Deposited so far', fields: { institution: 'Bank', monthlyAmount: 'Monthly deposit', annualRate: 'Interest rate (% a year)', startedOn: 'Opened on', maturesOn: 'Matures on', maturityAmount: 'Maturity amount' } },
  { id: 'sip', label: 'Mutual funds and SIPs', entry: 'Mutual fund / SIP', nameLabel: 'Fund name', example: 'e.g. Nifty 50 index fund', investedLabel: 'Invested so far', fields: { institution: 'Fund house or app', monthlyAmount: 'Monthly SIP', units: 'Units held', startedOn: 'Started on' } },
  { id: 'stocks', label: 'Stocks and equity', entry: 'Stocks / equity', nameLabel: 'Company or portfolio', example: 'e.g. Infosys, or all shares in one app', investedLabel: 'Invested so far', fields: { institution: 'Broker', units: 'Shares held' } },
  { id: 'crypto', label: 'Crypto', entry: 'Crypto', nameLabel: 'Coin or wallet', example: 'e.g. Bitcoin', investedLabel: 'Invested so far', fields: { institution: 'Exchange or wallet', units: 'Quantity held' } },
  { id: 'bonds', label: 'Bonds', entry: 'Bonds', nameLabel: 'Bond name', example: 'e.g. RBI floating rate bond', investedLabel: 'Amount invested', fields: { institution: 'Issuer or broker', units: 'Bonds held', annualRate: 'Coupon rate (% a year)', startedOn: 'Bought on', maturesOn: 'Matures on', maturityAmount: 'Maturity amount' } },
  { id: 'nsc', label: 'National Savings Certificates (NSC)', entry: 'NSC', nameLabel: 'Certificate name', example: 'e.g. NSC 2026', investedLabel: 'Amount invested', fields: { institution: 'Post office or bank', annualRate: 'Interest rate (% a year)', startedOn: 'Issued on', maturesOn: 'Matures on', maturityAmount: 'Maturity amount' } },
  { id: 'ppf', label: 'Public Provident Fund (PPF)', entry: 'PPF', nameLabel: 'Account name', example: 'e.g. My PPF', investedLabel: 'Deposited so far', fields: { institution: 'Bank or post office', annualRate: 'Interest rate (% a year)', startedOn: 'Opened on', maturesOn: 'Matures on' } },
  { id: 'epf', label: 'Provident fund (EPF / PF)', entry: 'EPF / PF', nameLabel: 'Account name', example: 'e.g. EPF, current employer', investedLabel: 'Contributed so far', fields: { institution: 'Employer', monthlyAmount: 'Monthly contribution', annualRate: 'Interest rate (% a year)' } },
  { id: 'other', label: 'Other investments', entry: 'Other investment', nameLabel: 'Investment name', example: 'e.g. Gold coins', investedLabel: 'Invested so far', fields: { institution: 'Held with', units: 'Quantity held', annualRate: 'Interest rate (% a year)', startedOn: 'Started on', maturesOn: 'Matures on', maturityAmount: 'Maturity amount' } },
]

/** Ready-made sections. They are kept as section names under 'other'. */
export const NAMED_SECTIONS = ['Gold', 'National Pension System (NPS)', 'Sukanya Samriddhi', 'Senior Citizens’ Savings Scheme', 'Kisan Vikas Patra (KVP)']
/** Those that stay locked for years. */
export const LOCKED_SECTIONS = NAMED_SECTIONS.slice(1)

export const WITHDRAWAL_ENTRY = 'Investment withdrawal'
/** Money an investment pays out. A withdrawal takes from its value; the others do not. */
export const INVESTMENT_RETURN_ENTRIES = ['Dividend', 'Investment interest', WITHDRAWAL_ENTRY] as const
export const INVESTMENT_ENTRY_KINDS = INVESTMENT_KINDS.map((kind) => kind.entry)

const plain = (value: string) => value.trim().toLowerCase()

/** Other names people already use for the same entries. */
const ENTRY_ALIASES: Record<string, InvestmentKind> = {
  fd: 'fd', 'fixed deposit': 'fd', 'fixed deposits': 'fd',
  rd: 'rd', 'recurring deposit': 'rd', 'recurring deposits': 'rd',
  sip: 'sip', 'mutual fund': 'sip', 'mutual funds': 'sip', 'mutual fund sip': 'sip',
  stock: 'stocks', stocks: 'stocks', share: 'stocks', shares: 'stocks', equity: 'stocks', equities: 'stocks',
  cryptocurrency: 'crypto', bitcoin: 'crypto',
  bond: 'bonds',
  epf: 'epf', pf: 'epf', 'provident fund': 'epf',
  investment: 'other', investments: 'other',
}

/** The kind of investment an entry type puts money into, or null when it is not one. */
export function investmentKindOf(type: string): InvestmentKind | null {
  const name = plain(type)
  return INVESTMENT_KINDS.find((kind) => plain(kind.entry) === name)?.id ?? (Object.hasOwn(ENTRY_ALIASES, name) ? ENTRY_ALIASES[name] : null)
}

const RETURNS = new Set([...INVESTMENT_RETURN_ENTRIES.map(plain), 'dividends', 'investment credit', 'investment'])

export function isInvestmentReturn(type: string): boolean {
  return RETURNS.has(plain(type))
}

/** Every name, in small letters, that investmentKindOf and isInvestmentReturn accept. The database looks for these. */
export const INVESTED_NAMES = [...INVESTMENT_ENTRY_KINDS.map(plain), ...Object.keys(ENTRY_ALIASES)]
export const RETURN_NAMES = [...RETURNS]

export type Investment = {
  id: string
  kind: InvestmentKind
  /** The person's own section name. Only for kind 'other'. */
  section: string
  name: string
  institution: string
  /** Paid in and worth, both as on valuedOn. The value is null until one is entered. */
  invested: string
  currentValue: string | null
  valuedOn: string
  /** When those figures were typed in. */
  valuedAt: string
  units: string
  annualRate: string
  monthlyAmount: string
  startedOn: string
  maturesOn: string
  maturityAmount: string
  notes: string
  enabled: boolean
}

export function sectionLabel(investment: Pick<Investment, 'kind' | 'section'>): string {
  return (investment.kind === 'other' && investment.section) || INVESTMENT_KINDS.find((kind) => kind.id === investment.kind)!.label
}

export type InvestmentEntry = {
  id: string
  table: 'expense' | 'income'
  kind: 'paid-in' | 'withdrawn' | 'return'
  type: string
  notes: string
  /** The entry's own date. */
  date: string
  amount: string
  /** What has actually been paid or received, in paise. */
  settled: bigint
  status: string
  investmentId: string | null
  /** The section an entry that pays in belongs to, from its type or category. */
  section: InvestmentKind | null
}

/** Money that has moved, for entries that belong to a holding. */
export type InvestmentMovement = {
  entryId: string
  investmentId: string
  kind: 'paid-in' | 'withdrawn'
  amount: bigint
  /** The day the money counts from. */
  day: string
  recordedAt: string
  /** When the entry itself was first saved. Empty when that says nothing about when the money moved. */
  enteredAt: string
  /** The person said that the holding's figures already have this money in them. */
  included: boolean
}

export type EntryLinks = {
  expenses: Map<string, { investmentId: string; enteredAt: string; included: boolean }>
  income: Map<string, { investmentId: string; included: boolean }>
}

type ExpenseLike = { id: string; name: string; categoryName: string; paymentMethod: string; amount: string; amountPaid: string; billingDate: string; notes: string | null; status: string }
type IncomeLike = { id: string; source: string; categoryName: string; description: string | null; notes: string | null; expectedAmount: string; actualAmount: string | null; expectedDate: string; actualDate: string | null; status: string; updatedAt: string }
type PaymentLike = { expenseId: string; amount: string; paymentDate: string; recordedAt: string }

/** Every ledger entry that is about investments, newest first, and the money each linked one has moved. */
export function investmentEntries(expenses: ExpenseLike[], income: IncomeLike[], payments: PaymentLike[], links: EntryLinks): { entries: InvestmentEntry[]; movements: InvestmentMovement[] } {
  const entries: InvestmentEntry[] = []
  const movements: InvestmentMovement[] = []
  const paymentsOf = new Map<string, PaymentLike[]>()
  for (const payment of payments) paymentsOf.set(payment.expenseId, [...(paymentsOf.get(payment.expenseId) ?? []), payment])
  const note = (text: string | null, type: string) => (text && plain(text) !== plain(type) ? text.trim() : '')

  for (const expense of expenses) {
    const link = links.expenses.get(expense.id)
    if (expense.paymentMethod === 'credit_card' || (!link && !investmentKindOf(expense.name) && !investmentKindOf(expense.categoryName))) continue
    entries.push({ id: expense.id, table: 'expense', kind: 'paid-in', type: expense.name, notes: note(expense.notes, expense.name), date: expense.billingDate, amount: expense.amount, settled: parsePaise(expense.amountPaid), status: expense.status, investmentId: link?.investmentId ?? null, section: investmentKindOf(expense.name) ?? investmentKindOf(expense.categoryName) })
    if (!link) continue
    for (const payment of paymentsOf.get(expense.id) ?? []) {
      // Marking an entry paid dates the payment that day, so an entry for an earlier day keeps its own date.
      const day = payment.paymentDate < expense.billingDate ? payment.paymentDate : expense.billingDate
      movements.push({ entryId: expense.id, investmentId: link.investmentId, kind: 'paid-in', amount: parsePaise(payment.amount), day, recordedAt: payment.recordedAt, enteredAt: link.enteredAt, included: link.included })
    }
  }
  for (const entry of income) {
    const link = links.income.get(entry.id)
    const investmentId = link?.investmentId ?? null
    if (!investmentId && !isInvestmentReturn(entry.source) && !isInvestmentReturn(entry.categoryName)) continue
    const withdrawn = [entry.source, entry.categoryName].some((name) => plain(name) === plain(WITHDRAWAL_ENTRY))
    const received = entry.status === 'received'
    const amount = (received && entry.actualAmount) || entry.expectedAmount
    const day = (received && entry.actualDate) || entry.expectedDate
    const settled = received ? parsePaise(amount) : 0n
    entries.push({ id: entry.id, table: 'income', kind: withdrawn ? 'withdrawn' : 'return', type: entry.source, notes: note(entry.notes || entry.description, entry.source), date: day, amount, settled, status: entry.status, investmentId, section: null })
    if (link && withdrawn && settled > 0n) movements.push({ entryId: entry.id, investmentId: link.investmentId, kind: 'withdrawn', amount: settled, day, recordedAt: entry.updatedAt, enteredAt: '', included: link.included })
  }
  return { entries: entries.sort((left, right) => right.date.localeCompare(left.date)), movements }
}

/**
 * Whether money moved after the figures on a holding were entered. Those figures already include everything up to their date,
 * so an older entry typed in later is not added again. An entry that was still unpaid when they were entered does count once paid.
 * An entry the person marked as already included never counts.
 */
export function movedSince(investment: Pick<Investment, 'valuedOn' | 'valuedAt'>, movement: Pick<InvestmentMovement, 'day' | 'recordedAt' | 'enteredAt' | 'included'>): boolean {
  if (movement.included) return false
  if (movement.day > investment.valuedOn) return true
  const valuedAt = Date.parse(investment.valuedAt)
  if (Date.parse(movement.recordedAt) <= valuedAt) return false
  return movement.day === investment.valuedOn || (movement.enteredAt !== '' && Date.parse(movement.enteredAt) < valuedAt)
}

/**
 * A first guess at whether an entry is money the person has already typed in for the holding: the same day as its figures,
 * or the whole amount invested within a week of them, as when a deposit is added first and its payment is entered later.
 */
export function likelyIncluded(investment: Pick<Investment, 'invested' | 'valuedOn'>, entry: { day: string; amount: string; paysIn: boolean }): boolean {
  if (entry.day === investment.valuedOn) return true
  const days = (Date.parse(entry.day) - Date.parse(investment.valuedOn)) / 86_400_000
  return entry.paysIn && days > 0 && days <= 7 && Number(entry.amount) > 0 && Number(entry.amount) === Number(investment.invested)
}

/** An investment of the same section and name that the person already has. */
export function sameHolding(investments: Investment[], kind: InvestmentKind, name: string): Investment | undefined {
  return investments.find((investment) => investment.enabled && investment.kind === kind && plain(investment.name) === plain(name))
}

export type HoldingFigures = {
  invested: bigint
  value: bigint
  /** False while the holding has no value of its own and counts at the amount invested. */
  valued: boolean
  /** Net change from entries since the figures were last entered. */
  since: bigint
}

/** What a holding stands at today: its entered figures plus the linked entries since. A withdrawal takes the same share of both. */
export function holdingFigures(investment: Investment, movements: InvestmentMovement[]): HoldingFigures {
  const entered = parsePaise(investment.invested)
  const start = investment.currentValue === null ? entered : parsePaise(investment.currentValue)
  let invested = entered
  let value = start
  const later = movements
    .filter((movement) => movement.investmentId === investment.id && movedSince(investment, movement))
    .sort((left, right) => left.day.localeCompare(right.day) || (left.kind === 'paid-in' ? -1 : 0) - (right.kind === 'paid-in' ? -1 : 0))
  for (const movement of later) {
    if (movement.kind === 'paid-in') {
      invested += movement.amount
      value += movement.amount
    } else {
      const taken = movement.amount < value ? movement.amount : value
      if (value > 0n) invested -= (invested * taken) / value
      value -= taken
    }
  }
  return { invested, value, valued: investment.currentValue !== null, since: value - start }
}

export type PeriodTotals = { paidIn: bigint; returns: bigint; withdrawn: bigint; pending: bigint }

/** Money that has moved in the entries given, and what is still to be paid in. */
export function periodTotals(entries: InvestmentEntry[]): PeriodTotals {
  const totals: PeriodTotals = { paidIn: 0n, returns: 0n, withdrawn: 0n, pending: 0n }
  for (const entry of entries) {
    if (entry.kind === 'paid-in') {
      totals.paidIn += entry.settled
      const left = parsePaise(entry.amount) - entry.settled
      if (left > 0n) totals.pending += left
    } else totals[entry.kind === 'return' ? 'returns' : 'withdrawn'] += entry.settled
  }
  return totals
}

/** One payment out of an account that went into an investment, dated by the day it was paid. */
export type InvestedPayment = { expenseId: string; accountId: string; amount: bigint; day: string; type: string }

/**
 * The expense payments that are investments rather than spending. A linked holding decides the type, so a person's own
 * section such as Gold keeps its name. Card purchases are left out because they are not cash paid.
 */
export function investedPayments(expenses: ExpenseLike[], payments: (PaymentLike & { accountId: string })[], links: EntryLinks, investments: Investment[]): InvestedPayment[] {
  const holdings = new Map(investments.map((investment) => [investment.id, investment]))
  const types = new Map(investmentEntries(expenses, [], payments, links).entries.map((entry) => {
    const holding = entry.investmentId ? holdings.get(entry.investmentId) : undefined
    return [entry.id, sectionLabel(holding ?? { kind: entry.section ?? 'other', section: '' })]
  }))
  return payments.flatMap((payment) => {
    const type = types.get(payment.expenseId)
    return type ? [{ expenseId: payment.expenseId, accountId: payment.accountId, amount: parsePaise(payment.amount), day: payment.paymentDate, type }] : []
  })
}

/** Invested money paid from start to end, and the expenses paid in the same dates without it. The two add up to `expensesPaid`. */
export function splitInvested(report: { start: string; end: string; expensesPaid: string }, invested: InvestedPayment[]): { invested: string; spent: string } {
  const total = invested.reduce((sum, payment) => payment.day >= report.start && payment.day <= report.end ? sum + payment.amount : sum, 0n)
  return { invested: formatPaise(total), spent: formatPaise(parsePaise(report.expensesPaid) - total) }
}
