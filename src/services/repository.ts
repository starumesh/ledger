import type { Pot, PotBook, PotMove } from '../domain/pots'
import type { Cadence, RecurringMarks, RecurringRule } from '../domain/recurring'
import { readLaunchScreen, type LaunchScreen } from '../domain/launch'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { owedEmis, type UnpaidEmi } from '../domain/reminders'
import { formatPaise, parsePaise } from '../domain/money'
import { readLegacyBundle, legacyExpenseKey, planImport } from '../domain/importPlan'
import type { EntryLinks, Investment } from '../domain/investments'
import type { Balances, InvestmentHistory, InvestmentValue } from '../domain/netWorth'
import type { StatementUpload } from '../domain/statements'
import { normalizeUsername } from '../domain/authIdentity'
import { classifyAuthFailure, signupSessionDecision, type AuthFunctionBody } from '../domain/authRules'
import { AppError, lacksPurchaseDate, mapSupabaseError } from './errors'
import { currentMonthStart, localDay, todayIso } from '../lib/format'
import { getSupabase, supabaseSignedOut, supabaseWithToken } from './supabaseClient'

export type Profile = {
  id: string
  username: string
  email: string
  displayName: string
  preferredCurrency: string
  timezone: string
}

export type Category = { id: string; name: string; kind: 'income' | 'expense'; enabled: boolean; isSystem: boolean }
export type Account = {
  id: string
  name: string
  kind: 'cash' | 'bank' | 'upi'
  openingBalance: string
  openingOn: string
  enabled: boolean
}
/** Which parts of the screens show, plus the launch screen, which is kept with them. */
export type Widgets = { [key: string]: boolean | string }

export type ExpenseRow = {
  id: string
  name: string
  categoryId: string | null
  categoryName: string
  accountId: string | null
  cardId: string | null
  personName: string | null
  amount: string
  amountPaid: string
  paymentMethod: string
  /** Undefined until the card purchase date migration has been applied. */
  purchaseDate?: string | null
  billingDate: string
  dueDate: string | null
  paymentDate: string | null
  notes: string | null
  status: string
  updatedAt: string
  ledgerKind: string | null
  recurringRuleId: string | null
}

export type IncomeRow = {
  id: string
  source: string
  description: string | null
  categoryId: string | null
  categoryName: string
  accountId: string | null
  expectedAmount: string
  actualAmount: string | null
  expectedDate: string
  actualDate: string | null
  notes: string | null
  status: string
  updatedAt: string
  ledgerKind: string | null
}

export type CardRow = {
  id: string
  name: string
  bank: string
  creditLimit: string
  billingDay: number
  dueDay: number
  enabled: boolean
  purchases: string
  payments: string
  outstanding: string
  availableLimit: string
  statementDues: string
}

export type StatementRow = {
  id: string
  cardId: string
  statementDate: string
  dueDate: string
  totalDue: string
  minimumDue: string
  amountPaid: string
}

export type LoanRow = {
  id: string
  name: string
  lender: string
  loanAccount: string | null
  loanType: string
  originalAmount: string
  annualInterestRate: string
  startDate: string
  endDate: string
  tenureMonths: number
  emiAmount: string
  emiStartDate: string
  emiDueDay: number
  status: string
  foreclosureAmount: string | null
  foreclosureDate: string | null
  emisPaid: number
  emisRemaining: number
  outstandingPrincipal: string
  unpaidEmiSum: string
}

export type InstallmentRow = {
  id: string
  loanId: string
  loanName: string
  lender: string
  installmentNumber: number
  dueDate: string
  openingPrincipal: string
  principalComponent: string
  interestComponent: string
  emiAmount: string
  closingPrincipal: string
  amountPaid: string
  paymentDate: string | null
  status: string
  isOverdue: boolean
}

export type EmiTrackerRow = {
  id: string
  loanId: string
  loanName: string
  lender: string
  emiAmount: string
  dueDate: string
  installmentNumber: number
  totalEmis: number
  emisPaid: number
  emisRemaining: number
  outstandingPrincipal: string
  amountPaid: string
  paymentDate: string | null
  status: string
}

export type ReceivableRow = {
  id: string
  personName: string
  accountId: string
  amountLent: string
  amountRepaid: string
  outstanding: string
  dateLent: string
  expectedRepaymentDate: string | null
  notes: string | null
  status: string
  updatedAt: string
}

export type RepaymentRow = { id: string; receivableId: string; amount: string; paymentDate: string; notes: string | null }

export type Report = {
  start: string
  end: string
  asOf: string
  openingBalance: string
  expectedIncome: string
  incomeReceived: string
  expensesPaid: string
  expensesUpcoming: string
  expensesOverdue: string
  cardPurchases: string
  cardDues: string
  cardPayments: string
  emisDue: string
  emiPayments: string
  loanOutstandingPrincipal: string
  receivablesOutstanding: string
  expectedRepayments: string
  repaymentsReceived: string
  actualAvailableCash: string
  actualNet: string
  emiInterest: string
  emiPrincipal: string
  projection: {
    opening: string
    income: string
    cashExpenses: string
    lateExpenses: string
    emis: string
    lateEmis: string
    cardDues: string
    lateCard: string
    lending: string
    repayments: string
    closing: string
  }
  emiSummary: {
    countDue: number
    amountDue: string
    countPaid: number
    amountPaid: string
    amountPending: string
    overdueCount: number
    activeLoans: number
    outstandingPrincipal: string
    remainingInstallments: number
  }
  upcoming: { kind: string; label: string; amount: string; dueDate: string; status: string }[]
}

export function db(): SupabaseClient {
  const client = getSupabase()
  if (!client) throw new AppError('Ledger is not available right now. Please try again later.', 'config')
  return client
}

export async function call<T>(query: unknown): Promise<T> {
  const result = await (query as Promise<{ data: T | null; error: { message?: string; code?: string } | null }>)
  if (result.error) throw mapSupabaseError(result.error)
  return result.data as T
}

type Rows<T> = { data: T[] | null; error: { message?: string; code?: string } | null }

/** Requests give back at most 1,000 rows at a time. */
const PAGE = 1000

/**
 * Reads every row of a list that keeps growing, in the shape a single request gives back. `list` starts the same request
 * each time. It goes by id, so an entry added or deleted meanwhile cannot make another one be missed or counted twice.
 */
export async function everyRow<T extends { id: string } = any>(list: () => unknown): Promise<Rows<T>> {
  type Query = { order: (column: string) => Query; gt: (column: string, value: string) => Query; limit: (count: number) => PromiseLike<Rows<T>> }
  const rows: T[] = []
  for (;;) {
    const query = (list() as Query).order('id')
    const { data, error } = await (rows.length ? query.gt('id', rows[rows.length - 1].id) : query).limit(PAGE)
    if (error) return { data: null, error }
    rows.push(...(data ?? []))
    if ((data ?? []).length < PAGE) return { data: rows, error: null }
  }
}

/** Newest first, with rows that have no date before the rest. */
export const newestFirst = <T>(rows: T[], date: (row: T) => string | null) => rows.sort((left, right) => (date(right) ?? '9999').localeCompare(date(left) ?? '9999'))

export async function currentSession(): Promise<Session | null> {
  const { data, error } = await db().auth.getSession()
  if (error) throw mapSupabaseError(error)
  return data.session
}

export function watchSession(onChange: (session: Session | null, event: string) => void): () => void {
  const { data } = db().auth.onAuthStateChange((event, session) => onChange(session, event))
  return () => data.subscription.unsubscribe()
}

async function invokeAuth(name: 'username-signup' | 'username-login', body: Record<string, string>, client = db()): Promise<{ payload: AuthFunctionBody; message?: string; status: number | null }> {
  const { data, error } = await client.functions.invoke(name, { body })
  let payload: AuthFunctionBody = data && typeof data === 'object' ? { ...(data as AuthFunctionBody) } : null
  const context = (error as { context?: { status?: number; clone?: () => { json: () => Promise<AuthFunctionBody>; text: () => Promise<string> } } } | null)?.context
  const status = typeof context?.status === 'number' ? context.status : null
  if (context?.clone) {
    const copy = context.clone()
    try {
      const parsed = await copy.json()
      if (parsed && typeof parsed === 'object') payload = { ...(payload ?? {}), ...parsed }
    } catch {
      try {
        const text = await context.clone().text()
        if (text.trim()) payload = { ...(payload ?? {}), message: text.trim().slice(0, 300) }
      } catch {
        // A non-JSON gateway body is classified from the status instead.
      }
    }
  }
  return { payload, message: error?.message, status }
}

