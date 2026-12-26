import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { AppError, plainError } from '../services/errors'
import { NEW_INVESTMENT, canonicalType, defaultStatus, emptyDraft, entryOptions, investmentEntry, resolveType, paidOn, validateEntry, visibleFields, type EntryDraft, type EntryOption, type FieldKey, type Flow } from '../domain/ledger'
import { closingShown, nextClosing, type Closing } from '../domain/closing'
import { cardBillsDue, cardCycle, cardPurchaseBalances, expenseInMonth, paymentsByCard, purchaseDateOf, type CardPayment, type CardPurchase } from '../domain/cardPurchase'
import { Banner, Button, Field, FormError, KindIcon, MonthNavigator } from '../components/ui'
import { CardDeck, type DeckCard } from '../components/cardDeck'
import { Icon, kindIcon } from '../components/icons'
import { accountMonth, accountMovements, balanceDate, cardMonth, loanMonth, type AccountMonth, type AccountMovement, type CardMonth, type LoanMonth } from '../domain/monthCards'
import { formatPaise, parsePaise } from '../domain/money'
import { cardHealth } from '../domain/cardHealth'
import { statementMovements, withCardStatements, type StatementUpload } from '../domain/statements'
import { INVESTMENT_KINDS, WITHDRAWAL_ENTRY, investmentKindOf, likelyIncluded, sameHolding, type EntryLinks, type Investment } from '../domain/investments'
import { canRepeat, confirmDate, loanAlreadyRepeating, waitingEntries, everyLabel, whereToManage, type Cadence, type RecurringMarks, type WaitingEntry } from '../domain/recurring'
import { ConfirmList } from './confirmList'
import { RepeatsField } from './scheduleFields'
import { REMINDER_DAYS, addDays, dueReminders, emiFor, type Reminder, type UnpaidEmi } from '../domain/reminders'
import { EmiPaymentSheet, useNewDay, type Reminders } from './reminders'
import { CardHealthSheet } from './cardHealth'
import { StatementSheet } from './statementSheet'
import { currentMonthStart, dueHint, formatDate, monthLabel, todayIso, greeting } from '../lib/format'
import { widgetShown } from '../domain/widgets'
import type { Widgets } from '../services/repository'
import type { Account, CardRow, Category, EmiTrackerRow, ExpenseRow, IncomeRow, LoanRow, Person, ReceivableRow, Report } from '../services/repository'
import * as api from '../services/repository'
import { listAddedBy } from '../services/family'

type EditTarget = { table: 'expense' | 'income' | 'receivable'; id: string; amountPaid: string } | { table: 'card-payment'; id: string }

type Line = {
  key: string
  type: string
  description: string
  person: string
  who: string
  amount: string
  bill: string
  due: string
  status: string
  sortAt: string
  positive: boolean
  edit: EditTarget | null
  locked: string | null
  draft: EntryDraft
  incomeRecord?: IncomeRow
  /** The card whose bill this line is. */
  billCard?: string
  /** Set on an entry that repeats every month. 'waiting' until the person confirms it. */
  recurring?: 'waiting' | 'repeats'
  /** The uploaded statement this line comes from. */
  upload?: string
  /** Amounts shown with the description, kept apart so that they can be hidden. */
  figures?: { label: string; amount: string }[]
}

const TABLE_COLUMNS = [
  { id: 'type', label: 'Type' },
  { id: 'description', label: 'Description' },
  { id: 'person', label: 'Person / Vendor' },
  { id: 'party', label: 'Account / card / loan' },
  { id: 'amount', label: 'Amount' },
  { id: 'bill', label: 'Bill date' },
  { id: 'due', label: 'Due / expected' },
  { id: 'status', label: 'Status' },
] as const

type ColumnId = typeof TABLE_COLUMNS[number]['id']

const DEFAULT_COLUMNS: ColumnId[] = ['type', 'description', 'person', 'party', 'amount', 'due', 'status']

function readColumns(): ColumnId[] {
  try {
    const saved = localStorage.getItem('ledger-columns-v2')
    const raw = saved ?? localStorage.getItem('ledger-columns')
    if (!raw) return DEFAULT_COLUMNS
    const parsed = JSON.parse(raw) as string[]
    const allowed = new Set(TABLE_COLUMNS.map((column) => column.id))
    const chosen = TABLE_COLUMNS.map((column) => column.id).filter((id) => parsed.includes(id) || id === 'amount' || (!saved && id === 'person'))
    return chosen.filter((id) => allowed.has(id))
  } catch {
    return DEFAULT_COLUMNS
  }
}

const OPTIONAL = new Set<FieldKey>(['bank', 'statementRef', 'category', 'paymentMethod', 'tenure', 'rate', 'loanType'])
const ENTRY_FIELD_ORDER: FieldKey[] = ['amount', 'notes', 'investment', 'card', 'loan', 'account', 'person', 'receivable', 'date', 'billDate', 'dueDate', 'status', 'source', 'actualDate', 'description']

type Filter = 'all' | 'out' | 'in' | 'unpaid'

const FILTERS: { id: Filter; label: string; test: (line: Line) => boolean }[] = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'out', label: 'Money out', test: (line) => !line.positive },
  { id: 'in', label: 'Money in', test: (line) => line.positive },
  { id: 'unpaid', label: 'Still to pay', test: (line) => stillToPay(line) > 0 },
]

type DeckItem =
  | { kind: 'card'; source: CardRow; month: CardMonth }
  | { kind: 'loan'; source: LoanRow; month: LoanMonth }
  | { kind: 'account'; source: Account; month: AccountMonth }

const BILLS_SHOWN = 4

