import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ENTRY_KINDS, canonicalType, defaultStatus, displayKind, emptyDraft, validateEntry, visibleFields, type EntryDraft, type FieldKey } from '../domain/ledger'
import { parseQuickAdd } from '../domain/quickAdd'
import { Banner, Button, Field, FormError } from '../components/ui'
import { formatMoney, monthLabel, todayIso } from '../lib/format'
import type { Account, CardRow, Category, EmiTrackerRow, ExpenseRow, IncomeRow, LoanRow, Person, ReceivableRow, Report } from '../services/repository'
import * as api from '../services/repository'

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
}

const TABLE_COLUMNS = [
  { id: 'type', label: 'Type' },
  { id: 'description', label: 'Description' },
  { id: 'person', label: 'Person' },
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
const ENTRY_FIELD_ORDER: FieldKey[] = ['card', 'loan', 'account', 'person', 'receivable', 'amount', 'date', 'billDate', 'dueDate', 'status', 'source', 'actualDate', 'description']

export function Ledger({ month, currency }: { month: string; currency: string }) {
  const [report, setReport] = useState<Report | null>(null)
  const [lines, setLines] = useState<Line[] | null>(null)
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
  const [quick, setQuick] = useState('')
  const [draft, setDraft] = useState<EntryDraft>(() => emptyDraft('Expense', todayIso()))
  const [formErrors, setFormErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [editing, setEditing] = useState<EditTarget | null>(null)
  const [inlineBusy, setInlineBusy] = useState(false)
  const [statusBusyKey, setStatusBusyKey] = useState('')
  const [columns, setColumns] = useState<ColumnId[]>(readColumns)
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  const quickRef = useRef<HTMLInputElement>(null)

  const load = () => {
    setError('')
    Promise.all([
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
    ]).then(([nextReport, expenses, income, emis, receivables, nextCards, nextLoans, nextCategories, nextAccounts, statements, payments, savedPeople, monthOpening]) => {
      setReport(nextReport)
      setManualOpening(monthOpening)
      setOpeningEnabled(monthOpening !== null)
      setOpeningDraft(monthOpening ?? nextReport.projection.opening)
      setCards(nextCards)
      setLoans(nextLoans)
      setPeople(receivables)
      setDirectoryPeople(savedPeople)
      setCategories(nextCategories)
      setAccounts(nextAccounts)
      setLines(buildLines(month, expenses, income, emis, receivables, nextCards, nextLoans, statements, payments, nextAccounts))
    }).catch((err: Error) => setError(err.message))
  }

  useEffect(() => {
    localStorage.setItem('ledger-columns-v2', JSON.stringify(columns))
  }, [columns])

  useEffect(load, [month])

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
      setError(err instanceof Error ? err.message : 'Could not save the opening balance.')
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
        if (open) {
          setOpen(false)
          return
        }
        setConfirmKey(null)
        return
      }
      if (open || typing || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key.toLowerCase() === 'n') {
        event.preventDefault()
        setQuick('')
        setDraft(emptyDraft('Expense', todayIso()))
        setEditing(null)
        setFormErrors([])
        setNotice('')
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  useEffect(() => {
    if (open && !editing) quickRef.current?.focus()
  }, [open, editing])

  const beginInline = (line: Line) => {
    if (!line.edit) return
    setDraft({ ...line.draft })
    setEditing(line.edit)
    setQuick('')
    setFormErrors([])
    setNotice('')
    setOpen(true)
  }

  const startNew = () => {
    setDraft(emptyDraft('Expense', todayIso()))
    setEditing(null)
    setQuick('')
    setFormErrors([])
    setNotice('')
    setOpen(true)
  }

  const syncDraft = (next: EntryDraft) => {
    setDraft(next)
  }

  const updateIncomeStatus = async (line: Line, status: 'expected' | 'received' | 'delayed') => {
    const income = line.incomeRecord
    if (!income) return
    setStatusBusyKey(line.key)
    setError('')
    try {
      await api.saveIncome({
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
      })
      load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the status.')
    } finally {
      setStatusBusyKey('')
    }
  }

  const removeLine = async (line: Line) => {
    const id = line.key.startsWith('card-pay-') ? line.key.slice('card-pay-'.length) : line.key.slice(line.key.indexOf('-') + 1)
    setInlineBusy(true)
    try {
      if (line.key.startsWith('expense-')) await api.deleteExpense(id)
      else if (line.key.startsWith('income-')) await api.deleteIncome(id)
      else if (line.key.startsWith('receivable-')) await api.deleteReceivable(id)
      else if (line.key.startsWith('card-pay-')) await api.deleteCardPayment(id)
      setConfirmKey(null)
      load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the row.')
    } finally {
      setInlineBusy(false)
    }
  }

  const review = () => {
    const next = parseQuickAdd(quick, {
      ledgerMonth: month,
      today: todayIso(),
      cards: cards.map((card) => ({ name: card.name })),
      loans: loans.map((loan) => ({ name: loan.name, lender: loan.lender })),
      people: people.map((person) => person.personName),
    })
    if ((next.type === 'Expense' || next.type === 'Income') && next.description.trim()) {
      const named = next.description.trim()
      next.type = named
      next.source = next.source || named
      next.description = ''
    }
    next.type = displayKind(next.type)
    if (!next.date && !next.dueDate) next.date = todayIso()
    setDraft(next)
    setFormErrors([])
    setNotice('Review the suggestion, then add the entry.')
  }

  const fields = visibleFields(draft.type, draft.status)
  const primaryFields = fields.filter((field) => field !== 'notes' && !OPTIONAL.has(field)).sort((left, right) => ENTRY_FIELD_ORDER.indexOf(left) - ENTRY_FIELD_ORDER.indexOf(right))
  const money = (value: string) => formatMoney(value || '0', currency)
  const hasLinkedPeople = lines?.some((line) => line.person) ?? false
  const visible = TABLE_COLUMNS.filter((column) => columns.includes(column.id) && (column.id !== 'person' || hasLinkedPeople))
  const toggleColumn = (id: ColumnId) => {
    if (id === 'amount') return
    setColumns((current) => {
      const next = current.includes(id) ? current.filter((column) => column !== id) : [...current, id]
      return TABLE_COLUMNS.map((column) => column.id).filter((column) => next.includes(column))
    })
  }

  return (
    <section className="ledger-home">
      <div className="ledger-actions"><p>Review and manage this month’s financial activity.</p><Button onClick={startNew}>Add entry</Button></div>
      {error && <Banner tone="error">{error} <button type="button" className="text-btn" onClick={load}>Retry</button></Banner>}
      {!report || !lines ? <p>Loading the month…</p> : (
        <>
          <div className="metrics">
            <article className="metric"><div className="metric-label-row"><span>Opening{manualOpening !== null ? ' · Manual' : ''}</span><button type="button" className="metric-edit" onClick={() => { setOpeningDraft(manualOpening ?? report.projection.opening); setOpeningEnabled(manualOpening !== null); setOpeningEditor(true) }}>{manualOpening !== null ? 'Edit' : 'Set'}</button></div><strong>{money(report.openingBalance)}</strong></article>
            <article className="metric out"><span>Outgoing</span><strong>{money(report.expensesPaid)}</strong></article>
            <article className="metric in"><span>Expected in</span><strong>{money(report.expectedIncome)}</strong></article>
            <article className="metric due"><span>Pending dues</span><strong>{money(pendingDues(lines).toFixed(2))}</strong></article>
            <article className="metric closing"><span>Projected closing</span><strong>{money(report.projection.closing)}</strong></article>
          </div>
          {openingEditor && <div className="manual-opening-panel">
            <div><strong>Opening balance for {monthLabel(month)}</strong><p>This month can start from a manual balance. Actual cash movements after this month starts continue into later months.</p></div>
            <label className="manual-opening-toggle"><input type="checkbox" checked={openingEnabled} onChange={(event) => setOpeningEnabled(event.target.checked)} />Use a manual opening balance</label>
            {openingEnabled && <Field label="Opening balance"><input inputMode="decimal" value={openingDraft} onChange={(event) => setOpeningDraft(event.target.value)} /></Field>}
            <div className="row"><Button tone="ghost" onClick={() => setOpeningEditor(false)}>Cancel</Button><Button onClick={() => void saveOpening()} disabled={openingBusy}>{openingBusy ? 'Saving…' : 'Save'}</Button></div>
          </div>}
          {lines.length === 0 && <div className="empty"><h3>No entries for this month</h3><p>Add the first one with the Add entry button, or press N.</p></div>}
            <>
              <div className="ledger-table">
                <table>
                  <thead>
                    <tr>{visible.map((column) => <th key={column.id} className={`col-${column.id}${column.id === 'amount' ? ' num' : ''}`}>{column.label}</th>)}<th className="actions-head"><ColumnGear open={columnsOpen} columns={columns} onToggle={() => setColumnsOpen((open) => !open)} onColumn={toggleColumn} /></th></tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => {
                      const values: Record<ColumnId, ReactNode> = {
                        type: line.type,
                        description: line.description || '—',
                        person: line.person || '—',
                        party: line.who || '—',
                        amount: money(line.amount),
                        bill: line.bill || '—',
                        due: line.due || '—',
                        status: <LineStatus line={line} busy={statusBusyKey === line.key} onChange={updateIncomeStatus} />,
                      }
                      return <tr key={line.key}>
                        {visible.map((column) => <td key={column.id} className={`col-${column.id}${column.id === 'amount' ? ` num ${line.positive ? 'amount-pos' : 'amount-neg'}` : ''}`}>{values[column.id]}</td>)}
                        <td><RowTools line={line} confirming={confirmKey === line.key} busy={inlineBusy} onEdit={() => beginInline(line)} onAsk={() => setConfirmKey(line.key)} onConfirm={() => void removeLine(line)} /></td>
                      </tr>
                    })}
                  </tbody>
                </table>
              </div>
              <div className="cards-only">
                {lines.map((line) => <article className="card ledger-mobile-row" key={line.key}>
                  <div className="ledger-mobile-top"><strong>{line.description || line.type}</strong><b className={line.positive ? 'amount-pos' : 'amount-neg'}>{money(line.amount)}</b></div>
                  <div className="ledger-mobile-meta"><span>{line.type}</span>{line.person && <span>Person · {line.person}</span>}{line.who && <span>{line.who}</span>}{line.due && <span>Due {line.due}</span>}</div>
                  <div className="ledger-mobile-bottom"><LineStatus line={line} busy={statusBusyKey === line.key} onChange={updateIncomeStatus} /><RowTools line={line} confirming={confirmKey === line.key} busy={inlineBusy} onEdit={() => beginInline(line)} onAsk={() => setConfirmKey(line.key)} onConfirm={() => void removeLine(line)} /></div>
                </article>)}
              </div>
            </>
        </>
      )}
      {open && (
        <div className="sheet-back" onClick={() => setOpen(false)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label={editing ? 'Edit entry' : 'Add entry'} onClick={(event) => event.stopPropagation()}>
            <header className="entry-sheet-heading"><div><span className="settings-kicker">MONTHLY LEDGER</span><h2>{editing ? 'Edit entry' : 'Add entry'}</h2><p>{editing ? 'Update the linked record, amount, or dates.' : 'Choose a type to see the relevant fields.'}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={() => setOpen(false)}>×</button></header>
            <form className="entry-form" onSubmit={async (event) => {
              event.preventDefault()
              const errors = validateEntry(draft)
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
                await saveDraft(draft, categories, accounts, cards, loans, people, editing)
                setOpen(false)
                setEditing(null)
                setNotice('')
                load()
              } catch (err) {
                const message = err instanceof Error ? err.message : 'Could not save the entry.'
                setFormErrors([message])
              } finally {
                setBusy(false)
              }
            }}>
              {!editing && <Field label="Quick add">
                <input ref={quickRef} value={quick} placeholder="Electricity 1800 due 25 Dec" onChange={(event) => setQuick(event.target.value)} onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    review()
                  }
                }} />
              </Field>}
              {notice && <p className="hint">{notice}</p>}
              <FormError errors={formErrors} />
              <div className="entry-field entry-field-type"><KindField value={draft.type} onChange={(type) => syncDraft({ ...draft, type, status: canonicalType(type) === canonicalType(draft.type) ? draft.status : defaultStatus(type) })} /></div>
              <div className="entry-primary-grid">
                {primaryFields.map((field) => (
                  <div key={field} className={`entry-field entry-field-${field}`}>
                    <DraftField field={field} draft={draft} cards={cards} loans={loans} people={people} directoryPeople={directoryPeople} accounts={accounts} editing={editing} onChange={syncDraft} />
                  </div>
                ))}
              </div>
              {editing ? (
                <details className="entry-details">
                  <summary>Additional details</summary>
                  <div className="entry-secondary-grid">
                    {fields.filter((field) => field !== 'notes' && OPTIONAL.has(field)).map((field) => (
                      <DraftField key={field} field={field} draft={draft} cards={cards} loans={loans} people={people} directoryPeople={directoryPeople} accounts={accounts} editing={editing} onChange={syncDraft} />
                    ))}
                    <Field label="Notes"><input value={draft.notes} onChange={(event) => syncDraft({ ...draft, notes: event.target.value })} /></Field>
                  </div>
                </details>
              ) : <Field label="Notes (optional)"><input value={draft.notes} onChange={(event) => syncDraft({ ...draft, notes: event.target.value })} /></Field>}
              {draft.status === 'paid' && <p className="hint">Paid records a cash movement from the selected account.</p>}
              <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Add entry'}</Button></div>
            </form>
          </div>
        </div>
      )}
    </section>
  )
}