/** Whether the account may use the app yet. Every account may while approvals cannot be stored. */
export async function accountApproved(client = db()): Promise<boolean> {
  const { data, error } = await client.rpc('account_approved')
  if (error && ['PGRST202', '42883'].includes(error.code)) {
    console.warn('Approvals cannot be checked:', error)
    return true
  }
  if (error) throw mapSupabaseError(error)
  return data === true
}

/** `choose_password` means a temporary password was used, so nobody is signed in until a new one is chosen. */
export type SignInResult = 'signed_in' | 'waiting' | 'choose_password'

/** Signs the person in, unless their account still waits for approval. Then nothing is kept on the device. */
async function enter(payload: AuthFunctionBody): Promise<SignInResult> {
  const client = supabaseWithToken(payload?.access_token ?? '')
  if (client && !await accountApproved(client)) return 'waiting'
  localStorage.removeItem(EMAIL_LATER)
  await establishSession(payload)
  return 'signed_in'
}

function establishSession(payload: AuthFunctionBody): Promise<void> {
  return db().auth.setSession({
    access_token: payload?.access_token ?? '',
    refresh_token: payload?.refresh_token ?? '',
  }).then(({ error }) => {
    if (error) throw mapSupabaseError(error)
  })
}

export async function signUp(input: { username: string; password: string; email: string }): Promise<SignInResult> {
  const username = normalizeUsername(input.username)
  const { payload, message, status } = await invokeAuth('username-signup', { username, password: input.password, email: input.email.trim() })
  const decision = signupSessionDecision(payload, message)
  if (decision === 'duplicate_username') throw new AppError('That username is already taken.', 'duplicate_username')
  if (decision === 'session') return enter(payload)
  const failure = classifyAuthFailure({ status, payload, message, functionName: 'username-signup' })
  console.error('Sign-in failed:', { status, code: payload?.code, error: payload?.error, message: payload?.message ?? message })
  throw new AppError(failure.message, failure.code === 'unconfirmed' ? 'session_missing' : failure.code)
}

export async function signInWithUsername(username: string, password: string): Promise<SignInResult> {
  const { payload, message, status } = await invokeAuth('username-login', {
    username: normalizeUsername(username),
    password,
  })
  if (signupSessionDecision(payload, message) === 'session') return enter(payload)
  if (payload?.code === 'choose_password') return 'choose_password'
  const failure = classifyAuthFailure({ status, payload, message, functionName: 'username-login' })
  console.error('Sign-in failed:', { status, code: payload?.code, error: payload?.error, message: payload?.message ?? message })
  throw new AppError(failure.message, failure.code === 'unconfirmed' ? 'session_missing' : failure.code)
}

/** Swaps a temporary password for a new one and signs in with it. Every other device is signed out. */
export async function chooseNewPassword(username: string, temporary: string, password: string): Promise<SignInResult> {
  const { payload, message, status } = await invokeAuth('username-login', { username: normalizeUsername(username), password: temporary, new_password: password })
  if (signupSessionDecision(payload, message) === 'session') return enter(payload)
  const failure = classifyAuthFailure({ status, payload, message, functionName: 'username-login' })
  console.error('Choosing a password failed:', { status, code: payload?.code, error: payload?.error, message: payload?.message ?? message })
  throw new AppError(failure.code === 'failed' && failure.message.startsWith('Could not') ? 'Your new password could not be saved. Please try again.' : failure.message, failure.code)
}

export async function askForHelp(username: string, concern: string): Promise<void> {
  const client = supabaseSignedOut() ?? db()
  const { error } = await client.rpc('ask_for_help', { p_username: normalizeUsername(username), p_concern: concern.trim() })
  if (!error) return
  const mapped = mapSupabaseError(error)
  throw mapped.code === 'network' ? mapped : new AppError('Your request could not be sent. Please try again later.', mapped.code)
}

/** Remembers that someone put off adding an email, until they next sign in. */
const EMAIL_LATER = 'ledger-email-later'
export const emailPutOff = () => localStorage.getItem(EMAIL_LATER) === 'yes'
export const putOffEmail = () => localStorage.setItem(EMAIL_LATER, 'yes')

/** The person's own contact email with most of it hidden, '' when none is saved, or null while emails cannot be stored yet. */
export async function getAccountEmail(): Promise<string | null> {
  const { data, error } = await db().rpc('my_account_email')
  if (error && ['PGRST202', '42883'].includes(error.code)) return null
  if (error) throw mapSupabaseError(error)
  return data ?? ''
}

export async function saveAccountEmail(username: string, password: string, email: string): Promise<void> {
  const { payload, message, status } = await invokeAuth('username-login', { username: normalizeUsername(username), password, email: email.trim() }, supabaseSignedOut() ?? db())
  if (payload?.code === 'email_saved') return
  const failure = classifyAuthFailure({ status, payload, message, functionName: 'username-login' })
  console.error('Saving the email failed:', { status, code: payload?.code, error: payload?.error, message: payload?.message ?? message })
  if (failure.code === 'invalid_login') throw new AppError('That password is not correct.', failure.code)
  const shown = failure.code === 'too_many_tries' || (failure.code === 'failed' && failure.message === 'Enter a valid email address.')
  throw new AppError(shown ? failure.message : 'Your email could not be saved. Please try again later.', failure.code)
}

/** Signs this device out if the account was signed out everywhere, as choosing a new password does. */
export async function checkStillSignedIn(): Promise<void> {
  await db().auth.getUser()
}

export async function signOut(): Promise<void> {
  const { error } = await db().auth.signOut()
  if (error) throw mapSupabaseError(error)
}

export async function getProfile(): Promise<Profile> {
  const { data, error } = await db().from('profiles').select('id, username, email, display_name, preferred_currency, timezone').single()
  if (error) throw mapSupabaseError(error)
  return {
    id: data.id,
    username: data.username,
    email: data.email,
    displayName: data.display_name ?? data.username,
    preferredCurrency: data.preferred_currency,
    timezone: data.timezone,
  }
}

export async function updateProfile(input: { username: string; displayName: string; preferredCurrency: string; timezone: string }): Promise<void> {
  const { error } = await db().from('profiles').update({
    username: input.username.trim().toLowerCase(),
    display_name: input.displayName.trim(),
    preferred_currency: input.preferredCurrency.trim().toUpperCase(),
    timezone: input.timezone.trim(),
  }).eq('id', (await getProfile()).id)
  if (error) throw mapSupabaseError(error)
}

let settingsSaves: Promise<unknown> = Promise.resolve()

/** Runs Settings saves one after another, so the last change wins. Reads wait for them, so the next screen is up to date. */
function saveInOrder<T>(save: () => Promise<T>): Promise<T> {
  const run = settingsSaves.then(save)
  settingsSaves = run.catch(() => undefined)
  return run
}

/** Waits for changes in Settings that are still on their way, so that a screen does not read what was there before. */
export const settingsSaved = (): Promise<unknown> => settingsSaves

export const toCategory = (row: any): Category => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  enabled: row.enabled,
  isSystem: row.is_system,
})

export async function listCategories(): Promise<Category[]> {
  await settingsSaves
  const { data, error } = await db().from('categories').select('id, name, kind, enabled, is_system').order('kind').order('name')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map(toCategory)
}

export function saveCategory(input: { id?: string; name: string; kind: 'income' | 'expense'; enabled: boolean }): Promise<void> {
  const payload = { name: input.name.trim(), kind: input.kind, enabled: input.enabled }
  return saveInOrder(async () => {
    const { error } = input.id
      ? await db().from('categories').update(payload).eq('id', input.id)
      : await db().from('categories').insert(payload)
    if (error) throw mapSupabaseError(error)
  })
}

export const toAccount = (row: any): Account => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  openingBalance: String(row.opening_balance),
  openingOn: row.opening_on,
  enabled: row.enabled,
})