export function Ledger({ paying, onPaying, onReminders, month, onMonth, closing, onClosing, name, currency, money }: { paying: Reminder | null; onPaying: () => void; onReminders: (reminders: Reminders) => void; month: string; onMonth: (month: string) => void; closing: Closing; onClosing: Dispatch<SetStateAction<Closing>>; name: string; currency: string; money: (value: string) => string }) {
  const [report, setReport] = useState<Report | null>(null)
  const [lines, setLines] = useState<Line[] | null>(null)
  const [deck, setDeck] = useState<DeckItem[]>([])
  const [cards, setCards] = useState<CardRow[]>([])
  const [loans, setLoans] = useState<LoanRow[]>([])
  const [people, setPeople] = useState<ReceivableRow[]>([])
  const [directoryPeople, setDirectoryPeople] = useState<Person[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [manualOpening, setManualOpening] = useState<string | null>(null)
  const [openingEditor, setOpeningEditor] = useState(false)
  const [openingEnabled, setOpeningEnabled] = useState(false)
  const [openingDraft, setOpeningDraft] = useState('')
  const [openingBusy, setOpeningBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<EntryDraft>(() => emptyDraft('Expense', todayIso()))
  const [formErrors, setFormErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<EditTarget | null>(null)
  const [inlineBusy, setInlineBusy] = useState(false)
  const [statusBusyKey, setStatusBusyKey] = useState('')
  const [columns, setColumns] = useState<ColumnId[]>(readColumns)
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [widgets, setWidgets] = useState<Widgets>({})
  const [notice, setNotice] = useState<{ text: string; undo?: () => Promise<void> } | null>(null)
  /** Null while the database cannot store investments yet. */
  const [investments, setInvestments] = useState<Investment[] | null>(null)
  /** Null while recurring entries cannot be stored yet. */
  const [marks, setMarks] = useState<RecurringMarks | null>(null)
  const [waiting, setWaiting] = useState<WaitingEntry[]>([])
  const [repeat, setRepeat] = useState(false)
  const [repeatUntil, setRepeatUntil] = useState('')
  const [repeatEvery, setRepeatEvery] = useState<Cadence>('monthly')
  const [canChoose, setCanChoose] = useState(false)
  /** The day this month's recurring entries were last added, so that it is done once a day and not on every load. */
  const recurringDay = useRef('')
  const [uploading, setUploading] = useState(false)
  const [uploads, setUploads] = useState<StatementUpload[] | null>(null)
  const [entered, setEntered] = useState<{ expenses: ExpenseRow[]; movements: AccountMovement[]; cardPayments: CardPayment[] }>({ expenses: [], movements: [], cardPayments: [] })

  const [payingEmi, setPayingEmi] = useState<{ emi: UnpaidEmi; name: string } | null>(null)
  /** The card whose health is open. */
  const [healthOf, setHealthOf] = useState<string | null>(null)
  const [calculating, setCalculating] = useState(false)
  const newestLoad = useRef(0)
  /** The id the entry in the open form will be saved under. It stays the same when a failed save is tried again. */
  const newId = useRef('')
  useEffect(() => { if (open) newId.current = crypto.randomUUID() }, [open])

  /** The ledger still opens if they cannot be added. They are then tried again on the next load. */
  const addRecurring = async () => {
    const today = todayIso()
    if (recurringDay.current === today) return
    try {
      await api.addRecurringEntries()
      recurringDay.current = today
    } catch (err) {
      console.error('Adding recurring entries failed', err)
    }
  }

  /** `asked` is true when the person taps Calculate. Any other load can only blank the projected closing. */
  const load = (asked = false) => {
    const turn = ++newestLoad.current
    setError('')
    return addRecurring().then(() => Promise.all([
      api.monthReport(month),
      api.listExpenses(),
      api.listIncome(),
      api.emiTracker(month),
      api.listReceivables(),
      api.listCards(),
      api.listLoans(),
      api.listCategories(),
      api.listAccounts(),
      api.listStatementRows(),
      api.listStatementPayments(),
      api.listPeople().catch(() => []),
      api.getMonthOpeningBalance(month),
      api.listExpensePayments(),
      api.listLoanPayments(),
      api.listReceivableRepayments(),
      api.getWidgets().catch((): Widgets => ({})),
      api.listStatementUploads(),
      loadInvestments(),
      api.listRecurringMarks(),
      api.listUnpaidEmis(addDays(todayIso(), REMINDER_DAYS)),
      listAddedBy(),
    ])).then(([nextReport, expenses, income, emis, receivables, nextCards, nextLoans, nextCategories, nextAccounts, statements, payments, savedPeople, monthOpening, expensePayments, loanPayments, repayments, nextWidgets, nextUploads, held, nextMarks, unpaidEmis, addedBy]) => {
      // A slower, older load must not replace the month or the figures now on screen.
      if (turn !== newestLoad.current) return
      onClosing((current) => nextClosing(current, month, nextReport, asked))
      const saved = nextUploads ?? []
      const billed = withCardStatements(expenses, saved)
      const cardPayments = paymentsByCard(statements, payments)
      setWidgets(nextWidgets)
      setReport(nextReport)
      setManualOpening(monthOpening)
      setOpeningEnabled(monthOpening !== null)
      setOpeningDraft(monthOpening ?? nextReport.projection.opening)
      setCards(nextCards)
      setLoans(nextLoans)
      setInvestments(held?.investments ?? null)
      setPeople(receivables)
      setDirectoryPeople(savedPeople)
      setCategories(nextCategories)
      setAccounts(nextAccounts)
      setLines(buildLines(month, expenses, billed, saved, income, emis, receivables, nextCards, nextLoans, statements, payments, nextAccounts, held?.links, nextMarks)
        .map((line) => addedBy.has(line.key) ? { ...line, description: [line.description, `Added by ${addedBy.get(line.key)}`].filter(Boolean).join(' · ') } : line))
      setMarks(nextMarks)
      setWaiting(nextMarks ? waitingEntries(expenses, income, nextMarks, held?.links, month, todayIso()) : [])
      const movements = accountMovements({ expenses, income, receivables, expensePayments, cardPayments: payments, loanPayments, repayments })
      setDeck(buildDeck(month, nextCards, nextLoans, nextAccounts, billed, emis, cardPayments, [...movements, ...statementMovements(saved, movements, nextAccounts)]))
      onReminders(widgetShown(nextWidgets, 'reminders') ? dueReminders({ purchases: billed, cardPayments, cards: nextCards, emis: unpaidEmis, today: todayIso() }) : 'off')
      setUploads(nextUploads)
      setEntered({ expenses, movements, cardPayments })
    }).catch((err) => {
      if (turn !== newestLoad.current) return
      onClosing((current) => current === 'launch' ? current : null)
      setError(plainError(err))
    })
  }

  const calculate = async () => {
    setCalculating(true)
    await load(true)
    setCalculating(false)
  }

  useEffect(() => { void api.canChooseFrequency().then(setCanChoose) }, [])
  useEffect(() => {
    localStorage.setItem('ledger-columns-v2', JSON.stringify(columns))
  }, [columns])

  useEffect(() => { void load() }, [month])
  useNewDay(() => void load())

  const saveOpening = async () => {
    const amount = openingDraft.trim()
    if (openingEnabled && !/^-?\d+(\.\d{1,2})?$/.test(amount)) {
      setError('Enter a valid opening balance with up to two decimal places.')
      return
    }
    setOpeningBusy(true)
    setError('')
    try {
      await api.saveMonthOpeningBalance(month, openingEnabled ? amount : null)
      setOpeningEditor(false)
      load()
    } catch (err) {
      setError(plainError(err, 'Could not save the opening balance.'))
    } finally {
      setOpeningBusy(false)
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable))
      if (event.key === 'Escape') {
        if (document.getElementById('party-menu')) return
        if (open || uploading) {
          setOpen(false)
          setUploading(false)
          return
        }
        setConfirmKey(null)
        return
      }
      if (open || uploading || payingEmi || healthOf || typing || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key.toLowerCase() === 'n') {
        event.preventDefault()
        setDraft(emptyDraft('Expense', todayIso()))
        setEditing(null)
        setFormErrors([])
        setRepeat(false)
        setRepeatUntil('')
        setRepeatEvery('monthly')
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, uploading, payingEmi, healthOf])

  const beginInline = (line: Line) => {
    if (!line.edit) return
    setDraft({ ...line.draft })
    setEditing(line.edit)
    setFormErrors([])
    setRepeat(false)
    setRepeatUntil('')
    setRepeatEvery('monthly')
    setOpen(true)
  }

  const startNew = () => {
    setDraft(emptyDraft('Expense', todayIso()))
    setEditing(null)
    setFormErrors([])
    setRepeat(false)
    setRepeatUntil('')
    setRepeatEvery('monthly')
    setOpen(true)
  }

  /** A card bill is paid through the entry form, filled in from the reminder. An EMI has a form of its own. */
  const payReminder = (reminder: Reminder) => {
    setOpen(false)
    setPayingEmi(null)
    setHealthOf(null)
    setUploading(false)
    if (reminder.kind === 'emi') return setPayingEmi({ emi: reminder.emi, name: reminder.name })
    const card = cards.find((item) => item.id === reminder.cardId)
    setDraft({ ...emptyDraft('Card bill payment', todayIso()), amount: reminder.amount, status: 'paid', card: card?.name ?? '', bank: card?.bank ?? '', account: accounts.find((account) => account.enabled)?.id ?? '' })
    setEditing(null)
    setFormErrors([])
    setOpen(true)
  }
  // A reminder picked under the bell on another screen waits here until the cards and accounts are in.
  useEffect(() => {
    if (!paying || !lines) return
    payReminder(paying)
    onPaying()
  }, [paying, lines])

  const options = entryOptions(categories)
  /** A type picked from the list brings its flow. A typed one takes the flow of the option it names, if any. */
  const chooseType = (type: string, picked?: Flow) => {
    const flow = picked ?? options.find((option) => option.name.toLowerCase() === type.trim().toLowerCase())?.flow ?? (editing ? draft.flow : '')
    const sameKind = resolveType(type, flow) === resolveType(draft.type, draft.flow)
    // An entry can carry a category that differs from its type. Picking another type replaces it.
    const category = picked !== undefined && type !== draft.type ? '' : draft.category
    // The holding is kept only while the entry is still about the same kind of investment.
    const keepsHolding = type === draft.type || (investmentEntry(type, flow) !== null && investmentEntry(type, flow) === investmentEntry(draft.type, draft.flow) && investmentKindOf(type) === investmentKindOf(draft.type))
    const own = holdingsFor(investments ?? [], type).own
    const holding = keepsHolding ? draft.investment : !editing && investmentEntry(type, flow) === 'paid-in' && own.length === 1 ? own[0].id : ''
    syncDraft({ ...draft, type, flow, category, investment: holding, investmentName: keepsHolding ? draft.investmentName : '', investmentIncluded: keepsHolding ? draft.investmentIncluded : '', status: sameKind ? draft.status : defaultStatus(type, flow) })
  }

  const syncDraft = (next: EntryDraft) => {
    setDraft(next)
  }

  /** Runs a status change from the list, then offers to undo it. */
  const changeStatus = async (key: string, change: () => Promise<{ text: string; undo: () => Promise<void> } | null>) => {
    if (statusBusyKey) return
    setStatusBusyKey(key)
    setError('')
    const previous = notice
    setNotice(null)
    let failure = ''
    try {
      setNotice(await change())
    } catch (err) {
      failure = plainError(err, 'Could not update the status.')
      // A failed undo can be tried again.
      if (key === 'undo') setNotice(previous)
    }
    await load()
    if (failure) setError(failure)
    setStatusBusyKey('')
  }

  const updateIncomeStatus = (line: Line, status: 'expected' | 'received' | 'delayed') => {
    const income = line.incomeRecord
    if (!income) return
    const write = async (status: 'expected' | 'received' | 'delayed') => { await api.saveIncome({
        id: income.id,
        source: income.source,
        description: income.description ?? '',
        categoryId: income.categoryId,
        accountId: income.accountId,
        expectedAmount: income.expectedAmount,
        expectedDate: income.expectedDate,
        notes: income.notes ?? '',
        status,
        actualAmount: status === 'received' ? (income.actualAmount ?? income.expectedAmount) : null,
        actualDate: status === 'received' ? (income.actualDate || todayIso()) : null,
        ledgerKind: income.ledgerKind,
      }) }
    // Income past its expected date reads as delayed even when it was saved as expected.
    const before = income.status === 'delayed' && income.expectedDate < todayIso() ? 'expected' : income.status as 'expected' | 'received' | 'delayed'
    void changeStatus(line.key, async () => {
      await write(status)
      return { text: `${line.type} marked ${status}.`, undo: () => write(before) }
    })
  }

  /** Settles what is left on an expense or receivable today, or takes its payments back. */
  const stepStatus = (line: Line) => {
    const step = statusStep(line)
    const edit = line.edit
    if (!step) return
    if (step.kind === 'income') return updateIncomeStatus(line, 'received')
    if (!edit || !('amountPaid' in edit)) return
    const kind = step.kind
    const record = (payment: { amount: string; paymentDate: string; accountId: string; notes: string }) => kind === 'expense'
      ? api.payExpense(edit.id, payment.amount, payment.paymentDate, payment.accountId)
      : api.repayReceivable(edit.id, payment.amount, payment.paymentDate, payment.accountId, payment.notes)
    void changeStatus(line.key, async () => {
      const before = await api.listRecordedPayments(kind, edit.id)
      if (!step.forward) {
        await api.deleteRecordedPayments(kind, before.map((payment) => payment.id))
        return { text: `${line.type} is no longer marked ${line.status}.`, undo: async () => { for (const payment of before) await record(payment) } }
      }
      const left = parsePaise(line.amount) - before.reduce((sum, payment) => sum + parsePaise(payment.amount), 0n)
      if (left <= 0n) return null
      const accountId = await ensureAccount(accounts, line.draft.account)
      await record({ amount: formatPaise(left), paymentDate: todayIso(), accountId, notes: '' })
      const added = (await api.listRecordedPayments(kind, edit.id)).filter((payment) => !before.some((item) => item.id === payment.id)).map((payment) => payment.id)
      const accountName = accounts.find((account) => account.id === accountId)?.name ?? 'your account'
      return {
        text: `${line.type} marked ${kind === 'expense' ? 'paid from' : 'repaid to'} ${accountName}, dated today.`,
        undo: () => api.deleteRecordedPayments(kind, added),
      }
    })
  }

  /** Records the money of a recurring entry on its own day. */
  const confirmWaiting = (entry: WaitingEntry) => {
    const name = entry.notes || entry.type
    void changeStatus(entry.id, async () => {
      if (entry.cardId) {
        await api.markCardPurchaseConfirmed(entry.id, true)
        return { text: `${name} confirmed. It is paid through the bill for ${cards.find((card) => card.id === entry.cardId)?.name ?? 'your card'}.`, undo: () => api.markCardPurchaseConfirmed(entry.id, false) }
      }
      const date = confirmDate(entry, todayIso())
      const accountId = await ensureAccount(accounts, entry.accountId ?? '')
      const accountName = accounts.find((account) => account.id === accountId)?.name ?? 'your account'
      if (entry.table === 'income') {
        await api.settleIncome(entry.id, accountId, { amount: entry.amount, date })
        return { text: `${name} confirmed, received in ${accountName} on ${formatDate(date)}.`, undo: () => api.settleIncome(entry.id, entry.accountId, null) }
      }
      await api.payExpense(entry.id, entry.amount, date, accountId)
      const added = (await api.listRecordedPayments('expense', entry.id)).map((payment) => payment.id)
      return { text: `${name} confirmed, paid from ${accountName} on ${formatDate(date)}.`, undo: () => api.deleteRecordedPayments('expense', added) }
    })
  }

  const skipWaiting = (entry: WaitingEntry) => {
    void changeStatus(entry.id, async () => {
      const undo = await api.skipEntry(entry.table, entry.id)
      return { text: `${entry.notes || entry.type} skipped for ${monthLabel(`${entry.date.slice(0, 7)}-01`)}.`, undo }
    })
  }

  const editWaiting = (entry: WaitingEntry) => {
    const line = lines?.find((item) => item.key === `${entry.table}-${entry.id}`)
    if (line) beginInline(line)
    // An entry left from an earlier month is edited in that month.
    else onMonth(`${entry.date.slice(0, 7)}-01`)
  }

  const removeLine = async (line: Line) => {
    const id = line.key.startsWith('card-pay-') ? line.key.slice('card-pay-'.length) : line.key.slice(line.key.indexOf('-') + 1)
    setInlineBusy(true)
    setNotice(null)
    try {
      if (line.upload) await api.deleteStatementUpload(line.upload)
      else if (line.key.startsWith('expense-')) await api.deleteExpense(id)
      else if (line.key.startsWith('income-')) await api.deleteIncome(id)
      else if (line.key.startsWith('receivable-')) await api.deleteReceivable(id)
      else if (line.key.startsWith('card-pay-')) await api.deleteCardPayment(id)
      setConfirmKey(null)
      load()
    } catch (err) {
      setError(plainError(err, 'Could not delete the entry.'))
    } finally {
      setInlineBusy(false)
    }
  }

  const fields = visibleFields(draft.type, draft.status, draft.flow).filter((field) => (field !== 'investment' || investments !== null) && (field !== 'actualDate' || draft.status !== 'paid' || leftToPay(draft, editing) > 0n))
  const editedLine = editing && lines?.find((line) => line.edit === editing)
  const repeatable = marks !== null && canRepeat(draft.type, draft.flow) && !editedLine?.recurring
  const repeatingLoan = repeat && repeatEvery === 'monthly' ? loanAlreadyRepeating(loans, draft) : undefined
  const extraFields = fields.filter((field) => OPTIONAL.has(field))
  const primaryFields = fields.filter((field) => !OPTIONAL.has(field)).sort((left, right) => ENTRY_FIELD_ORDER.indexOf(left) - ENTRY_FIELD_ORDER.indexOf(right))
  const hasLinkedPeople = lines?.some((line) => line.person) ?? false
  const visible = TABLE_COLUMNS.filter((column) => columns.includes(column.id) && (column.id !== 'person' || hasLinkedPeople))
  const toggleColumn = (id: ColumnId) => {
    if (id === 'amount') return
    setColumns((current) => {
      const next = current.includes(id) ? current.filter((column) => column !== id) : [...current, id]
      return TABLE_COLUMNS.map((column) => column.id).filter((column) => next.includes(column))
    })
  }

  const query = search.trim().toLowerCase()
  const activeFilter = FILTERS.find((item) => item.id === filter) ?? FILTERS[0]
  const shown = (lines ?? []).filter((line) => activeFilter.test(line) && (!query || [line.type, line.description, line.person, line.who, line.amount, ...(line.figures ?? []).map((figure) => figure.amount)].some((text) => text.toLowerCase().includes(query))))
  const bills = (lines ?? []).filter((line) => line.type !== 'Card bill due' && line.type !== 'Loan EMI' && line.recurring !== 'waiting' && stillToPay(line) > 0).sort((left, right) => (left.due || '9999').localeCompare(right.due || '9999'))
  const tools = (line: Line) => <RowTools line={line} confirming={confirmKey === line.key} busy={inlineBusy} onHealth={line.billCard ? () => setHealthOf(line.billCard ?? null) : undefined} onEdit={() => beginInline(line)} onAsk={() => setConfirmKey(line.key)} onCancel={() => setConfirmKey(null)} onConfirm={() => void removeLine(line)} />
  const showActivity = (nextFilter: Filter, nextSearch: string) => {
    setFilter(nextFilter)
    setSearch(nextSearch)
    document.getElementById('activity')?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }
  const hasDueCards = deck.some((item) => item.kind !== 'account' && item.month.due > 0n)
  const paise = (value: bigint) => money(formatPaise(value))
  const shows = (key: string) => widgetShown(widgets, key)
  const deckShows = { card: shows('cards'), loan: shows('emi'), account: shows('accounts') }
  const deckCards = deck.filter((item) => deckShows[item.kind]).map((item): DeckCard => {
    const entries = () => showActivity('all', item.source.name)
    if (item.kind === 'card') return { key: item.source.id, name: item.source.name, tone: 'credit', body: <CreditCardFace card={item.source} figures={item.month} money={paise} onEntries={entries} onHealth={() => setHealthOf(item.source.id)} /> }
    if (item.kind === 'loan') return { key: item.source.id, name: item.source.name, tone: 'loan', body: <LoanFace loan={item.source} figures={item.month} money={paise} onEntries={entries} /> }
    return { key: item.source.id, name: item.source.name, tone: 'account', body: <AccountFace account={item.source} figures={item.month} balanceOn={balanceDate(month.slice(0, 7), todayIso())} money={paise} onEntries={entries} /> }
  })
  const healthCard = cards.find((card) => card.id === healthOf)
  const described = (line: Line) => [line.description, ...(line.figures ?? []).map((figure) => `${figure.label} ${money(figure.amount)}`)].filter(Boolean).join(' · ')
  const signed = (line: Line) => `${line.positive ? '+' : ''}${money(line.amount)}`

  return (
    <section className="ledger-home">
      <header className="page-head">
        <div>
          <h1>{greeting()}, {name}</h1>
          <p>Here is how {monthLabel(month)} looks.</p>
        </div>
        <div className="page-head-actions">
          {month !== currentMonthStart() && <button type="button" className="text-btn" onClick={() => onMonth(currentMonthStart())}>This month</button>}
          <MonthNavigator monthStart={month} onMonthChange={onMonth} />
        </div>
      </header>
      {error && <Banner tone="error">{error} <button type="button" className="text-btn" onClick={() => void load()}>Retry</button></Banner>}
      {!report || !lines ? (!error && <LedgerSkeleton />) : (
        <>
          <div className={`overview${shows('projected') && (deckCards.length > 0 || deck.length === 0) ? '' : ' is-single'}`}>
            {shows('projected') && <article className="balance">
              <span className="balance-label">Projected closing</span>
              <div className="balance-figure" role="status">
                {closingShown(closing, month)
                  ? <strong>{money(report.projection.closing)}</strong>
                  : <button type="button" className="calculate" disabled={calculating} onClick={() => void calculate()}><Icon name="calculate" size={22} />{calculating ? 'Calculating…' : 'Calculate'}</button>}
              </div>
              <p>{closingShown(closing, month)
                ? `Expected at the end of ${monthLabel(month)}, once expected income arrives and this month’s dues are paid.`
                : `Not calculated yet with the latest entries for ${monthLabel(month)}. Tap Calculate to see it.`}</p>
              <dl className="balance-parts">
                <div>
                  <dt>Opening{manualOpening !== null ? ' · Manual' : ''} <button type="button" aria-label={manualOpening !== null ? 'Edit opening balance' : 'Set opening balance'} onClick={() => { setOpeningDraft(manualOpening ?? report.projection.opening); setOpeningEnabled(manualOpening !== null); setOpeningEditor(true) }}>{manualOpening !== null ? 'Edit' : 'Set'}</button></dt>
                  <dd>{money(report.openingBalance)}</dd>
                </div>
                {shows('expectedIncome') && <div><dt>Expected in</dt><dd>{money(report.expectedIncome)}</dd></div>}
                {shows('expenses') && <div><dt>Outgoing</dt><dd>{money(report.expensesPaid)}</dd></div>}
                {shows('upcomingDues') && <div><dt>Pending dues</dt><dd>{money(pendingDues(lines).toFixed(2))}</dd></div>}
              </dl>
            </article>}
            {deckCards.length > 0
              ? <CardDeck label="Cards, loans and accounts" cards={deckCards} />
              : deck.length === 0 && <div className="deck-empty"><span className="kind-icon"><Icon name="card" size={18} /></span><p>Your cards, loans and accounts will show here.</p><a className="text-btn" href="#/settings">Add them in Settings</a></div>}
          </div>
          <ConfirmList entries={waiting} accounts={accounts} cards={cards} investments={investments ?? []} busy={statusBusyKey !== ''} money={money} onConfirm={confirmWaiting} onEdit={editWaiting} onSkip={skipWaiting} />
          {shows('upcoming') && (bills.length > 0 || (!hasDueCards && waiting.length === 0)) && <section className="bills" aria-label="Other bills to pay">
            <header>
              <h2>{hasDueCards ? 'Other bills to pay' : 'Still to pay'}</h2>
              {bills.length > BILLS_SHOWN && <button type="button" className="text-btn" onClick={() => showActivity('unpaid', '')}>See all {bills.length}</button>}
            </header>
            {bills.length === 0 ? <p>Nothing left to pay for this month.</p> : (
              <ul>
                {bills.slice(0, BILLS_SHOWN).map((line) => (
                  <li key={line.key}>
                    <KindIcon type={line.type} />
                    <div><strong>{line.type}</strong><b>{money(stillToPay(line).toFixed(2))}</b><span className={line.due && line.due < todayIso() ? 'is-late' : ''}>{line.due ? dueHint(line.due) : 'No due date'}</span></div>
                  </li>
                ))}
              </ul>
            )}
          </section>}
          {openingEditor && <div className="manual-opening-panel">
            <div><strong>Opening balance for {monthLabel(month)}</strong><p>This month can start from a manual balance. Actual cash movements after this month starts continue into later months.</p></div>
            <label className="manual-opening-toggle"><input type="checkbox" checked={openingEnabled} onChange={(event) => setOpeningEnabled(event.target.checked)} />Use a manual opening balance</label>
            {openingEnabled && <Field label="Opening balance"><input inputMode="decimal" value={openingDraft} onChange={(event) => setOpeningDraft(event.target.value)} /></Field>}
            <div className="row"><Button tone="ghost" onClick={() => setOpeningEditor(false)}>Cancel</Button><Button onClick={() => void saveOpening()} disabled={openingBusy}>{openingBusy ? 'Saving…' : 'Save'}</Button></div>
          </div>}
          <section className="activity" id="activity" aria-label="Activity">
            <header className="activity-head">
              <h2>Activity</h2>
              <div className="chips" role="group" aria-label="Filter entries">
                {FILTERS.map((item) => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label} <span>{lines.filter(item.test).length}</span></button>)}
              </div>
              <label className="search-box"><Icon name="search" size={18} /><input type="search" placeholder="Search entries" aria-label="Search entries" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
              <ColumnGear open={columnsOpen} columns={columns} onToggle={() => setColumnsOpen((open) => !open)} onColumn={toggleColumn} />
            </header>
            {shown.length === 0 ? (
              <div className="empty">
                <span className="kind-icon"><Icon name={lines.length === 0 ? 'receipt' : 'search'} /></span>
                {lines.length === 0
                  ? <><h3>No entries for {monthLabel(month)}</h3><p>Add your first one with the + button, or press N.</p></>
                  : <><h3>No matching entries</h3><p>Try another filter or search.</p><button type="button" className="text-btn" onClick={() => { setFilter('all'); setSearch('') }}>Show all entries</button></>}
              </div>
            ) : (
              <>
                <div className="ledger-table">
                  <table>
                    <thead>
                      <tr>{visible.map((column) => <th key={column.id} className={`col-${column.id}${column.id === 'amount' ? ' num' : ''}`}>{column.label}</th>)}<th className="actions-head"><span className="sr-only">Actions</span></th></tr>
                    </thead>
                    <tbody>
                      {shown.map((line) => {
                        const late = stillToPay(line) > 0 && line.due !== '' && line.due < todayIso()
                        const values: Record<ColumnId, ReactNode> = {
                          type: <span className="type-cell"><KindIcon type={line.type} />{line.type}</span>,
                          description: described(line) || '—',
                          person: line.person || '—',
                          party: line.who || '—',
                          amount: signed(line),
                          bill: line.bill ? formatDate(line.bill) : '—',
                          due: line.due ? <span className={late ? 'is-late' : ''} title={late ? dueHint(line.due) : undefined}>{formatDate(line.due)}</span> : '—',
                          status: <LineStatus line={line} busy={statusBusyKey !== ''} onChange={updateIncomeStatus} onStep={stepStatus} />,
                        }
                        return <tr key={line.key}>
                          {visible.map((column) => <td key={column.id} className={`col-${column.id}${column.id === 'amount' ? ` num${line.positive ? ' amount-pos' : ''}` : ''}`}>{values[column.id]}</td>)}
                          <td>{tools(line)}</td>
                        </tr>
                      })}
                    </tbody>
                  </table>
                </div>
                <ul className="mobile-list">
                  {shown.map((line) => <li key={line.key}>
                    <KindIcon type={line.type} />
                    <div className="mobile-main">
                      <strong>{line.figures ? line.type : line.description || line.type}</strong>
                      <span>{[line.figures ? '' : line.description ? line.type : '', line.who, line.person, line.figures ? described(line) : ''].filter(Boolean).join(' · ')}</span>
                    </div>
                    <b className={line.positive ? 'amount-pos' : ''}>{signed(line)}</b>
                    <div className="mobile-foot"><LineStatus line={line} busy={statusBusyKey !== ''} onChange={updateIncomeStatus} onStep={stepStatus} />{line.due && <span>{!line.positive ? 'Due' : line.status === 'received' ? 'Expected' : 'By'} {formatDate(line.due)}</span>}{tools(line)}</div>
                  </li>)}
                </ul>
              </>
            )}
          </section>
        </>
      )}
      <button type="button" className="add-entry add-statement" aria-label="Upload statement" title="Upload statement" disabled={!lines} onClick={() => setUploading(true)}><Icon name="statement" size={23} /></button>
      <button type="button" className="add-entry" aria-label="Add entry" title="Add entry (N)" onClick={startNew}><Icon name="plus" size={26} /></button>
      {notice && (
        <div className="settings-message" role="status">
          <Banner tone="ok">{notice.text} {notice.undo && <button type="button" className="text-btn" onClick={() => void changeStatus('undo', async () => { await notice.undo?.(); return null })}>Undo</button>}</Banner>
          <button type="button" className="edit-icon" aria-label="Dismiss" onClick={() => setNotice(null)}><Icon name="close" size={18} /></button>
        </div>
      )}
      {uploading && (
        <StatementSheet
          cards={cards} loans={loans} accounts={accounts} uploads={uploads} entered={entered} currency={currency} money={money}
          onClose={() => setUploading(false)}
          onSaved={(saved) => {
            setUploading(false)
            setNotice({ text: saved.text, undo: saved.undo })
            if (saved.month === month) void load()
            else onMonth(saved.month)
          }}
        />
      )}
      {healthCard && (
        <CardHealthSheet
          name={healthCard.name} month={month} money={money} onClose={() => setHealthOf(null)}
          health={cardHealth({ card: healthCard, purchases: withCardStatements(entered.expenses, uploads ?? []), payments: entered.cardPayments, uploads: uploads ?? [], monthKey: month.slice(0, 7), today: todayIso() })}
        />
      )}
      {payingEmi && (
        <EmiPaymentSheet
          emi={payingEmi.emi} name={payingEmi.name} accounts={accounts} currency={currency}
          onClose={() => setPayingEmi(null)}
          onSaved={(saved) => {
            setPayingEmi(null)
            setNotice(saved)
            void load()
          }}
        />
      )}
      {open && (
        <div className="sheet-back" onClick={() => setOpen(false)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label={editing ? 'Edit entry' : 'Add entry'} onClick={(event) => event.stopPropagation()}>
            <header className="entry-sheet-heading"><div><h2>{editing ? 'Edit entry' : 'Add entry'}</h2><p>{editing ? 'Update the linked record, amount, or dates.' : 'Choose a type to see the relevant fields.'}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={() => setOpen(false)}><Icon name="close" /></button></header>
            <form className="entry-form" onSubmit={async (event) => {
              event.preventDefault()
              const errors = validateEntry(draft)
              if (draft.status === 'paid' && fields.includes('actualDate') && draft.actualDate > todayIso()) errors.push('The paid date cannot be in the future.')
              const repeats = repeat && repeatable
              if (repeats && fields.includes('account') && !draft.account && accounts.filter((account) => account.enabled).length > 1) errors.push('Choose the account, so that it can repeat.')
              if (repeats && repeatUntil && repeatUntil < (draft.dueDate || draft.date)) errors.push('Choose an end date after the date of this entry.')
              setFormErrors(errors)
              if (errors.length || busy) return
              setBusy(true)
              setError('')
              try {
                const personName = draft.person.trim()
                const personExists = directoryPeople.some((person) => person.name.toLowerCase() === personName.toLowerCase()) || people.some((person) => person.personName.toLowerCase() === personName.toLowerCase())
                if (personName && !personExists) {
                  await api.savePerson({ name: personName })
                  setDirectoryPeople(await api.listPeople())
                }
                let saved = draft
                if (draft.investment === NEW_INVESTMENT) {
                  const same = sameHolding(investments ?? [], investmentKindOf(draft.type) ?? 'other', draft.investmentName)
                  if (same) throw new AppError(`You already have ${same.name} in Investments. Choose it from the list instead of adding it again.`)
                  const id = await createHolding(draft)
                  // A retry after a failed save must use this holding, not add another.
                  saved = { ...draft, investment: id, investmentName: '' }
                  setDraft(saved)
                  setInvestments(await api.listInvestments())
                }
                api.takeSaveNote()
                const entry = await saveDraft(saved, categories, accounts, cards, loans, people, editing, investments, newId.current)
                let note = api.takeSaveNote()
                if (repeats && entry && 'table' in entry) {
                  // The entry is already saved, so a failure here must not send the person back to save it twice.
                  try {
                    await api.repeatEntry(entry.table, entry.id, repeatEvery, repeatUntil)
                    note ||= `${saved.notes.trim() || saved.type.trim()} will be added ${everyLabel(repeatEvery).toLowerCase()} for you to confirm.`
                  } catch (err) {
                    console.error('Repeating an entry failed', err)
                    note = 'The entry was saved, but it was not set to repeat. Edit it to try again.'
                  }
                }
                setNotice(entry && 'undo' in entry ? entry : note ? { text: note } : null)
                setOpen(false)
                setEditing(null)
                load()
              } catch (err) {
                const message = plainError(err, 'Could not save the entry.')
                setFormErrors([message])
              } finally {
                setBusy(false)
              }
            }}>
              <FormError errors={formErrors} />
              <div className="entry-field entry-field-type"><KindField value={draft.type} flow={draft.flow} options={options} onChange={chooseType} /></div>
              <div className="entry-primary-grid">
                {primaryFields.map((field) => (
                  <div key={field} className={`entry-field entry-field-${field}`}>
                    <DraftField field={field} draft={draft} cards={cards} loans={loans} people={people} directoryPeople={directoryPeople} accounts={accounts} investments={investments ?? []} currency={currency} editing={editing} onChange={syncDraft} />
                  </div>
                ))}
              </div>
              {editing && extraFields.length > 0 && (
                <details className="entry-details">
                  <summary>Additional details</summary>
                  <div className="entry-secondary-grid">
                    {extraFields.map((field) => (
                      <DraftField key={field} field={field} draft={draft} cards={cards} loans={loans} people={people} directoryPeople={directoryPeople} accounts={accounts} investments={investments ?? []} currency={currency} editing={editing} onChange={syncDraft} />
                    ))}
                  </div>
                </details>
              )}
              {repeatable && <div className="entry-repeat">
                <label className="manual-opening-toggle"><input type="checkbox" checked={repeat} onChange={(event) => setRepeat(event.target.checked)} />Repeat this entry</label>
                {repeat && <div className="form-grid">
                  {canChoose && <RepeatsField value={repeatEvery} onChange={setRepeatEvery} />}
                  <Field label="End date (optional)"><input type="date" value={repeatUntil} onChange={(event) => setRepeatUntil(event.target.value)} /></Field>
                </div>}
                {repeat && <p className="hint">{repeatingLoan
                  ? `${repeatingLoan.name} already shows its EMI of ${money(repeatingLoan.emiAmount)} every month. If this is the same payment, do not repeat it, or it will count twice.`
                  : `A new entry is added ${everyLabel(repeatEvery).toLowerCase()} from its date for you to confirm, up to the end date if you set one.`}</p>}
              </div>}
              {editedLine?.recurring && <p className="hint">This entry repeats by itself. Changes here are for this one only. To change all of them, go to {whereToManage({ kind: editedLine.positive ? 'income' : 'expense', name: editedLine.type, investmentId: draft.investment || null })}.</p>}
              {draft.status === 'paid' && <p className="hint">Paid records a cash movement from the selected account.</p>}
              <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Add entry'}</Button></div>
            </form>
          </div>
        </div>
      )}
    </section>
  )
}

function KindField({ value, flow, options, onChange }: { value: string; flow: Flow; options: EntryOption[]; onChange: (type: string, flow?: Flow) => void }) {
  const [openList, setOpenList] = useState(false)
  // What is being typed. Null while the field shows the chosen type.
  const [text, setText] = useState<string | null>(null)
  const chosen = useRef({ name: value, flow })
  const query = (text ?? '').trim().toLowerCase()
  const closing = useRef(0)
  const begin = () => {
    window.clearTimeout(closing.current)
    setOpenList(true)
    if (text !== null) return
    chosen.current = { name: value, flow }
    setText('')
  }
  const shown = options.filter((option) => !query || option.name.toLowerCase().includes(query))
  return (
    <>
      <Field label="Entry type">
        <input
          role="combobox"
          aria-expanded={openList}
          aria-autocomplete="list"
          placeholder="Rent, Electricity, Salary…"
          value={text ?? value}
          onFocus={begin}
          onClick={begin}
          onChange={(event) => { setText(event.target.value); setOpenList(true); if (event.target.value.trim()) onChange(event.target.value); else onChange(chosen.current.name, chosen.current.flow) }}
          onBlur={() => { setText(null); closing.current = window.setTimeout(() => setOpenList(false), 150) }}
        />
        {openList && (
          <ul className="kind-menu" role="listbox">
            {shown.map((option) => (
              <li key={`${option.flow}-${option.name}`}>
                <button type="button" role="option" onMouseDown={(event) => event.preventDefault()} onClick={() => { onChange(option.name, option.flow); setText(null); setOpenList(false) }}><Icon name={option.flow === 'income' ? 'income' : kindIcon(option.name)} size={18} />{option.name}{option.flow === 'income' && <span className="kind-flow">Income</span>}</button>
              </li>
            ))}
            {shown.length === 0 && <li className="hint">Use “{(text ?? value).trim()}” as its own kind.</li>}
          </ul>
        )}
      </Field>
    </>
  )
}

function PersonField({ label, value, names, onChange }: { label: string; value: string; names: string[]; onChange: (name: string) => void }) {
  const [openList, setOpenList] = useState(false)
  // Every name shows until something is typed, even when the field already holds one.
  const [typed, setTyped] = useState(false)
  const [active, setActive] = useState(-1)
  const query = typed ? value.trim().toLowerCase() : ''
  const shown = names.filter((name) => name.toLowerCase().includes(query)).sort((left, right) => left.localeCompare(right))
  const begin = () => { if (!openList) { setTyped(false); setActive(-1); setOpenList(true) } }
  const choose = (name: string) => { onChange(name); setOpenList(false) }
  return (
    <Field label={label}>
      <input
        role="combobox"
        aria-expanded={openList}
        aria-controls="person-options"
        aria-autocomplete="list"
        aria-activedescendant={openList && shown[active] ? `person-option-${active}` : undefined}
        autoComplete="off"
        value={value}
        placeholder={names.length ? 'Choose or type a name' : 'Type a name'}
        onFocus={begin}
        onClick={begin}
        onChange={(event) => { onChange(event.target.value); setTyped(true); setActive(-1); setOpenList(true) }}
        onBlur={() => setOpenList(false)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (!openList) return begin()
            if (shown.length) setActive((current) => event.key === 'ArrowDown' ? (current + 1) % shown.length : (current <= 0 ? shown.length : current) - 1)
          } else if (event.key === 'Enter' && openList && shown[active]) {
            event.preventDefault()
            choose(shown[active])
          }
        }}
      />
      {openList && (
        <ul className="kind-menu" role="listbox" id="person-options" onMouseDown={(event) => event.preventDefault()}>
          {shown.map((name, index) => (
            <li key={name}><button type="button" role="option" id={`person-option-${index}`} aria-selected={index === active} tabIndex={-1} ref={(node) => { if (index === active) node?.scrollIntoView({ block: 'nearest' }) }} onClick={() => choose(name)}><Icon name="person" size={18} />{name}</button></li>
          ))}
          {shown.length === 0 && <li className="hint">{names.length === 0 && !value.trim() ? 'No saved names yet. Type one to save it with this entry.' : `“${value.trim()}” will be saved as a new name.`}</li>}
        </ul>
      )}
      <p className="hint">Choose an existing person or vendor, or type a new name; new names are saved when you add the entry.</p>
    </Field>
  )
}