function KindField({ value, onChange }: { value: string; onChange: (type: string) => void }) {
  const [openList, setOpenList] = useState(false)
  const [filtering, setFiltering] = useState(false)
  const query = filtering ? value.trim().toLowerCase() : ''
  const shown = ENTRY_KINDS.filter((kind) => !query || kind.toLowerCase().includes(query))
  return (
    <>
      <Field label="Entry type">
        <input
          role="combobox"
          aria-expanded={openList}
          aria-autocomplete="list"
          placeholder="Rent, Electricity, Salary…"
          value={value}
          onFocus={() => { setFiltering(false); setOpenList(true) }}
          onChange={(event) => { setFiltering(true); setOpenList(true); onChange(event.target.value) }}
          onBlur={() => window.setTimeout(() => setOpenList(false), 150)}
        />
        {openList && (
          <ul className="kind-menu" role="listbox">
            {shown.map((kind) => (
              <li key={kind}>
                <button type="button" role="option" onMouseDown={(event) => event.preventDefault()} onClick={() => { onChange(kind); setFiltering(false); setOpenList(false) }}>{kind}</button>
              </li>
            ))}
            {shown.length === 0 && <li className="hint">Use “{value.trim()}” as its own kind.</li>}
          </ul>
        )}
      </Field>
      <p className="hint">Choose an expense type to select an account or card. You can also link an expense to a person.</p>
    </>
  )
}