export async function listAccounts(): Promise<Account[]> {
  const { data, error } = await db().from('financial_accounts').select('id, name, kind, opening_balance, opening_on, enabled').order('name')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map(toAccount)
}

export async function saveAccount(input: { id?: string; name: string; kind: Account['kind']; openingBalance: string; openingOn: string; enabled: boolean }): Promise<void> {
  const payload = {
    name: input.name.trim(),
    kind: input.kind,
    opening_balance: input.openingBalance,
    opening_on: input.openingOn,
    enabled: input.enabled,
  }
  const query = input.id
    ? db().from('financial_accounts').update(payload).eq('id', input.id)
    : db().from('financial_accounts').insert(payload)
  const { error } = await query
  if (error) throw mapSupabaseError(error)
}

export async function deleteAccount(id: string): Promise<void> {
  const { error } = await db().from('financial_accounts').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function getWidgets(): Promise<Widgets> {
  await settingsSaves
  const { data, error } = await db().from('dashboard_preferences').select('widgets').single()
  if (error) throw mapSupabaseError(error)
  return data.widgets as Widgets
}

export async function getLaunchScreen(): Promise<LaunchScreen> {
  return readLaunchScreen((await getWidgets()).launchScreen)
}

export function saveLaunchScreen(launchScreen: LaunchScreen): Promise<void> {
  return saveInOrder(async () => {
    const { data, error } = await db().from('dashboard_preferences').select('user_id, widgets').single()
    if (error) throw mapSupabaseError(error)
    const saved = await db().from('dashboard_preferences').update({ widgets: { ...data.widgets, launchScreen } }).eq('user_id', data.user_id)
    if (saved.error) throw mapSupabaseError(saved.error)
  })
}

let newestWidgets: Widgets | null = null

export function saveWidgets(widgets: Widgets): Promise<void> {
  newestWidgets = widgets
  return saveInOrder(async () => {
    // Each save holds every switch, so one that has been overtaken is not needed.
    if (widgets !== newestWidgets) return
    const profile = await getProfile()
    const { error } = await db().from('dashboard_preferences').update({ widgets }).eq('user_id', profile.id)
    if (error) throw mapSupabaseError(error)
  })
}

export async function monthReport(month: string): Promise<Report> {
  return call<Report>(db().rpc('month_report', { p_month: month }))
}

export async function getMonthOpeningBalance(monthStart: string): Promise<string | null> {
  const { data, error } = await db().from('month_opening_balances').select('opening_balance').eq('month_start', monthStart).maybeSingle()
  if (error) throw mapSupabaseError(error)
  return data ? String(data.opening_balance) : null
}

export async function saveMonthOpeningBalance(monthStart: string, amount: string | null): Promise<void> {
  if (amount === null) {
    const { error } = await db().from('month_opening_balances').delete().eq('month_start', monthStart)
    if (error) throw mapSupabaseError(error)
    return
  }
  const { error } = await db().from('month_opening_balances').upsert({ month_start: monthStart, opening_balance: amount }, { onConflict: 'user_id,month_start' })
  if (error) throw mapSupabaseError(error)
}

export async function periodReport(start: string, end: string): Promise<Report> {
  return call<Report>(db().rpc('period_report', { p_start: start, p_end: end }))
}

export async function periodSeries(start: string, end: string): Promise<Report[]> {
  return call<Report[]>(db().rpc('period_series', { p_start: start, p_end: end }))
}

export const toExpense = (row: any): ExpenseRow => ({
  id: row.id,
  name: row.name,
  categoryId: row.category_id,
  categoryName: row.category_name,
  accountId: row.account_id,
  cardId: row.card_id,
  personName: row.person_name ?? null,
  amount: String(row.amount),
  amountPaid: String(row.amount_paid),
  paymentMethod: row.payment_method,
  purchaseDate: row.purchase_date,
  billingDate: row.billing_date,
  dueDate: row.due_date,
  paymentDate: row.payment_date,
  notes: row.notes,
  status: row.derived_status,
  updatedAt: row.updated_at,
  ledgerKind: row.ledger_kind ?? null,
  recurringRuleId: row.recurring_rule_id ?? null,
})

export async function listExpenses(): Promise<ExpenseRow[]> {
  const { data, error } = await everyRow(() => db().from('expenses_v').select('*'))
  if (error) throw mapSupabaseError(error)
  return newestFirst(data ?? [], (row) => row.due_date).map(toExpense)
}

let saveNote = ''

/** What the last save had to leave out, in words for the person. Reading it clears it. */
export function takeSaveNote(): string {
  const note = saveNote
  saveNote = ''
  return note
}

/** True for a failure that only means an entry and its payment cannot be saved in one step yet. */
function lacksSafePayments(error: { code?: string } | null): boolean {
  return error !== null && ['PGRST202', '42883'].includes(error.code ?? '')
}

export async function saveExpense(input: {
  id?: string
  /** For a new entry, an id picked once, so that saving it again after a failure does not add it twice. */
  newId?: string
  name: string
  categoryId: string | null
  accountId: string | null
  cardId: string | null
  personName?: string | null
  amount: string
  paymentMethod: string
  purchaseDate?: string
  billingDate: string
  dueDate: string
  notes: string
  ledgerKind?: string | null
  /** Leave out to keep the saved link, or while the database has no investments yet. */
  investmentId?: string | null
  /** True when the holding's figures already include this money. */
  investmentIncluded?: boolean
  /** Pays what is left of it, in the same step. */
  paid?: { on: string; accountId: string }
}): Promise<string> {
  const payload = {
    name: input.name.trim(),
    category_id: input.categoryId,
    account_id: input.paymentMethod === 'credit_card' ? null : input.accountId,
    card_id: input.paymentMethod === 'credit_card' ? input.cardId : null,
    person_name: input.personName?.trim() || null,
    amount: input.amount,
    payment_method: input.paymentMethod,
    billing_date: input.billingDate,
    due_date: input.dueDate || null,
    notes: input.notes.trim() || null,
    ...(input.investmentId === undefined ? {} : { investment_id: input.investmentId, investment_included: Boolean(input.investmentId && input.investmentIncluded) }),
  }
  const saved = await db().rpc('save_expense', {
    p_id: input.id ?? input.newId ?? crypto.randomUUID(), p_new: !input.id, p_entry: { ...payload, ...(input.purchaseDate ? { purchase_date: input.purchaseDate } : {}) },
    p_paid_on: input.paid?.on ?? null, p_account_id: input.paid?.accountId ?? null,
  })
  if (!lacksSafePayments(saved.error)) {
    if (saved.error) throw mapSupabaseError(saved.error)
    return saved.data as string
  }
  // Until the database has that step, the entry and its payment are saved one after the other.
  const write = async (row: typeof payload & { purchase_date?: string }) => input.id
    ? db().from('expenses').update(row).eq('id', input.id).select('id').single()
    : db().from('expenses').insert(row).select('id').single()
  let { data, error } = await write(input.purchaseDate ? { ...payload, purchase_date: input.purchaseDate } : payload)
  // The entry is kept rather than lost, and the person is told what was left out.
  const dropped = Boolean(error && input.purchaseDate && lacksPurchaseDate(error))
  if (dropped) {
    console.warn('Purchase date not stored:', error)
    ;({ data, error } = await write(payload))
  }
  if (error || !data) throw mapSupabaseError(error ?? {})
  if (dropped) saveNote = 'The entry was saved, but its purchase date was not. It is listed in the month of its card bill.'
  if (input.paid) {
    const before = await listRecordedPayments('expense', data.id)
    const left = parsePaise(input.amount) - before.reduce((sum, payment) => sum + parsePaise(payment.amount), 0n)
    if (left > 0n) await payExpense(data.id, formatPaise(left), input.paid.on, input.paid.accountId)
  }
  return data.id as string
}

export async function deleteExpense(id: string): Promise<void> {
  const { error } = await db().from('expenses').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function payExpense(id: string, amount: string, date: string, accountId: string): Promise<void> {
  await call(db().rpc('record_expense_payment', { p_expense_id: id, p_amount: amount, p_date: date, p_account_id: accountId }))
}

export async function listExpensePayments(): Promise<{ expenseId: string; accountId: string; amount: string; paymentDate: string; recordedAt: string }[]> {
  const { data, error } = await everyRow(() => db().from('expense_payments').select('id, expense_id, account_id, amount, payment_date, created_at'))
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({
    expenseId: row.expense_id,
    accountId: row.account_id,
    amount: String(row.amount),
    paymentDate: row.payment_date,
    recordedAt: row.created_at,
  }))
}

export type RecordedPayment = { id: string; accountId: string; amount: string; paymentDate: string; notes: string }

/** The payments saved against one expense, or the repayments saved against one receivable. */
export async function listRecordedPayments(kind: 'expense' | 'receivable', id: string): Promise<RecordedPayment[]> {
  const { data, error } = kind === 'expense'
    ? await db().from('expense_payments').select('id, account_id, amount, payment_date').eq('expense_id', id)
    : await db().from('receivable_repayments').select('id, account_id, amount, payment_date, notes').eq('receivable_id', id)
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({ id: row.id, accountId: row.account_id, amount: String(row.amount), paymentDate: row.payment_date, notes: 'notes' in row ? String(row.notes ?? '') : '' }))
}