function canDelete(line: Line): boolean {
  return line.upload !== undefined || line.key.startsWith('expense-') || line.key.startsWith('income-') || line.key.startsWith('receivable-') || line.key.startsWith('card-pay-')
}

function RowTools({ line, confirming, busy, onHealth, onEdit, onAsk, onCancel, onConfirm }: { line: Line; confirming: boolean; busy: boolean; onHealth?: () => void; onEdit: () => void; onAsk: () => void; onCancel: () => void; onConfirm: () => void }) {
  if (confirming) {
    return (
      <div className="row-actions">
        <button type="button" className="delete-confirm" aria-label="Confirm delete" disabled={busy} onClick={onConfirm}>Delete</button>
        <button type="button" className="edit-icon" aria-label="Keep entry" onClick={onCancel}><Icon name="close" size={18} /></button>
      </div>
    )
  }
  return (
    <div className="row-actions">
      {onHealth && <button type="button" className="edit-icon" aria-label={`Card health for ${line.who}`} title="Card health" onClick={onHealth}><Icon name="info" size={18} /></button>}
      {line.edit && <button type="button" className="edit-icon" aria-label="Edit" title="Edit" onClick={onEdit}><Icon name="edit" size={18} /></button>}
      {canDelete(line) && <button type="button" className="edit-icon" aria-label="Delete" title="Delete" onClick={onAsk}><Icon name="trash" size={18} /></button>}
    </div>
  )
}