function canDelete(line: Line): boolean {
  return line.key.startsWith('expense-') || line.key.startsWith('income-') || line.key.startsWith('receivable-') || line.key.startsWith('card-pay-')
}

function RowTools({ line, confirming, busy, onEdit, onAsk, onConfirm }: { line: Line; confirming: boolean; busy: boolean; onEdit: () => void; onAsk: () => void; onConfirm: () => void }) {
  return (
    <div className="row-actions">
      {line.edit && <EditButton onClick={onEdit} />}
      {canDelete(line) && (confirming
        ? <button type="button" className="edit-icon" aria-label="Confirm delete" disabled={busy} onClick={onConfirm}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button>
        : <button type="button" className="edit-icon" aria-label="Delete" onClick={onAsk}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6 4.5V3.2h4V4.5M4.5 4.5l.6 8.2h5.8l.6-8.2" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg></button>)}
    </div>
  )
}

function LineStatus({ line, busy, onChange }: { line: Line; busy: boolean; onChange: (line: Line, status: 'expected' | 'received' | 'delayed') => void }) {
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
  return <span className={`status status-${line.status}`} title="Status follows its linked payments or schedule.">{line.status}</span>
}

function ColumnGear({ open, columns, onToggle, onColumn }: { open: boolean; columns: ColumnId[]; onToggle: () => void; onColumn: (id: ColumnId) => void }) {
  return (
    <div className="column-menu">
      <button type="button" className="edit-icon" aria-label="Columns" onClick={onToggle}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2l1.1 1.6 1.8.3-1.3 1.3.3 1.8L8 6.4 6.1 7.2l.3-1.8L5.1 4.1l1.8-.3L8 2.2zM3 9.2h2.2V14H3V9.2zm3.9 1.4h2.2V14H6.9v-3.4zM10.8 8h2.2V14h-2.2V8z" fill="currentColor" /></svg>
      </button>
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

function EditButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="edit-icon" aria-label="Edit" onClick={onClick}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M11.2 1.8l3 3L5.2 13.8 1.8 14.2 2.2 10.8 11.2 1.8z" fill="none" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    </button>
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

function DraftField({ field, draft, cards, loans, people, directoryPeople, accounts, editing, onChange }: {
  field: FieldKey
  draft: EntryDraft
  cards: CardRow[]
  loans: LoanRow[]
  people: ReceivableRow[]
  directoryPeople: Person[]
  accounts: Account[]
  editing: EditTarget | null
  onChange: (next: EntryDraft) => void
}) {
  const set = (patch: Partial<EntryDraft>) => onChange({ ...draft, ...patch })
  if (field === 'description') return <Field label="Description"><input value={draft.description} onChange={(event) => set({ description: event.target.value })} /></Field>
  if (field === 'amount') return <Field label="Amount"><input inputMode="decimal" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /></Field>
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
        {['pending', 'paid', 'partial', 'expected', 'received', 'overdue', 'delayed'].map((status) => <option key={status} value={status}>{status}</option>)}
      </select>
    </Field>
  )
  if (field === 'card' && editing?.table === 'card-payment') return <Field label="Card"><input value={draft.card} readOnly /></Field>
  if (field === 'card') return <CardField draft={draft} cards={cards} onChange={onChange} />
  if (field === 'loan') return <Field label="Loan"><select value={draft.loan} onChange={(event) => set({ loan: event.target.value })}><option value="">{loans.length ? 'Choose a loan' : 'No loans yet'}</option>{loans.map((loan) => <option key={loan.id} value={loan.name}>{loan.name}</option>)}</select>{!loans.length && <p className="hint">Add a loan in Settings first.</p>}</Field>
  if (field === 'person') {
    const names = [...new Set([...directoryPeople.map((person) => person.name), ...people.map((person) => person.personName)])]
    const required = canonicalType(draft.type) === 'Receivable'
    return <Field label={required ? 'Person' : 'Person (optional)'}><input list="entry-people" value={draft.person} placeholder={names.length ? 'Choose or type a name' : 'Type a name'} onChange={(event) => set({ person: event.target.value })} /><datalist id="entry-people">{names.map((name) => <option key={name} value={name} />)}</datalist><p className="hint">Choose an existing person or type a new name; new names are saved when you add the entry.</p></Field>
  }
  if (field === 'receivable') return (
    <Field label="Receivable">
      <select value={draft.receivable} onChange={(event) => set({ receivable: event.target.value })}>
        <option value="">Choose</option>
        {people.map((person) => <option key={person.id} value={person.id}>{person.personName}</option>)}
      </select>
    </Field>
  )
  if (field === 'source') return <Field label="Source"><input value={draft.source} onChange={(event) => set({ source: event.target.value })} /></Field>
  if (field === 'actualDate') return <Field label="Received on"><input type="date" value={draft.actualDate} onChange={(event) => set({ actualDate: event.target.value })} /></Field>
  if (field === 'lender') return <Field label="Lender"><input value={draft.lender} onChange={(event) => set({ lender: event.target.value })} /></Field>
  if (field === 'loanType') return <Field label="Loan type"><input value={draft.loanType} onChange={(event) => set({ loanType: event.target.value })} /></Field>
  if (field === 'bank') return <Field label="Bank"><input value={draft.bank} onChange={(event) => set({ bank: event.target.value })} /></Field>
  if (field === 'notes') return <Field label="Notes"><input value={draft.notes} onChange={(event) => set({ notes: event.target.value })} /></Field>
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

function cardCycle(transactionDate: string, billingDay: number, dueDay: number): Pick<EntryDraft, 'billDate' | 'dueDate'> {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(transactionDate)
  if (!match) return { billDate: '', dueDate: '' }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const billOffset = day <= billingDay ? 0 : 1
  const dueOffset = billOffset + (dueDay <= billingDay ? 1 : 0)
  const dateAtDay = (offset: number, targetDay: number) => {
    const targetMonth = new Date(year, month - 1 + offset, 1)
    const lastDay = new Date(targetMonth.getFullYear(), targetMonth.getMonth() + 1, 0).getDate()
    const clampedDay = Math.min(Math.max(targetDay, 1), lastDay)
    return `${targetMonth.getFullYear()}-${String(targetMonth.getMonth() + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`
  }
  return { billDate: dateAtDay(billOffset, billingDay), dueDate: dateAtDay(dueOffset, dueDay) }
}

function pendingDues(lines: Line[]): number {
  const open = new Set(['pending', 'partial', 'overdue', 'upcoming'])
  return lines.reduce((sum, line) => {
    if (line.positive || line.type === 'Receivable' || !open.has(line.status)) return sum
    const paid = line.edit && 'amountPaid' in line.edit ? Number(line.edit.amountPaid) : 0
    return sum + Math.max(0, Number(line.amount) - paid)
  }, 0)
}

function buildLines(month: string, expenses: ExpenseRow[], income: IncomeRow[], emis: EmiTrackerRow[], receivables: ReceivableRow[], cards: CardRow[], loans: LoanRow[], statements: { id: string; cardId: string; statementDate: string; dueDate: string; totalDue: string }[], payments: { id: string; statementId: string; accountId: string; amount: string; paymentDate: string; updatedAt: string }[], accounts: Account[]): Line[] {
  const monthKey = month.slice(0, 7)
  const within = (date: string | null) => Boolean(date && date.startsWith(monthKey))
  const lines: Line[] = []
  for (const expense of expenses) {
    if (!within(expense.billingDate) && !within(expense.dueDate)) continue
    const card = expense.paymentMethod === 'credit_card'
    const cardName = cards.find((item) => item.id === expense.cardId)?.name ?? ''
    const accountName = accounts.find((account) => account.id === expense.accountId)?.name ?? ''
    const expenseDraft = emptyDraft(card ? 'Card expense' : expense.name, expense.billingDate)
    expenseDraft.amount = expense.amount
    expenseDraft.notes = distinctNote(expense.notes, expense.name)
    expenseDraft.dueDate = expense.dueDate ?? ''
    expenseDraft.status = expense.status
    expenseDraft.paymentMethod = expense.paymentMethod
    expenseDraft.account = expense.accountId ?? ''
    expenseDraft.card = cardName
    expenseDraft.person = expense.personName ?? ''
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
      status: expense.status,
      sortAt: expense.updatedAt,
      positive: false,
      edit: { table: 'expense', id: expense.id, amountPaid: expense.amountPaid },
      locked: null,
      draft: expenseDraft,
    })
  }
  for (const entry of income) {
    if (!within(entry.expectedDate) && !within(entry.actualDate)) continue
    const incomeDraft = emptyDraft(entry.source, entry.expectedDate)
    incomeDraft.amount = entry.actualAmount ?? entry.expectedAmount
    incomeDraft.source = ''
    incomeDraft.notes = distinctNote(entry.notes || entry.description, entry.source)
    incomeDraft.status = entry.status === 'received' ? 'paid' : entry.status
    incomeDraft.actualDate = entry.actualDate ?? ''
    incomeDraft.account = entry.accountId ?? ''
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

async function saveDraft(draft: EntryDraft, categories: Category[], accounts: Account[], cards: CardRow[], loans: LoanRow[], people: ReceivableRow[], editing: EditTarget | null) {
  const amount = Number(draft.amount).toFixed(2)
  const date = draft.date || draft.dueDate || todayIso()
  const kind = canonicalType(draft.type)
  const name = draft.type.trim()
  if (kind === 'Income' || kind === 'Investment Credit' || kind === 'Refund') {
    const category = await categoryId(draft.category || name, 'income', categories)
    const received = draft.status === 'received' || draft.status === 'paid'
    const accountId = received ? await ensureAccount(accounts, draft.account) : (draft.account || accounts.find((account) => account.enabled)?.id || null)
    await api.saveIncome({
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
    })
    return
  }
  if (kind === 'Receivable') {
    if (!draft.person.trim()) throw new Error('Enter a person for this receivable.')
    const accountId = await ensureAccount(accounts, draft.account)
    const receivableEdit = editing?.table === 'receivable' ? people.find((person) => person.id === editing.id) : undefined
    if (receivableEdit && Number(amount) < Number(receivableEdit.amountRepaid)) throw new Error('Amount lent cannot be less than repayments already received.')
    await api.saveReceivable({ id: editing?.table === 'receivable' ? editing.id : undefined, personName: draft.person, accountId, amount, dateLent: date, expectedDate: draft.dueDate, notes: draft.notes })
    return
  }
  if (kind === 'Repayment Received') {
    const receivable = people.find((person) => person.id === draft.receivable) ?? people.find((person) => person.personName.toLowerCase() === draft.person.toLowerCase())
    if (!receivable) throw new Error('Choose the receivable this repayment settles.')
    await api.repayReceivable(receivable.id, amount, date, receivable.accountId, draft.notes)
    return
  }
  if (kind === 'Loan EMI') {
    const existing = loans.find((loan) => (draft.loan && loan.name.toLowerCase() === draft.loan.toLowerCase()) || (draft.lender && loan.lender === draft.lender && loan.name.toLowerCase() === (draft.loan || draft.lender).toLowerCase()))
    if (!existing) throw new Error('Choose an existing loan. Add loans in Settings.')
    return
  }
  if (kind === 'Card Expense' || kind === 'Card Bill Payment') {
    if (kind === 'Card Bill Payment' && editing?.table === 'card-payment') {
      const accountId = await ensureAccount(accounts, draft.account)
      await api.updateCardPayment(editing.id, amount, date, accountId)
      return
    }
    const card = cards.find((item) => item.name.toLowerCase() === draft.card.toLowerCase())
    if (!card) throw new Error('Choose an existing card. Add cards in Settings.')
    if (kind === 'Card Bill Payment') {
      const statementId = await api.saveStatement({ cardId: card.id, statementDate: date, dueDate: draft.dueDate || date, totalDue: amount, minimumDue: '0', reference: draft.statementRef })
      const accountId = await ensureAccount(accounts, draft.account)
      await api.payStatement(statementId, amount, date, accountId)
      return
    }
    if (draft.status === 'paid') throw new Error('A card purchase is not marked paid on its own. Record a card bill payment. Until then a past due date stays overdue.')
    await api.saveExpense({
      id: editing?.table === 'expense' ? editing.id : undefined,
      name: name || card.name,
      categoryId: null,
      accountId: null,
      cardId: card.id,
      personName: draft.person || null,
      amount,
      paymentMethod: 'credit_card',
      billingDate: draft.billDate || date,
      dueDate: draft.dueDate,
      notes: draft.notes,
    })
    return
  }
  const category = await categoryId(draft.category || name, 'expense', categories)
  const alreadyPaid = Number(editing?.table === 'expense' ? editing.amountPaid : 0)
  const remaining = Number(amount) - alreadyPaid
  const expenseId = await api.saveExpense({
    id: editing?.table === 'expense' ? editing.id : undefined,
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
  })
  if (draft.status === 'paid' && remaining > 0) {
    const accountId = await ensureAccount(accounts, draft.account)
    await api.payExpense(expenseId, remaining.toFixed(2), todayIso(), accountId)
  }
}

async function ensureAccount(accounts: Account[], preferred: string): Promise<string> {
  if (preferred && accounts.some((account) => account.id === preferred)) return preferred
  if (accounts.find((account) => account.enabled)?.id) return accounts.find((account) => account.enabled)!.id
  throw new Error('Add an account in Settings before recording a payment.')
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