export async function deleteRecordedPayments(kind: 'expense' | 'receivable', ids: string[]): Promise<void> {
  if (!ids.length) return
  const { error } = await db().from(kind === 'expense' ? 'expense_payments' : 'receivable_repayments').delete().in('id', ids)
  if (error) throw mapSupabaseError(error)
}

export const toIncome = (row: any): IncomeRow => ({
  id: row.id,
  source: row.source,
  description: row.description,
  categoryId: row.category_id,
  categoryName: row.category_name,
  accountId: row.account_id,
  expectedAmount: String(row.expected_amount),
  actualAmount: row.actual_amount === null ? null : String(row.actual_amount),
  expectedDate: row.expected_date,
  actualDate: row.actual_date,
  notes: row.notes,
  status: row.derived_status,
  updatedAt: row.updated_at,
  ledgerKind: row.ledger_kind ?? null,
})

export async function listIncome(): Promise<IncomeRow[]> {
  const { data, error } = await everyRow(() => db().from('income_v').select('*'))
  if (error) throw mapSupabaseError(error)
  return newestFirst(data ?? [], (row) => row.expected_date).map(toIncome)
}

export async function saveIncome(input: {
  id?: string
  source: string
  description: string
  categoryId: string | null
  accountId: string | null
  expectedAmount: string
  expectedDate: string
  notes: string
  status: 'expected' | 'received' | 'delayed'
  actualAmount: string | null
  actualDate: string | null
  ledgerKind?: string | null
  /** Leave out to keep the saved link, or while the database has no investments yet. */
  investmentId?: string | null
  /** True when the holding's figures already include this money. */
  investmentIncluded?: boolean
}): Promise<string> {
  const payload = {
    source: input.source.trim(),
    description: input.description.trim() || null,
    category_id: input.categoryId,
    account_id: input.accountId,
    expected_amount: input.expectedAmount,
    expected_date: input.expectedDate,
    notes: input.notes.trim() || null,
    status: input.status,
    actual_amount: input.status === 'received' ? input.actualAmount : null,
    actual_date: input.status === 'received' ? input.actualDate : null,
    ...(input.investmentId === undefined ? {} : { investment_id: input.investmentId, investment_included: Boolean(input.investmentId && input.investmentIncluded) }),
  }
  const { data, error } = input.id
    ? await db().from('income_entries').update(payload).eq('id', input.id).select('id').single()
    : await db().from('income_entries').insert(payload).select('id').single()
  if (error || !data) throw mapSupabaseError(error ?? {})
  return data.id as string
}