type StatusStep = { kind: 'expense' | 'income' | 'receivable'; forward: boolean; label: string }

/** The status an entry can move to from the list. Card and loan entries follow their own payments, so they have none. */
function statusStep(line: Line): StatusStep | null {
  if (line.incomeRecord) return line.status === 'received' ? null : { kind: 'income', forward: true, label: 'Mark as received' }
  if (line.edit?.table === 'expense' && line.draft.paymentMethod !== 'credit_card') {
    return line.status === 'paid' ? { kind: 'expense', forward: false, label: 'Mark as not paid' } : { kind: 'expense', forward: true, label: 'Mark as paid' }
  }
  if (line.edit?.table === 'receivable') {
    return line.status === 'repaid' ? { kind: 'receivable', forward: false, label: 'Mark as not repaid' } : { kind: 'receivable', forward: true, label: 'Mark as repaid' }
  }
  return null
}

function LineStatus({ line, busy, onChange, onStep }: { line: Line; busy: boolean; onChange: (line: Line, status: 'expected' | 'received' | 'delayed') => void; onStep: (line: Line) => void }) {
  const step = statusStep(line)
  return (
    <span className="status-cell">
      <StatusValue line={line} busy={busy} onChange={onChange} />
      {step && <button type="button" className={`edit-icon status-step${step.forward ? '' : ' is-back'}`} aria-label={`${step.label}: ${line.description || line.type}`} title={step.label} disabled={busy} onClick={() => onStep(line)}><Icon name={step.forward ? 'arrow' : 'undo'} size={17} /></button>}
    </span>
  )
}