export async function deleteIncome(id: string): Promise<void> {
  const { error } = await db().from('income_entries').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function listCards(): Promise<CardRow[]> {
  return call<CardRow[]>(db().rpc('card_overview'))
}

function clampCardDay(day: number | null): number {
  if (!day || day < 1) return 1
  return Math.min(day, 31)
}

export async function saveCard(input: { id?: string; name: string; bank: string; creditLimit: string; billingDay: number | null; dueDay: number | null; enabled: boolean }): Promise<string> {
  const payload = {
    name: input.name.trim(),
    bank: input.bank.trim() || input.name.trim(),
    credit_limit: input.creditLimit || '0.00',
    billing_day: clampCardDay(input.billingDay),
    due_day: clampCardDay(input.dueDay),
    enabled: input.enabled,
  }
  if (input.id) {
    const { error } = await db().from('credit_cards').update(payload).eq('id', input.id)
    if (error) throw mapSupabaseError(error)
    return input.id
  }
  const { data, error } = await db().from('credit_cards').insert(payload).select('id').single()
  if (error) throw mapSupabaseError(error)
  return data.id as string
}

export async function listStatements(cardId: string): Promise<StatementRow[]> {
  const { data, error } = await db().from('card_statements').select('id, card_id, statement_date, due_date, total_due, minimum_due').eq('card_id', cardId).order('due_date', { ascending: false })
  if (error) throw mapSupabaseError(error)
  const payments = await everyRow(() => db().from('card_statement_payments').select('id, statement_id, amount'))
  if (payments.error) throw mapSupabaseError(payments.error)
  return (data ?? []).map((row) => {
    const paid = (payments.data ?? [])
      .filter((payment) => payment.statement_id === row.id)
      .reduce((sum, payment) => sum + parsePaise(String(payment.amount)), 0n)
    return {
      id: row.id,
      cardId: row.card_id,
      statementDate: row.statement_date,
      dueDate: row.due_date,
      totalDue: String(row.total_due),
      minimumDue: String(row.minimum_due),
      amountPaid: formatPaise(paid),
    }
  })
}

export async function saveStatement(input: { cardId: string; statementDate: string; dueDate: string; totalDue: string; minimumDue: string; reference?: string }): Promise<string> {
  const { data, error } = await db().from('card_statements').insert({
    card_id: input.cardId,
    statement_date: input.statementDate,
    due_date: input.dueDate,
    total_due: input.totalDue,
    minimum_due: input.minimumDue,
  }).select('id').single()
  if (error) throw mapSupabaseError(error)
  return data.id as string
}

export async function payStatement(id: string, amount: string, date: string, accountId: string): Promise<void> {
  await call(db().rpc('record_card_payment', { p_statement_id: id, p_amount: amount, p_date: date, p_account_id: accountId }))
}

/** Records a card bill payment. `id` is picked once for each payment, so that saving it again after a failure does not pay twice. */
export async function payCardBill(id: string, cardId: string, amount: string, date: string, accountId: string): Promise<void> {
  const { error } = await db().rpc('pay_card_bill', { p_id: id, p_card_id: cardId, p_amount: amount, p_date: date, p_account_id: accountId })
  if (!error) return
  if (!lacksSafePayments(error)) throw mapSupabaseError(error)
  await payStatement(await saveStatement({ cardId, statementDate: date, dueDate: date, totalDue: amount, minimumDue: '0' }), amount, date, accountId)
}

export async function updateCardPayment(id: string, amount: string, date: string, accountId: string): Promise<void> {
  const payment = await db().from('card_statement_payments').select('statement_id').eq('id', id).single()
  if (payment.error) throw mapSupabaseError(payment.error)
  const statement = await db().from('card_statements').select('total_due').eq('id', payment.data.statement_id).single()
  if (statement.error) throw mapSupabaseError(statement.error)
  const others = await db().from('card_statement_payments').select('amount').eq('statement_id', payment.data.statement_id).neq('id', id)
  if (others.error) throw mapSupabaseError(others.error)
  const otherPaid = (others.data ?? []).reduce((sum, row) => sum + parsePaise(String(row.amount)), 0n)
  if (parsePaise(amount) > parsePaise(String(statement.data.total_due)) - otherPaid) {
    throw new AppError('This is more than what is left of the card bill.')
  }
  const { error } = await db().from('card_statement_payments').update({ amount, payment_date: date, account_id: accountId }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function listLoans(): Promise<LoanRow[]> {
  return call<LoanRow[]>(db().rpc('loan_overview'))
}

export async function emiTracker(month: string): Promise<EmiTrackerRow[]> {
  return call<EmiTrackerRow[]>(db().rpc('emi_tracker', { p_month: month }))
}

export async function previewEmi(principal: string, rate: string, months: number): Promise<string> {
  const value = await call<string | number>(db().rpc('preview_emi', { p_principal: principal, p_annual_rate: rate, p_months: months }))
  return Number(value).toFixed(2)
}

export async function createLoan(input: {
  name: string
  lender: string
  loanAccount: string
  loanType: string
  originalAmount: string | null
  rate: string | null
  startDate: string
  tenure: number
  emi: string
  firstDue: string
}): Promise<string> {
  return call<string>(db().rpc('create_loan', {
    p_name: input.name.trim(),
    p_lender: input.lender.trim(),
    p_loan_account: input.loanAccount.trim(),
    p_loan_type: input.loanType,
    p_original: input.originalAmount,
    p_rate: input.rate,
    p_start: input.startDate,
    p_tenure: input.tenure,
    p_emi: input.emi,
    p_first_due: input.firstDue,
  }))
}

export async function listInstallments(loanId: string): Promise<InstallmentRow[]> {
  const { data, error } = await db().from('loan_installments_v').select('*').eq('loan_id', loanId).order('installment_number')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({
    id: row.id,
    loanId: row.loan_id,
    loanName: row.loan_name,
    lender: row.lender,
    installmentNumber: row.installment_number,
    dueDate: row.due_date,
    openingPrincipal: String(row.opening_principal),
    principalComponent: String(row.principal_component),
    interestComponent: String(row.interest_component),
    emiAmount: String(row.emi_amount),
    closingPrincipal: String(row.closing_principal),
    amountPaid: String(row.amount_paid),
    paymentDate: row.payment_date,
    status: row.derived_status,
    isOverdue: row.is_overdue,
  }))
}

export async function payInstallment(id: string, amount: string, date: string, accountId: string): Promise<void> {
  await call(db().rpc('record_installment_payment', {
    p_installment_id: id,
    p_amount: amount,
    p_date: date,
    p_kind: 'partial',
    p_account_id: accountId,
  }))
}

export function toUnpaidEmis(emis: any[], loans: any[]): UnpaidEmi[] {
  return owedEmis(
    emis.sort((left, right) => left.due_date.localeCompare(right.due_date)).map((row) => ({ id: row.id, loanId: row.loan_id, loanName: row.loan_name, dueDate: row.due_date, emiAmount: String(row.emi_amount), amountPaid: String(row.amount_paid), paymentDate: row.payment_date })),
    loans.map((row) => ({ id: row.id, status: row.status, statementDue: row.statement_due ?? null })),
  )
}

/** Unpaid EMIs due up to a date, soonest first, across every loan or for one. */
export async function listUnpaidEmis(through: string, loanId?: string): Promise<UnpaidEmi[]> {
  const [emis, loans] = await Promise.all([
    everyRow(() => db().from('loan_installments_v').select('id, loan_id, loan_name, due_date, emi_amount, amount_paid, payment_date').lte('due_date', through).not('derived_status', 'in', '(paid,foreclosed)')),
    // Every column, because the statement date is missing until its migration has been applied.
    db().from('loans').select('*'),
  ])
  if (emis.error) throw mapSupabaseError(emis.error)
  if (loans.error) throw mapSupabaseError(loans.error)
  return toUnpaidEmis((emis.data ?? []).filter((row) => !loanId || row.loan_id === loanId), loans.data ?? [])
}

/** Records an EMI payment and returns how to take it back. */
export async function recordEmiPayment(emi: UnpaidEmi, amount: string, date: string, accountId: string): Promise<() => Promise<void>> {
  const paymentIds = async () => {
    const { data, error } = await db().from('loan_installment_payments').select('id').eq('installment_id', emi.id)
    if (error) throw mapSupabaseError(error)
    return (data ?? []).map((row) => row.id as string)
  }
  const before = await paymentIds()
  await payInstallment(emi.id, amount, date, accountId)
  return async () => {
    const added = (await paymentIds()).filter((id) => !before.includes(id))
    if (added.length) {
      const removed = await db().from('loan_installment_payments').delete().in('id', added)
      if (removed.error) throw mapSupabaseError(removed.error)
    }
    // The database updates an EMI when a payment is added, not when one is removed.
    const restored = await db().from('loan_installments').update({ amount_paid: emi.amountPaid, payment_date: emi.paymentDate, status: parsePaise(emi.amountPaid) > 0n ? 'partial' : 'upcoming' }).eq('id', emi.id)
    if (restored.error) throw mapSupabaseError(restored.error)
    // Paying the last EMI completes the loan.
    const reopened = await db().from('loans').update({ status: 'active' }).eq('id', emi.loanId).eq('status', 'completed')
    if (reopened.error) throw mapSupabaseError(reopened.error)
  }
}

export async function prepayLoan(id: string, amount: string, date: string, accountId: string): Promise<void> {
  await call(db().rpc('prepay_loan', { p_loan_id: id, p_amount: amount, p_date: date, p_account_id: accountId }))
}

export async function forecloseLoan(id: string, amount: string, date: string, accountId: string): Promise<void> {
  await call(db().rpc('foreclose_loan', { p_loan_id: id, p_amount: amount, p_date: date, p_account_id: accountId }))
}

export async function updateLoanTerms(id: string, emi: string, rate: string, remainingMonths: number): Promise<void> {
  await call(db().rpc('update_loan_terms', { p_loan_id: id, p_emi: emi, p_rate: rate, p_remaining_months: remainingMonths }))
}

export const toReceivable = (row: any): ReceivableRow => ({
  id: row.id,
  personName: row.person_name,
  accountId: row.account_id,
  amountLent: String(row.amount_lent),
  amountRepaid: String(row.amount_repaid),
  outstanding: String(row.outstanding),
  dateLent: row.date_lent,
  expectedRepaymentDate: row.expected_repayment_date,
  notes: row.notes,
  status: row.derived_status,
  updatedAt: row.updated_at,
})

export async function listReceivables(): Promise<ReceivableRow[]> {
  const { data, error } = await everyRow(() => db().from('receivables_v').select('*'))
  if (error) throw mapSupabaseError(error)
  return newestFirst(data ?? [], (row) => row.date_lent).map(toReceivable)
}

export async function listRepayments(receivableId: string): Promise<RepaymentRow[]> {
  const { data, error } = await db().from('receivable_repayments').select('id, receivable_id, amount, payment_date, notes').eq('receivable_id', receivableId).order('payment_date')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({
    id: row.id,
    receivableId: row.receivable_id,
    amount: String(row.amount),
    paymentDate: row.payment_date,
    notes: row.notes,
  }))
}

type AccountPayment = { accountId: string; amount: string; paymentDate: string }

async function accountPayments(table: 'loan_installment_payments' | 'receivable_repayments'): Promise<AccountPayment[]> {
  const { data, error } = await everyRow(() => db().from(table).select('id, account_id, amount, payment_date'))
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({ accountId: row.account_id, amount: String(row.amount), paymentDate: row.payment_date }))
}

export function listLoanPayments(): Promise<AccountPayment[]> {
  return accountPayments('loan_installment_payments')
}

export function listReceivableRepayments(): Promise<AccountPayment[]> {
  return accountPayments('receivable_repayments')
}

export async function saveReceivable(input: { id?: string; personName: string; accountId: string; amount: string; dateLent: string; expectedDate: string; notes: string }): Promise<void> {
  const payload = {
    person_name: input.personName.trim(),
    account_id: input.accountId,
    amount_lent: input.amount,
    date_lent: input.dateLent,
    expected_repayment_date: input.expectedDate || null,
    notes: input.notes.trim() || null,
  }
  const query = input.id
    ? db().from('receivables').update(payload).eq('id', input.id)
    : db().from('receivables').insert(payload)
  const { error } = await query
  if (error) throw mapSupabaseError(error)
}

export async function repayReceivable(id: string, amount: string, date: string, accountId: string, notes: string): Promise<void> {
  await call(db().rpc('record_receivable_repayment', {
    p_receivable_id: id,
    p_amount: amount,
    p_date: date,
    p_account_id: accountId,
    p_notes: notes,
  }))
}

export async function saveRecurring(input: {
  kind: 'expense' | 'income'
  cadence: 'weekly' | 'monthly' | 'yearly'
  startDate: string
  name: string
  amount: string
  categoryId: string | null
  accountId: string | null
  cardId: string | null
  paymentMethod: string | null
  personName?: string | null
  notes: string
}): Promise<void> {
  const { error } = await db().from('recurring_rules').insert({
    kind: input.kind,
    cadence: input.cadence,
    start_date: input.startDate,
    name: input.name.trim(),
    amount: input.amount,
    category_id: input.categoryId,
    account_id: input.accountId,
    card_id: input.cardId,
    payment_method: input.paymentMethod,
    person_name: input.kind === 'expense' ? input.personName?.trim() || null : null,
    notes: input.notes.trim() || null,
  })
  if (error) throw mapSupabaseError(error)
  await addRecurringEntries()
}

export async function importLegacyPayload(raw: unknown): Promise<{ inserted: number; skipped: number; message: string }> {
  const bundle = readLegacyBundle(raw)
  if (!bundle) return { inserted: 0, skipped: 0, message: 'No previous ledger data was found in this browser.' }
  const accounts = await listAccounts()
  const accountByName = new Map(accounts.map((account) => [account.name.trim().toLowerCase(), account]))
  let inserted = 0
  let skipped = 0
  for (const account of bundle.accounts) {
    if (accountByName.has(account.name.trim().toLowerCase())) {
      skipped += 1
      continue
    }
    await saveAccount({ name: account.name, kind: account.kind, openingBalance: account.openingBalance, openingOn: account.openingOn, enabled: true })
    inserted += 1
  }
  const refreshed = await listAccounts()
  refreshed.forEach((account) => accountByName.set(account.name.trim().toLowerCase(), account))
  const existing = await listExpenses()
  const planned = planImport(existing.map((row) => legacyExpenseKey(row.name, row.amount, row.dueDate ?? row.billingDate)), bundle.expenses.map((row) => ({ ...row, key: legacyExpenseKey(row.name, row.amount, row.dueDate) })))
  skipped += planned.skipped
  const categories = await listCategories()
  for (const row of planned.insert) {
    const expense = row as typeof row & { name: string; amount: string; dueDate: string; paymentMethod: 'cash' | 'upi' | 'bank'; accountName: string; categoryName?: string }
    const account = accountByName.get(expense.accountName.trim().toLowerCase())
    if (!account) {
      skipped += 1
      continue
    }
    const category = categories.find((item) => item.kind === 'expense' && item.name.toLowerCase() === (expense.categoryName ?? 'other').toLowerCase())
    await saveExpense({
      name: expense.name,
      categoryId: category?.id ?? null,
      accountId: account.id,
      cardId: null,
      amount: expense.amount,
      paymentMethod: expense.paymentMethod,
      billingDate: expense.dueDate,
      dueDate: expense.dueDate,
      notes: 'Imported from this browser',
    })
    inserted += 1
  }
  return { inserted, skipped, message: `Imported ${inserted} rows. Skipped ${skipped} duplicates or incomplete rows.` }
}

/** True for a failure that only means recurring entries cannot be stored yet. */
function lacksRecurring(error: { code?: string }): boolean {
  return ['42703', '42883', 'PGRST202', 'PGRST204'].includes(error.code ?? '')
}

/** Adds the entries that are due to appear, through the end of next month. Safe to call at any time. */
export async function addRecurringEntries(): Promise<void> {
  await call(db().rpc('add_recurring_entries', { p_today: todayIso() }))
}

let hasFrequencies = false

/** Whether entries can also repeat every 3, 6 or 12 months. Until then only the earlier choices are shown. */
export async function canChooseFrequency(): Promise<boolean> {
  if (hasFrequencies) return true
  const { error } = await db().rpc('recurring_cadences')
  if (error) console.warn('How often entries repeat cannot be chosen:', error)
  hasFrequencies = !error
  return hasFrequencies
}

/** Null while recurring entries cannot be stored yet. */
export async function listRecurring(): Promise<RecurringRule[] | null> {
  const { data, error } = await db().from('recurring_rules').select('id, kind, cadence, start_date, end_date, day_of_month, name, amount, notes, account_id, card_id, investment_id, enabled').order('name')
  if (error && lacksRecurring(error)) {
    console.warn('Recurring entries cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row): RecurringRule => ({
    id: row.id,
    kind: row.kind,
    cadence: row.cadence,
    startDate: row.start_date,
    endDate: row.end_date,
    dayOfMonth: row.day_of_month,
    name: row.name,
    amount: String(row.amount),
    notes: row.notes,
    accountId: row.account_id,
    cardId: row.card_id,
    investmentId: row.investment_id,
    enabled: row.enabled,
  }))
}