function StatusValue({ line, busy, onChange }: { line: Line; busy: boolean; onChange: (line: Line, status: 'expected' | 'received' | 'delayed') => void }) {
  if (line.incomeRecord) {
    return (
      <select
        className={`ledger-status-select status status-${line.status}`}
        aria-label={`Change status for ${line.description || line.type}`}
        value={line.status}
        disabled={busy}
        onChange={(event) => onChange(line, event.target.value as 'expected' | 'received' | 'delayed')}
      >
        <option value="expected">Expected</option>
        <option value="received">Received</option>
        <option value="delayed">Delayed</option>
      </select>
    )
  }
  if (line.recurring === 'waiting') return <span className={`status status-${line.status}`} title="Added by itself this month. Confirm it once it has gone through.">To confirm</span>
  return <span className={`status status-${line.status}`} title="Status follows its linked payments or schedule.">{line.status}</span>
}

function ColumnGear({ open, columns, onToggle, onColumn }: { open: boolean; columns: ColumnId[]; onToggle: () => void; onColumn: (id: ColumnId) => void }) {
  return (
    <div className="column-menu">
      <button type="button" className="edit-icon" aria-label="Columns" aria-expanded={open} title="Choose columns" onClick={onToggle}><Icon name="columns" /></button>
      {open && (
        <div className="kind-menu" role="group" aria-label="Table columns">
          {TABLE_COLUMNS.map((column) => (
            <label key={column.id}>
              <input type="checkbox" checked={columns.includes(column.id)} disabled={column.id === 'amount'} onChange={() => onColumn(column.id)} />
              {column.label}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

/** The ledger still opens if investments cannot be read. Their field is then left out and saved links stay as they are. */
async function loadInvestments(): Promise<{ investments: Investment[]; links: EntryLinks } | null> {
  try {
    const investments = await api.listInvestments()
    return investments && { investments, links: await api.listInvestmentLinks() }
  } catch (err) {
    console.error('Loading investments failed', err)
    return null
  }
}

/** The holdings an entry can belong to: those of its own kind, then the rest. */
function holdingsFor(investments: Investment[], type: string): { own: Investment[]; rest: Investment[] } {
  const active = investments.filter((investment) => investment.enabled)
  const kind = investmentKindOf(type)
  return { own: active.filter((investment) => investment.kind === kind), rest: active.filter((investment) => investment.kind !== kind) }
}

/** Adds the holding named in the entry form. It starts empty, so that the entry itself is what fills it. */
function createHolding(draft: EntryDraft): Promise<string> {
  const date = draft.date && draft.date < todayIso() ? draft.date : todayIso()
  const dayBefore = new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  return api.saveInvestment({
    kind: investmentKindOf(draft.type) ?? 'other', section: '', name: draft.investmentName, institution: '', invested: '0.00', currentValue: null, valuedOn: dayBefore,
    units: '', annualRate: '', monthlyAmount: '', startedOn: draft.date, maturesOn: '', maturityAmount: '', notes: '', enabled: true,
  }).catch((err: unknown) => {
    console.error('Adding an investment failed', err)
    throw new AppError('The new investment could not be saved. Please try again.')
  })
}

/** The day the money moves, as the holding's figures will judge it. */
const holdingDay = (draft: EntryDraft) => (investmentEntry(draft.type, draft.flow) === 'return' && draft.actualDate) || draft.date || draft.dueDate || todayIso()

/** The person's answer to whether the holding already has this money, or the likeliest one until they give it. */
function alreadyIncluded(draft: EntryDraft, holding: Investment | undefined): boolean {
  if (!holding) return false
  if (draft.investmentIncluded) return draft.investmentIncluded === 'yes'
  return likelyIncluded(holding, { day: holdingDay(draft), amount: draft.amount, paysIn: investmentEntry(draft.type, draft.flow) === 'paid-in' })
}

function HoldingField({ draft, investments, editing, onChange }: { draft: EntryDraft; investments: Investment[]; editing: boolean; onChange: (next: EntryDraft) => void }) {
  const paysIn = investmentEntry(draft.type, draft.flow) === 'paid-in'
  const { own, rest } = holdingsFor(investments, draft.type)
  const chosen = investments.find((investment) => investment.id === draft.investment)
  const listed = [...own, ...rest]
  const label = INVESTMENT_KINDS.find((kind) => kind.id === investmentKindOf(draft.type))?.label
  const option = (investment: Investment) => <option key={investment.id} value={investment.id}>{investment.name}</option>
  const withdraws = draft.type.trim().toLowerCase() === WITHDRAWAL_ENTRY.toLowerCase()
  const day = holdingDay(draft)
  const included = alreadyIncluded(draft, chosen)
  // Figures always include everything before their date, so there is only something to ask from that date on.
  const asks = chosen && (paysIn || withdraws) && (day >= chosen.valuedOn || included)
  const hint = !chosen
    ? draft.investment === NEW_INVESTMENT ? 'It is added to Investments when you save, starting with this amount. Fill in its other details there.' : 'Without one, this entry shows on the Investments screen but does not change your Wealth.'
    : !paysIn && !withdraws ? `Shows as a return from ${chosen.name}. Its value does not change.`
    : asks && included ? `The value of ${chosen.name} stays as it is, so nothing is counted twice. The money still ${paysIn ? 'leaves' : 'enters'} your account.`
    : !editing && !asks ? `The figures for ${chosen.name} were entered as on ${formatDate(chosen.valuedOn)}, so an entry for this date is taken as already in them.`
    : paysIn ? `Adds to ${chosen.name} once the entry is paid.` : `Comes off the value of ${chosen.name} once the entry is received.`
  return (
    <>
      <Field label="Investment (optional)">
        <select value={draft.investment} onChange={(event) => onChange({ ...draft, investment: event.target.value, investmentIncluded: '' })}>
          <option value="">Not linked</option>
          {own.length > 0 && rest.length > 0
            ? <><optgroup label={label}>{own.map(option)}</optgroup><optgroup label="Other investments you hold">{rest.map(option)}</optgroup></>
            : listed.map(option)}
          {chosen && !listed.includes(chosen) && option(chosen)}
          {paysIn && <option value={NEW_INVESTMENT}>Add a new investment…</option>}
        </select>
      </Field>
      {draft.investment === NEW_INVESTMENT && <div className="holding-name"><Field label="Name of the new investment"><input value={draft.investmentName} onChange={(event) => onChange({ ...draft, investmentName: event.target.value })} /></Field></div>}
      {asks && <div className="holding-name"><Field label={withdraws ? `Have you already taken this off ${chosen.name}?` : `Have you already added this money to ${chosen.name}?`}>
        <select value={included ? 'yes' : 'no'} onChange={(event) => onChange({ ...draft, investmentIncluded: event.target.value as 'yes' | 'no' })}>
          <option value="no">{withdraws ? 'No, take it off its value' : 'No, add it to its value'}</option>
          <option value="yes">Yes, its value is already up to date</option>
        </select>
      </Field></div>}
      <p className="hint">{hint}</p>
    </>
  )
}

function CardField({ draft, cards, onChange }: {
  draft: EntryDraft
  cards: CardRow[]
  onChange: (next: EntryDraft) => void
}) {
  const selected = cards.find((card) => card.name.toLowerCase() === draft.card.trim().toLowerCase())
  return (
    <Field label="Card">
      <select value={draft.card} onChange={(event) => {
        const card = cards.find((item) => item.name === event.target.value)
        const cycle = card ? cardCycle(draft.date || todayIso(), card.billingDay, card.dueDay) : { billDate: '', dueDate: '' }
        onChange({ ...draft, card: event.target.value, bank: card?.bank ?? draft.bank, ...cycle })
      }}>
        <option value="">{cards.length ? 'Choose a card' : 'No cards yet'}</option>
        {cards.map((card) => <option key={card.id} value={card.name}>{card.name}</option>)}
      </select>
      {!cards.length && <p className="hint">Add a card in Settings before recording a card entry.</p>}
      {selected && <p className="hint">Bill and due dates use this card’s saved cycle.</p>}
    </Field>
  )
}

function DraftField({ field, draft, cards, loans, people, directoryPeople, accounts, investments, currency, editing, onChange }: {
  field: FieldKey
  draft: EntryDraft
  cards: CardRow[]
  loans: LoanRow[]
  people: ReceivableRow[]
  directoryPeople: Person[]
  accounts: Account[]
  investments: Investment[]
  currency: string
  editing: EditTarget | null
  onChange: (next: EntryDraft) => void
}) {
  const set = (patch: Partial<EntryDraft>) => onChange({ ...draft, ...patch })
  if (field === 'description') return <Field label="Description"><input value={draft.description} onChange={(event) => set({ description: event.target.value })} /></Field>
  if (field === 'amount') return <Field label="Amount"><div className="amount-input"><i aria-hidden="true">{currency === 'INR' ? '₹' : currency}</i><input inputMode="decimal" placeholder="0.00" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /></div></Field>
  if (field === 'date') return <Field label="Date"><input type="date" value={draft.date} onChange={(event) => {
    const date = event.target.value
    const card = canonicalType(draft.type) === 'Card Expense' ? cards.find((item) => item.name.toLowerCase() === draft.card.trim().toLowerCase()) : undefined
    set({ date, ...(card ? cardCycle(date, card.billingDay, card.dueDay) : {}) })
  }} /></Field>
  if (field === 'dueDate') return <Field label="Due date"><input type="date" value={draft.dueDate} onChange={(event) => set({ dueDate: event.target.value })} /></Field>
  if (field === 'billDate') return <Field label="Bill date"><input type="date" value={draft.billDate} onChange={(event) => set({ billDate: event.target.value })} /></Field>
  if (field === 'status') return (
    <Field label="Status">
      <select value={draft.status} onChange={(event) => set({ status: event.target.value })}>
        {['pending', 'paid', 'partial', 'expected', 'received', 'overdue', 'delayed'].map((status) => <option key={status} value={status}>{status[0].toUpperCase() + status.slice(1)}</option>)}
      </select>
    </Field>
  )
  if (field === 'card' && editing?.table === 'card-payment') return <Field label="Card"><input value={draft.card} readOnly /></Field>
  if (field === 'card') return <CardField draft={draft} cards={cards} onChange={onChange} />
  if (field === 'loan') return <Field label="Loan"><select value={draft.loan} onChange={(event) => set({ loan: event.target.value, amount: draft.amount || (loans.find((loan) => loan.name === event.target.value)?.emiAmount ?? '') })}><option value="">{loans.length ? 'Choose a loan' : 'No loans yet'}</option>{loans.map((loan) => <option key={loan.id} value={loan.name}>{loan.name}</option>)}</select>{!loans.length && <p className="hint">Add a loan in Settings first.</p>}</Field>
  if (field === 'person') {
    const names = [...new Set([...directoryPeople.map((person) => person.name), ...people.map((person) => person.personName)])]
    const required = canonicalType(draft.type) === 'Receivable'
    return <PersonField label={required ? 'Person / Vendor' : 'Person / Vendor (optional)'} value={draft.person} names={names} onChange={(person) => set({ person })} />
  }
  if (field === 'receivable') return (
    <Field label="Receivable">
      <select value={draft.receivable} onChange={(event) => set({ receivable: event.target.value })}>
        <option value="">Choose</option>
        {people.map((person) => <option key={person.id} value={person.id}>{person.personName}</option>)}
      </select>
    </Field>
  )
  if (field === 'investment') return <HoldingField draft={draft} investments={investments} editing={editing !== null} onChange={onChange} />
  if (field === 'source') return <Field label="Source"><input value={draft.source} onChange={(event) => set({ source: event.target.value })} /></Field>
  if (field === 'actualDate' && draft.status === 'paid') return <Field label="Paid on"><input type="date" max={todayIso()} value={paidOn(draft, !editing, todayIso())} onChange={(event) => set({ actualDate: event.target.value })} /></Field>
  if (field === 'actualDate') return <Field label="Received on"><input type="date" value={draft.actualDate} onChange={(event) => set({ actualDate: event.target.value })} /></Field>
  if (field === 'lender') return <Field label="Lender"><input value={draft.lender} onChange={(event) => set({ lender: event.target.value })} /></Field>
  if (field === 'loanType') return <Field label="Loan type"><input value={draft.loanType} onChange={(event) => set({ loanType: event.target.value })} /></Field>
  if (field === 'bank') return <Field label="Bank"><input value={draft.bank} onChange={(event) => set({ bank: event.target.value })} /></Field>
  if (field === 'notes') return <Field label="What’s this for? (optional)"><input value={draft.notes} onChange={(event) => set({ notes: event.target.value })} /></Field>
  if (field === 'statementRef') return <Field label="Statement reference"><input value={draft.statementRef} onChange={(event) => set({ statementRef: event.target.value })} /></Field>
  if (field === 'category') return <Field label="Category"><input value={draft.category} onChange={(event) => set({ category: event.target.value })} /></Field>
  if (field === 'paymentMethod') return <Field label="Payment method"><input value={draft.paymentMethod} onChange={(event) => set({ paymentMethod: event.target.value })} /></Field>
  if (field === 'account') return (
    <Field label="Account">
      <select value={draft.account} onChange={(event) => set({ account: event.target.value })}>
        <option value="">{accounts.some((account) => account.enabled) ? 'Choose an account' : 'No active accounts'}</option>
        {accounts.filter((account) => account.enabled || account.id === draft.account).map((account) => <option key={account.id} value={account.id}>{account.name}{account.enabled ? '' : ' (disabled)'}</option>)}
      </select>
      {!accounts.some((account) => account.enabled) && <p className="hint">Add or enable an account in Settings first.</p>}
    </Field>
  )
  if (field === 'tenure') return <Field label="Tenure left"><input value={draft.tenure} onChange={(event) => set({ tenure: event.target.value })} /></Field>
  if (field === 'rate') return <Field label="Interest rate"><input value={draft.rate} onChange={(event) => set({ rate: event.target.value })} /></Field>
  return null
}

const UNPAID = new Set(['pending', 'partial', 'overdue', 'upcoming'])

/** Card purchases are left out here. They count through the card bill line in the month the bill is due. */
function stillToPay(line: Line): number {
  if (line.positive || line.type === 'Receivable' || line.type === 'Card expense' || !UNPAID.has(line.status)) return 0
  const paid = line.edit && 'amountPaid' in line.edit ? Number(line.edit.amountPaid) : 0
  return Math.max(0, Number(line.amount) - paid)
}

function pendingDues(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + stillToPay(line), 0)
}

function CreditCardFace({ card, figures, money, onEntries, onHealth }: { card: CardRow; figures: CardMonth; money: (value: bigint) => string; onEntries: () => void; onHealth: () => void }) {
  const late = figures.due > 0n && figures.dueDate < todayIso()
  const note = figures.due > 0n
    ? `${dueHint(figures.dueDate)}${figures.due < figures.billed ? `, part paid of ${money(figures.billed)}` : ''}`
    : figures.billed > 0n ? 'Bill paid' : 'No bill due this month'
  return (
    <>
      <header><Icon name="card" /><div><strong>{card.name}</strong><span>{card.bank === card.name ? 'Credit card' : `${card.bank} credit card`}</span></div><button type="button" className="deck-info" aria-label={`Card health for ${card.name}`} title="Card health" onClick={onHealth}><Icon name="info" size={18} /></button><button type="button" onClick={onEntries}>Entries</button></header>
      <div className="deck-main"><span>Due this month</span><b>{money(figures.due)}</b><em className={late ? 'is-late' : ''}>{note}</em></div>
      <dl>
        <div><dt>Bill date</dt><dd>{formatDate(figures.billDate)}</dd></div>
        <div><dt>Due date</dt><dd>{formatDate(figures.dueDate)}</dd></div>
        <div><dt>Outstanding</dt><dd>{money(figures.outstanding)}</dd></div>
      </dl>
    </>
  )
}

function LoanFace({ loan, figures, money, onEntries }: { loan: LoanRow; figures: LoanMonth; money: (value: bigint) => string; onEntries: () => void }) {
  const late = figures.due > 0n && figures.dueDate < todayIso()
  const note = figures.due > 0n
    ? `${dueHint(figures.dueDate)}${figures.due < figures.emi ? `, part paid of ${money(figures.emi)}` : ''}`
    : figures.emi > 0n ? 'EMI paid' : 'No EMI this month'
  return (
    <>
      <header><Icon name="bank" /><div><strong>{loan.name}</strong><span>{loan.lender === loan.name ? 'Loan' : `${loan.lender} loan`}</span></div><button type="button" onClick={onEntries}>Entries</button></header>
      <div className="deck-main"><span>EMI due this month</span><b>{money(figures.due)}</b><em className={late ? 'is-late' : ''}>{note}</em></div>
      <dl>
        <div><dt>Due date</dt><dd>{figures.dueDate ? formatDate(figures.dueDate) : '—'}</dd></div>
        <div><dt>EMIs left</dt><dd>{figures.emisLeft} of {figures.emisTotal}</dd></div>
        <div><dt>Principal left</dt><dd>{money(parsePaise(figures.principal))}</dd></div>
      </dl>
    </>
  )
}

const ACCOUNT_KINDS: Record<Account['kind'], string> = { bank: 'Bank account', cash: 'Cash', upi: 'UPI' }

function AccountFace({ account, figures, balanceOn, money, onEntries }: { account: Account; figures: AccountMonth; balanceOn: string; money: (value: bigint) => string; onEntries: () => void }) {
  return (
    <>
      <header><Icon name={account.kind === 'bank' ? 'bank' : account.kind === 'upi' ? 'phone' : 'receipt'} /><div><strong>{account.name}</strong><span>{ACCOUNT_KINDS[account.kind]}</span></div><button type="button" onClick={onEntries}>Entries</button></header>
      <div className="deck-main">
        <span>{balanceOn === todayIso() ? 'Balance today' : `Balance on ${formatDate(balanceOn)}`}</span>
        <b>{figures.balance === null ? '—' : money(figures.balance)}</b>
        {figures.balance === null && <em>Opened on {formatDate(account.openingOn)}</em>}
      </div>
      <dl>
        <div><dt>Spent</dt><dd>{money(figures.spent)}</dd></div>
        <div><dt>Received</dt><dd>{money(figures.received)}</dd></div>
        {figures.lent > 0n && <div><dt>Lent</dt><dd>{money(figures.lent)}</dd></div>}
      </dl>
    </>
  )
}

function LedgerSkeleton() {
  return (
    <div className="skeleton" role="status">
      <span className="sr-only">Loading the month…</span>
      <div className="overview"><i /><i /></div>
      <i />
    </div>
  )
}

/** Whatever is due comes first, soonest date first, then the other cards and loans, then accounts. */
function buildDeck(month: string, cards: CardRow[], loans: LoanRow[], accounts: Account[], purchases: CardPurchase[], emis: EmiTrackerRow[], cardPayments: CardPayment[], movements: AccountMovement[]): DeckItem[] {
  const monthKey = month.slice(0, 7)
  const owed = [
    ...cards
      .map((card) => ({ kind: 'card' as const, source: card, month: cardMonth(card, purchases, cardPayments, monthKey, todayIso()) }))
      .filter((item) => item.source.enabled || item.month.outstanding > 0n || item.month.due > 0n),
    ...loans
      .map((loan) => ({ kind: 'loan' as const, source: loan, month: loanMonth(loan, emis) }))
      .filter((item) => item.source.status === 'active' || item.month.emi > 0n),
  ]
  const due = owed.filter((item) => item.month.due > 0n).sort((left, right) => left.month.dueDate.localeCompare(right.month.dueDate))
  return [
    ...due,
    ...owed.filter((item) => item.month.due === 0n),
    ...accounts.filter((account) => account.enabled).map((account) => ({ kind: 'account' as const, source: account, month: accountMonth(account, movements, monthKey, todayIso()) })),
  ]
}

function buildLines(month: string, expenses: ExpenseRow[], billed: CardPurchase[], uploads: StatementUpload[], income: IncomeRow[], emis: EmiTrackerRow[], receivables: ReceivableRow[], cards: CardRow[], loans: LoanRow[], statements: { id: string; cardId: string; statementDate: string; dueDate: string; totalDue: string }[], payments: { id: string; statementId: string; accountId: string; amount: string; paymentDate: string; updatedAt: string }[], accounts: Account[], links?: EntryLinks, marks?: RecurringMarks | null): Line[] {
  const monthKey = month.slice(0, 7)
  const within = (date: string | null) => Boolean(date && date.startsWith(monthKey))
  const lines: Line[] = []
  const recurring = (mark: boolean | undefined, open: boolean) => mark === undefined ? undefined : mark && open ? 'waiting' as const : 'repeats' as const
  const cardPayments = paymentsByCard(statements, payments)
  const balances = cardPurchaseBalances(billed, cardPayments)
  const monthUploads = uploads.filter((upload) => upload.month === month)
  const billUpload = (cardId: string) => monthUploads.find((upload) => upload.kind === 'card' && upload.cardId === cardId)
  const unpaidBills = cardBillsDue(billed, cardPayments, monthKey)
  // A paid bill has no line of its own, but its statement stays listed so that it can be removed.
  const paidBills = monthUploads.flatMap((upload) => upload.kind === 'card' && !unpaidBills.some((bill) => bill.cardId === upload.cardId)
    ? [{ cardId: upload.cardId, billDate: upload.statementDate, dueDate: upload.dueDate, amount: upload.amountDue, partial: false, paid: true }]
    : [])
  for (const bill of [...unpaidBills.map((bill) => ({ ...bill, paid: false })), ...paidBills]) {
    const upload = billUpload(bill.cardId)
    lines.push({
      key: `card-due-${bill.cardId}-${bill.dueDate}`,
      type: 'Card bill due',
      description: upload ? `From statement dated ${formatDate(upload.kind === 'card' ? upload.statementDate : bill.billDate)}` : `Bill dated ${formatDate(bill.billDate)}`,
      person: '',
      who: cards.find((card) => card.id === bill.cardId)?.name ?? '',
      amount: bill.amount,
      bill: bill.billDate,
      due: bill.dueDate,
      status: bill.paid ? 'paid' : bill.dueDate < todayIso() ? 'overdue' : bill.partial ? 'partial' : 'pending',
      sortAt: upload?.updatedAt ?? '',
      positive: false,
      edit: null,
      locked: 'This is the unpaid total of the card purchases on this bill.',
      draft: emptyDraft('Card bill payment', bill.dueDate),
      billCard: bill.cardId,
      upload: upload?.id,
      figures: upload?.kind === 'card' && upload.outstanding ? [{ label: 'Outstanding', amount: upload.outstanding }] : undefined,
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
      who: accounts.find((account) => account.id === upload.accountId)?.name ?? '',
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
    const cardName = cards.find((item) => item.id === expense.cardId)?.name ?? ''
    const accountName = accounts.find((account) => account.id === expense.accountId)?.name ?? ''
    const expenseDraft = emptyDraft(card ? 'Card expense' : expense.name, card ? purchaseDateOf(expense) : expense.billingDate)
    if (card) expenseDraft.billDate = expense.billingDate
    expenseDraft.flow = card ? '' : 'expense'
    expenseDraft.amount = expense.amount
    expenseDraft.notes = distinctNote(expense.notes, expense.name)
    expenseDraft.dueDate = expense.dueDate ?? ''
    expenseDraft.status = expense.status
    expenseDraft.paymentMethod = expense.paymentMethod
    expenseDraft.account = expense.accountId ?? ''
    expenseDraft.card = cardName
    expenseDraft.person = expense.personName ?? ''
    const expenseLink = links?.expenses.get(expense.id)
    expenseDraft.investment = expenseLink?.investmentId ?? ''
    expenseDraft.investmentIncluded = !expenseLink ? '' : expenseLink.included ? 'yes' : 'no'
    expenseDraft.category = expense.categoryName === expense.name ? '' : expense.categoryName
    lines.push({
      key: `expense-${expense.id}`,
      type: card ? 'Card expense' : expense.name,
      description: expenseDraft.notes,
      person: expense.personName ?? '',
      who: card ? cardName : accountName,
      amount: expense.amount,
      bill: card ? expense.billingDate : '',
      due: expense.dueDate ?? '',
      status: card && balances.get(expense.id) === 0n ? 'paid' : expense.status,
      sortAt: expense.updatedAt,
      positive: false,
      edit: { table: 'expense', id: expense.id, amountPaid: expense.amountPaid },
      locked: null,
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
    const incomeAccount = accounts.find((account) => account.id === entry.accountId)?.name ?? ''
    lines.push({
      key: `income-${entry.id}`,
      type: entry.source,
      description: incomeDraft.notes,
      person: '',
      who: incomeAccount,
      amount: incomeDraft.amount,
      bill: '',
      due: entry.expectedDate,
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
    lines.push({
      key: `emi-${emi.id}`,
      type: 'Loan EMI',
      description: emi.lender === emi.loanName ? '' : emi.lender,
      person: '',
      who: emi.loanName,
      amount: emi.emiAmount,
      bill: '',
      due: emi.dueDate,
      status: emi.status,
      sortAt: '',
      positive: false,
      edit: null,
      locked: 'This EMI comes from the loan schedule.',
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
      who: accounts.find((account) => account.id === receivable.accountId)?.name ?? '',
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
    if (lines.some((line) => line.who === loan.name && line.type === 'Loan EMI')) continue
    if (!loan.emiStartDate.startsWith(monthKey)) continue
    lines.push({
      key: `loan-${loan.id}`,
      type: 'Loan EMI',
      description: loan.lender === loan.name ? '' : loan.lender,
      person: '',
      who: loan.name,
      amount: loan.emiAmount,
      bill: '',
      due: loan.emiStartDate,
      status: loan.status,
      sortAt: '',
      positive: false,
      edit: null,
      locked: 'This EMI comes from the loan schedule.',
      draft: emptyDraft('Loan EMI', loan.emiStartDate),
    })
  }
  for (const payment of payments) {
    if (!within(payment.paymentDate)) continue
    const statement = statements.find((item) => item.id === payment.statementId)
    const cardName = cards.find((card) => card.id === statement?.cardId)?.name ?? ''
    const paymentDraft = emptyDraft('Card bill payment', payment.paymentDate)
    paymentDraft.amount = payment.amount
    paymentDraft.card = cardName
    paymentDraft.account = payment.accountId
    paymentDraft.status = 'paid'
    lines.push({
      key: `card-pay-${payment.id}`,
      type: 'Card bill payment',
      description: '',
      person: '',
      who: cardName,
      amount: payment.amount,
      bill: statement?.statementDate ?? '',
      due: statement?.dueDate ?? '',
      status: 'paid',
      sortAt: payment.updatedAt,
      positive: false,
      edit: { table: 'card-payment', id: payment.id },
      locked: null,
      draft: paymentDraft,
    })
  }
  return lines.sort((left, right) => right.sortAt.localeCompare(left.sortAt))
}

/** What is not paid yet on the expense in the form. */
function leftToPay(draft: EntryDraft, editing: EditTarget | null): bigint {
  const amount = /^\d+(\.\d{1,2})?$/.test(draft.amount.trim()) ? parsePaise(draft.amount.trim()) : 1n
  return amount - (editing?.table === 'expense' ? parsePaise(editing.amountPaid) : 0n)
}

/** Saves the entry. Gives back where it went, or for an EMI what to tell the person, or null for one that cannot repeat. */
async function saveDraft(draft: EntryDraft, categories: Category[], accounts: Account[], cards: CardRow[], loans: LoanRow[], people: ReceivableRow[], editing: EditTarget | null, investments: Investment[] | null, newId: string): Promise<{ table: 'expense' | 'income'; id: string } | { text: string; undo: () => Promise<void> } | null> {
  const investmentId = investments ? draft.investment || null : undefined
  const investmentIncluded = alreadyIncluded(draft, investments?.find((investment) => investment.id === draft.investment))
  const amount = Number(draft.amount).toFixed(2)
  const date = draft.date || draft.dueDate || todayIso()
  const kind = resolveType(draft.type, draft.flow)
  const name = draft.type.trim()
  if (kind === 'Income' || kind === 'Investment Credit' || kind === 'Refund') {
    const category = await categoryId(draft.category || name, 'income', categories)
    const received = draft.status === 'received' || draft.status === 'paid'
    const accountId = received ? await ensureAccount(accounts, draft.account) : (draft.account || accounts.find((account) => account.enabled)?.id || null)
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
    })
    return { table: 'income', id }
  }
  if (kind === 'Receivable') {
    if (!draft.person.trim()) throw new AppError('Enter a person or vendor for this receivable.')
    const accountId = await ensureAccount(accounts, draft.account)
    const receivableEdit = editing?.table === 'receivable' ? people.find((person) => person.id === editing.id) : undefined
    if (receivableEdit && Number(amount) < Number(receivableEdit.amountRepaid)) throw new AppError('Amount lent cannot be less than repayments already received.')
    await api.saveReceivable({ id: editing?.table === 'receivable' ? editing.id : undefined, personName: draft.person, accountId, amount, dateLent: date, expectedDate: draft.dueDate, notes: draft.notes })
    return null
  }
  if (kind === 'Repayment Received') {
    const receivable = people.find((person) => person.id === draft.receivable) ?? people.find((person) => person.personName.toLowerCase() === draft.person.toLowerCase())
    if (!receivable) throw new AppError('Choose the receivable this repayment settles.')
    await api.repayReceivable(receivable.id, amount, date, receivable.accountId, draft.notes)
    return null
  }
  if (kind === 'Loan EMI') {
    const loan = loans.find((item) => item.name.toLowerCase() === draft.loan.toLowerCase())
    if (!loan) throw new AppError('Choose an existing loan. Add loans in Settings.')
    if (date > todayIso()) throw new AppError('The payment date cannot be in the future.')
    const emi = emiFor(await api.listUnpaidEmis('9999-12-31', loan.id), date)
    if (!emi) throw new AppError(`${loan.name} has no EMI left to pay.`)
    const left = parsePaise(emi.emiAmount) - parsePaise(emi.amountPaid)
    if (parsePaise(amount) > left) throw new AppError(`The EMI due ${formatDate(emi.dueDate)} has ${formatPaise(left)} left to pay. Enter that amount or less.`)
    const accountId = await ensureAccount(accounts, draft.account)
    const undo = await api.recordEmiPayment(emi, amount, date, accountId)
    return { text: `${loan.name} EMI due ${formatDate(emi.dueDate)} ${parsePaise(amount) < left ? 'part paid' : 'paid'} from ${accounts.find((account) => account.id === accountId)?.name ?? 'your account'}.`, undo }
  }
  if (kind === 'Card Expense' || kind === 'Card Bill Payment') {
    if (kind === 'Card Bill Payment' && editing?.table === 'card-payment') {
      const accountId = await ensureAccount(accounts, draft.account)
      await api.updateCardPayment(editing.id, amount, date, accountId)
      return null
    }
    const card = cards.find((item) => item.name.toLowerCase() === draft.card.toLowerCase())
    if (!card) throw new AppError('Choose an existing card. Add cards in Settings.')
    if (kind === 'Card Bill Payment') {
      await api.payCardBill(newId, card.id, amount, date, await ensureAccount(accounts, draft.account))
      return null
    }
    if (draft.status === 'paid') throw new AppError('A card purchase is not marked paid on its own. Record a card bill payment. Until then a past due date stays overdue.')
    const id = await api.saveExpense({
      id: editing?.table === 'expense' ? editing.id : undefined,
      newId,
      name: name || card.name,
      categoryId: null,
      accountId: null,
      cardId: card.id,
      personName: draft.person || null,
      amount,
      paymentMethod: 'credit_card',
      purchaseDate: date,
      billingDate: draft.billDate || date,
      dueDate: draft.dueDate,
      notes: draft.notes,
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
    paid,
  })
  return { table: 'expense', id: expenseId }
}

async function ensureAccount(accounts: Account[], preferred: string): Promise<string> {
  if (preferred && accounts.some((account) => account.id === preferred)) return preferred
  if (accounts.find((account) => account.enabled)?.id) return accounts.find((account) => account.enabled)!.id
  throw new AppError('Add an account in Settings before recording a payment.')
}

function distinctNote(note: string | null, kind: string): string {
  const text = (note ?? '').trim()
  if (!text || text.toLowerCase() === kind.trim().toLowerCase()) return ''
  return text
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