/** Null while recurring entries cannot be stored yet. */
export async function listRecurringMarks(): Promise<RecurringMarks | null> {
  const [expenses, income] = await Promise.all((['expenses', 'income_entries'] as const).map((table) => everyRow<{ id: string; to_confirm: boolean }>(() => db().from(table).select('id, to_confirm').not('recurring_rule_id', 'is', null))))
  const error = expenses.error ?? income.error
  if (error && lacksRecurring(error)) {
    console.warn('Recurring entries cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  const marks = (rows: { id: string; to_confirm: boolean }[] | null) => new Map((rows ?? []).map((row) => [row.id, row.to_confirm]))
  return { expenses: marks(expenses.data), income: marks(income.data) }
}

/** Makes a saved entry repeat from its own date, up to the end date if there is one. */
export async function repeatEntry(table: 'expense' | 'income', id: string, cadence: Cadence, endDate: string): Promise<void> {
  if (cadence !== 'monthly') return void await call(db().rpc('repeat_entry_every', { p_kind: table, p_id: id, p_cadence: cadence, p_end: endDate || null, p_today: todayIso() }))
  await call(db().rpc('repeat_entry', { p_kind: table, p_id: id, p_end: endDate || null, p_today: todayIso() }))
}

/** Adds a payment that repeats. Its entries start from its first payment, or from this month when that is further back. */
export async function addRepeating(input: { type: string; notes: string; investmentId?: string; amount: string; cadence: Cadence; firstPayment: string; dayOfMonth?: number; endDate: string; accountId: string | null; cardId: string | null }): Promise<void> {
  const wanted = input.type.toLowerCase()
  // Everyone starts with a category called Subscriptions, while the entry type is Subscription.
  const findCategory = async () => (await listCategories()).find((item) => item.kind === 'expense' && [wanted, `${wanted}s`].includes(item.name.trim().toLowerCase()))
  let category = await findCategory()
  if (!category) {
    await saveCategory({ name: input.type, kind: 'expense', enabled: true })
    category = await findCategory()
  }
  const from = input.firstPayment > currentMonthStart() ? input.firstPayment : currentMonthStart()
  const { error } = await db().from('recurring_rules').insert({
    kind: 'expense',
    cadence: input.cadence,
    start_date: input.firstPayment,
    end_date: input.endDate || null,
    day_of_month: input.dayOfMonth ?? Number(input.firstPayment.slice(8, 10)),
    added_through: new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10),
    name: input.type,
    amount: input.amount,
    category_id: category?.id ?? null,
    account_id: input.cardId ? null : input.accountId,
    card_id: input.cardId,
    payment_method: input.cardId ? 'credit_card' : 'bank',
    notes: input.notes.trim() || null,
    investment_id: input.investmentId ?? null,
  })
  if (error) throw mapSupabaseError(error)
  await addRecurringEntries()
}

/** Changes a recurring entry, and what it has added from today on that is not confirmed yet. `next` is set when it moves to other dates. */
export async function changeRecurring(rule: Pick<RecurringRule, 'id' | 'cadence' | 'amount' | 'dayOfMonth' | 'notes' | 'accountId' | 'cardId' | 'investmentId' | 'endDate' | 'enabled'> & { next?: string | null }): Promise<void> {
  // Saved first, so that the entries added again below belong to the right investment.
  const { error } = await db().from('recurring_rules').update({ investment_id: rule.investmentId }).eq('id', rule.id)
  if (error) throw mapSupabaseError(error)
  await call(db().rpc(rule.next ? 'change_recurring_every' : 'change_recurring', {
    ...(rule.next ? { p_cadence: rule.cadence, p_next: rule.next } : {}),
    p_rule_id: rule.id, p_amount: rule.amount, p_day: rule.dayOfMonth, p_notes: rule.notes ?? '', p_account_id: rule.accountId, p_card_id: rule.cardId,
    p_end: rule.endDate, p_enabled: rule.enabled, p_today: todayIso(),
  }))
}

export async function removeRecurring(id: string): Promise<void> {
  await call(db().rpc('remove_recurring', { p_rule_id: id, p_today: todayIso() }))
}

/** A card purchase has no payment of its own, so confirming it is only a mark. */
export async function markCardPurchaseConfirmed(id: string, confirmed: boolean): Promise<void> {
  const { error } = await db().from('expenses').update({ to_confirm: !confirmed }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}

/** Marks expected income as received, or as expected again when `received` is null. */
export async function settleIncome(id: string, accountId: string | null, received: { amount: string; date: string } | null): Promise<void> {
  const { error } = await db().from('income_entries').update({ status: received ? 'received' : 'expected', actual_amount: received?.amount ?? null, actual_date: received?.date ?? null, account_id: accountId }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}

/** Deletes an entry and gives back a way to restore it exactly as it was. */
export async function skipEntry(table: 'expense' | 'income', id: string): Promise<() => Promise<void>> {
  const name = table === 'expense' ? 'expenses' : 'income_entries'
  const { data, error } = await db().from(name).select('*').eq('id', id).single()
  if (error) throw mapSupabaseError(error)
  const removed = await db().from(name).delete().eq('id', id)
  if (removed.error) throw mapSupabaseError(removed.error)
  return async () => {
    const restored = await db().from(name).insert(data)
    if (restored.error) throw mapSupabaseError(restored.error)
  }
}

export async function listStatementRows(): Promise<{ id: string; cardId: string; statementDate: string; dueDate: string; totalDue: string; reference: string | null }[]> {
  const { data, error } = await everyRow(() => db().from('card_statements').select('id, card_id, statement_date, due_date, total_due'))
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({
    id: row.id,
    cardId: row.card_id,
    statementDate: row.statement_date,
    dueDate: row.due_date,
    totalDue: String(row.total_due),
    reference: null,
  }))
}

export async function deleteCardPayment(id: string): Promise<void> {
  const { error } = await db().from('card_statement_payments').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function listStatementPayments(): Promise<{ id: string; statementId: string; accountId: string; amount: string; paymentDate: string; updatedAt: string }[]> {
  const { data, error } = await everyRow(() => db().from('card_statement_payments').select('id, statement_id, account_id, amount, payment_date, updated_at'))
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({
    id: row.id,
    statementId: row.statement_id,
    accountId: row.account_id,
    amount: String(row.amount),
    paymentDate: row.payment_date,
    updatedAt: row.updated_at,
  }))
}

export async function deleteReceivable(id: string): Promise<void> {
  const { error } = await db().from('receivables').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function deleteCard(id: string): Promise<void> {
  const { error } = await db().from('credit_cards').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function updateLoan(input: { id: string; name: string; lender: string; emi: string }): Promise<void> {
  const { error } = await db().from('loans').update({
    name: input.name.trim(),
    lender: input.lender.trim() || input.name.trim(),
    emi_amount: input.emi,
  }).eq('id', input.id)
  if (error) throw mapSupabaseError(error)
}

/** Stops a loan's EMIs after a day, or carries them on up to it. */
export async function setLoanEnd(id: string, endDate: string): Promise<void> {
  await call(db().rpc('set_loan_end', { p_loan_id: id, p_end: endDate, p_today: todayIso() }))
}

export async function deleteLoan(id: string): Promise<void> {
  const { error } = await db().from('loans').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export type Person = { id: string; name: string }

export async function listPeople(): Promise<Person[]> {
  const { data, error } = await db().from('people').select('id, name').order('name')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({ id: row.id, name: row.name }))
}

export async function savePerson(input: { id?: string; name: string }): Promise<void> {
  const name = input.name.trim()
  const query = input.id
    ? db().from('people').update({ name }).eq('id', input.id)
    : db().from('people').insert({ name })
  const { error } = await query
  if (error) throw mapSupabaseError(error)
}

export async function deletePerson(id: string): Promise<void> {
  const { error } = await db().from('people').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function deleteRepayment(id: string): Promise<void> {
  const { error } = await db().from('receivable_repayments').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export const toStatementUpload = (row: any): StatementUpload => {
  const shared = { id: row.id, month: row.month, updatedAt: row.updated_at }
  return row.card_id
    ? { ...shared, kind: 'card', cardId: row.card_id, statementDate: row.statement_date, dueDate: row.due_date, amountDue: String(row.amount_due), outstanding: row.outstanding === null ? null : String(row.outstanding) }
    : { ...shared, kind: 'account', accountId: row.account_id, spent: String(row.spent), received: String(row.received) }
}

/** Null while statements cannot be stored yet. */
export async function listStatementUploads(): Promise<StatementUpload[] | null> {
  const { data, error } = await everyRow(() => db().from('statement_uploads').select('id, card_id, account_id, month, statement_date, due_date, amount_due, outstanding, spent, received, updated_at'))
  if (error && ['PGRST205', '42P01'].includes((error as { code?: string }).code ?? '')) {
    console.warn('Statements cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map(toStatementUpload)
}

export type StatementFigures =
  | { kind: 'card'; cardId: string; statementDate: string; dueDate: string; amountDue: string; outstanding: string | null }
  | { kind: 'account'; accountId: string; month: string; spent: string; received: string }

/** Saves the figures from one statement. The same card or account and month is replaced. */
export async function saveStatementUpload(input: StatementFigures): Promise<void> {
  const { error } = input.kind === 'card'
    ? await db().from('statement_uploads').upsert({ card_id: input.cardId, month: `${input.dueDate.slice(0, 7)}-01`, statement_date: input.statementDate, due_date: input.dueDate, amount_due: input.amountDue, outstanding: input.outstanding }, { onConflict: 'user_id,card_id,month' })
    : await db().from('statement_uploads').upsert({ account_id: input.accountId, month: input.month, spent: input.spent, received: input.received }, { onConflict: 'user_id,account_id,month' })
  if (error) throw mapSupabaseError(error)
}

export async function deleteStatementUpload(id: string): Promise<void> {
  const { error } = await db().from('statement_uploads').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function applyLoanStatement(input: { loanId: string; emi: string; dueDate: string; monthsLeft: number; outstanding: string | null; statementDate: string }): Promise<void> {
  await call(db().rpc('apply_loan_statement', { p_loan_id: input.loanId, p_emi: input.emi, p_due: input.dueDate, p_months_left: input.monthsLeft, p_outstanding: input.outstanding, p_on: input.statementDate }))
}

const text = (value: unknown) => value === null || value === undefined ? '' : String(value)

export const toInvestment = (row: any): Investment => ({
  id: row.id,
  kind: row.kind,
  section: text(row.section),
  name: row.name,
  institution: text(row.institution),
  invested: String(row.invested),
  currentValue: row.current_value === null ? null : String(row.current_value),
  valuedOn: row.valued_on,
  valuedAt: row.valued_at,
  units: text(row.units),
  annualRate: text(row.annual_rate),
  monthlyAmount: text(row.monthly_amount),
  startedOn: text(row.started_on),
  maturesOn: text(row.matures_on),
  maturityAmount: text(row.maturity_amount),
  notes: text(row.notes),
  enabled: row.enabled,
})

/** Null while the database has not had the investments migration applied yet. */
export async function listInvestments(): Promise<Investment[] | null> {
  const { data, error } = await db().from('investments').select('id, kind, section, name, institution, invested, current_value, valued_on, valued_at, units, annual_rate, monthly_amount, started_on, matures_on, maturity_amount, notes, enabled').order('name')
  if (error && ['PGRST205', '42P01'].includes((error as { code?: string }).code ?? '')) {
    console.warn('Investments cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map(toInvestment)
}

/** Adds or changes a holding, and gives back its id. */
export async function saveInvestment(input: Omit<Investment, 'id' | 'valuedAt'> & { id?: string }): Promise<string> {
  const payload = {
    kind: input.kind,
    section: input.kind === 'other' ? input.section.trim() || null : null,
    name: input.name.trim(),
    institution: input.institution.trim() || null,
    invested: input.invested,
    current_value: input.currentValue,
    valued_on: input.valuedOn,
    units: input.units || null,
    annual_rate: input.annualRate || null,
    monthly_amount: input.monthlyAmount || null,
    started_on: input.startedOn || null,
    matures_on: input.maturesOn || null,
    maturity_amount: input.maturityAmount || null,
    notes: input.notes.trim() || null,
    enabled: input.enabled,
  }
  const { data, error } = input.id
    ? await db().from('investments').update(payload).eq('id', input.id).select('id').single()
    : await db().from('investments').insert(payload).select('id').single()
  if (error) throw mapSupabaseError(error)
  return data.id as string
}

export async function deleteInvestment(id: string): Promise<void> {
  const { error } = await db().from('investments').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

/** Which holding each linked entry belongs to. Read only once listInvestments has found the table. */
export async function listInvestmentLinks(): Promise<EntryLinks> {
  const read = (columns: string) => everyRow<{ id: string; investment_id: string; investment_included: boolean; created_at: string; to_confirm?: boolean }>(() => db().from('expenses').select(columns).not('investment_id', 'is', null))
  let expenses = await read('id, investment_id, investment_included, created_at, to_confirm')
  if (expenses.error && lacksRecurring(expenses.error)) expenses = await read('id, investment_id, investment_included, created_at')
  if (expenses.error) throw mapSupabaseError(expenses.error)
  const income = await everyRow(() => db().from('income_entries').select('id, investment_id, investment_included').not('investment_id', 'is', null))
  if (income.error) throw mapSupabaseError(income.error)
  return {
    expenses: new Map((expenses.data ?? []).map((row): [string, { investmentId: string; enteredAt: string; included: boolean }] => {
      // An entry that added itself says nothing about whether the money had moved by then.
      return [row.id, { investmentId: row.investment_id, enteredAt: row.to_confirm ? '' : row.created_at, included: row.investment_included }]
    })),
    income: new Map((income.data ?? []).map((row) => [row.id as string, { investmentId: row.investment_id as string, included: row.investment_included as boolean }])),
  }
}

export async function linkEntry(table: 'expense' | 'income', id: string, investmentId: string | null, included: boolean): Promise<void> {
  const { error } = await db().from(table === 'expense' ? 'expenses' : 'income_entries').update({ investment_id: investmentId, investment_included: investmentId !== null && included }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}

type KeptValue = { investment_id: string; invested: number; current_value: number | null; valued_on: string; valued_at: string }

/** These have no id of their own, so they go by date and holding. */
async function everyValue(): Promise<Rows<KeptValue>> {
  const rows: KeptValue[] = []
  for (;;) {
    const { data, error } = await db().from('investment_values').select('investment_id, invested, current_value, valued_on, valued_at').order('valued_on').order('investment_id').range(rows.length, rows.length + PAGE - 1)
    if (error) return { data: null, error }
    rows.push(...(data ?? []))
    if ((data ?? []).length < PAGE) return { data: rows, error: null }
  }
}

/** The values kept for each holding over time. Null while the database cannot keep them yet. */
export async function listInvestmentHistory(): Promise<InvestmentHistory | null> {
  const kept = await everyValue()
  if (kept.error && ['PGRST205', '42P01'].includes((kept.error as { code?: string }).code ?? '')) {
    console.warn('Past investment values cannot be stored:', kept.error)
    return null
  }
  if (kept.error) throw mapSupabaseError(kept.error)
  const closed = await db().from('investments').select('id, closed_on').not('closed_on', 'is', null)
  if (closed.error) throw mapSupabaseError(closed.error)
  const values = new Map<string, InvestmentValue[]>()
  for (const row of kept.data ?? []) {
    const value = { invested: String(row.invested), currentValue: row.current_value === null ? null : String(row.current_value), valuedOn: row.valued_on, valuedAt: row.valued_at }
    values.set(row.investment_id, [...(values.get(row.investment_id) ?? []), value])
  }
  return { values, closedOn: new Map((closed.data ?? []).map((row) => [row.id as string, row.closed_on as string])) }
}

/** Account, card and loan balances at each month end since `from`, and today. */
export async function netWorthBalances(from: string, today: string): Promise<Balances[]> {
  return call<Balances[]>(db().rpc('net_worth_balances', { p_from: from, p_today: today }))
}

async function listPotMoves(): Promise<PotMove[]> {
  const moves: PotMove[] = []
  for (;;) {
    const { data, error } = await db().from('pot_moves').select('id, pot_id, kind, account_id, amount, other_pot_id, investment_name, created_at')
      .order('created_at', { ascending: false }).order('id').range(moves.length, moves.length + PAGE - 1)
    if (error) throw mapSupabaseError(error)
    moves.push(...(data ?? []).map((row): PotMove => ({
      id: row.id,
      potId: row.pot_id,
      kind: row.kind,
      accountId: row.account_id,
      amount: String(row.amount),
      otherPotId: row.other_pot_id,
      investmentName: row.investment_name ?? '',
      on: localDay(row.created_at),
    })))
    if ((data ?? []).length < PAGE) return moves
  }
}

/** Null while savings pots cannot be stored yet. */
export async function listPots(): Promise<PotBook | null> {
  const { data, error } = await db().from('savings_pots').select('id, name, icon, target, target_date, status, keep_saving, ended_at, created_at').order('created_at')
  if (error && ['PGRST205', '42P01'].includes((error as { code?: string }).code ?? '')) {
    console.warn('Savings pots cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  const [moves, linked] = await Promise.all([listPotMoves(), db().from('investments').select('id, pot_id').not('pot_id', 'is', null)])
  if (linked.error) throw mapSupabaseError(linked.error)
  return {
    pots: (data ?? []).map((row): Pot => ({
      id: row.id,
      name: row.name,
      icon: row.icon,
      target: String(row.target),
      targetDate: row.target_date ?? '',
      status: row.status,
      keepSaving: row.keep_saving,
      createdOn: localDay(row.created_at),
      endedOn: row.ended_at ? localDay(row.ended_at) : '',
    })),
    moves,
    links: new Map((linked.data ?? []).map((row) => [row.id as string, row.pot_id as string])),
  }
}

export async function savePot(input: Omit<Pot, 'id' | 'createdOn' | 'endedOn' | 'status'> & { id?: string; status: 'saving' | 'achieved' }): Promise<void> {
  const payload = {
    name: input.name.trim(),
    icon: input.icon,
    target: input.target,
    target_date: input.targetDate || null,
    status: input.status,
    keep_saving: input.keepSaving,
  }
  const { error } = input.id ? await db().from('savings_pots').update(payload).eq('id', input.id) : await db().from('savings_pots').insert(payload)
  if (error) throw mapSupabaseError(error)
}

/** Answers what to do with a pot that has reached its target, or takes that answer back. */
export async function setPotStatus(id: string, status: 'saving' | 'achieved', keepSaving: boolean): Promise<void> {
  const { error } = await db().from('savings_pots').update({ status, keep_saving: keepSaving, ended_at: status === 'achieved' ? new Date().toISOString() : null }).eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function closePot(id: string): Promise<void> {
  await call(db().rpc('close_pot', { p_pot: id }))
}

export async function deletePot(id: string): Promise<void> {
  const { error } = await db().from('savings_pots').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

/** Use setMoneyAside in potData.ts, which first checks that the account holds the money. */
export async function recordSetAside(potId: string, accountId: string, amount: string): Promise<void> {
  await call(db().rpc('set_aside', { p_pot: potId, p_account: accountId, p_amount: amount }))
}

/** Takes money out of a pot, or moves it to another one when `toPotId` is given. */
export async function takeFromPot(potId: string, accountId: string, amount: string, options: { toPotId?: string; reduced?: boolean } = {}): Promise<void> {
  await call(db().rpc('take_from_pot', { p_pot: potId, p_account: accountId, p_amount: amount, p_to: options.toPotId ?? null, p_reduced: options.reduced ?? false }))
}

/** Sets which pot investments count towards. Each one belongs to a single pot, so this takes it out of any other. */
export async function linkInvestmentsToPot(ids: string[], potId: string | null): Promise<void> {
  if (!ids.length) return
  const { error } = await db().from('investments').update({ pot_id: potId }).in('id', ids)
  if (error) throw mapSupabaseError(error)
}
