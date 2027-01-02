import { useEffect, useState, type ReactNode } from 'react'
import { KindIcon } from '../../components/ui'
import { Icon } from '../../components/icons'
import { dueHint, formatDate, monthLabel, todayIso } from '../../lib/format'
import { PrivateButton, privateKey, type Privacy } from './privacy'
import { canPayPart, leftAfterPart, lineDate, deleteNote, stillToPay, type Line } from './lines'

const TABLE_COLUMNS = [
  { id: 'type', label: 'Type' },
  { id: 'description', label: 'Description' },
  { id: 'person', label: 'Person / Vendor' },
  { id: 'party', label: 'Account / card / loan' },
  { id: 'amount', label: 'Amount' },
  { id: 'bill', label: 'Bill date' },
  { id: 'due', label: 'Due / expected / paid date' },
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

/** Who entered a line, in their color. Only lines in Family have one. */
export function EnteredBy({ line }: { line: Line }) {
  return line.by ? <span className="entered-by">{line.by}</span> : null
}

export type Filter = 'all' | 'out' | 'in' | 'unpaid'

const FILTERS: { id: Filter; label: string; test: (line: Line) => boolean }[] = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'out', label: 'Money out', test: (line) => !line.positive && !line.moved },
  { id: 'in', label: 'Money in', test: (line) => line.positive },
  { id: 'unpaid', label: 'Still to pay', test: (line) => stillToPay(line) > 0 },
]

function canDelete(line: Line): boolean {
  if (line.family && !line.edit) return line.family.changeable || line.family.helped === true || !line.key.startsWith('family-')
  return line.upload !== undefined || line.key.startsWith('expense-') || line.key.startsWith('income-') || line.key.startsWith('receivable-') || line.key.startsWith('card-pay-') || line.key.startsWith('transfer-') || line.key.startsWith('extra-')
}

function RowTools({ line, privacy, note, confirming, busy, onHealth, onTakeBack, onEdit, onAsk, onCancel, onConfirm }: { line: Line; privacy?: Privacy; note?: string; confirming: boolean; busy: boolean; onHealth?: () => void; onTakeBack?: () => void; onEdit: () => void; onAsk: () => void; onCancel: () => void; onConfirm: () => void }) {
  if (confirming) {
    return (
      <div className="row-actions">
        {note && <span className="delete-note" role="status">{note}</span>}
        <button type="button" className="delete-confirm" aria-label="Confirm delete" disabled={busy} onClick={onConfirm}>Delete</button>
        <button type="button" className="edit-icon" aria-label="Keep entry" onClick={onCancel}><Icon name="close" size={18} /></button>
      </div>
    )
  }
  return (
    <div className="row-actions">
      {onHealth && <button type="button" className="edit-icon" aria-label={`Card health for ${line.who}`} title="Card health" onClick={onHealth}><Icon name="info" size={18} /></button>}
      {line.family?.taken && onTakeBack && <button type="button" className="edit-icon" aria-label={`Take back ${line.description || line.type}`} title="Not paid by them? Take it back into your ledger" disabled={busy} onClick={onTakeBack}><Icon name="undo" size={18} /></button>}
      <PrivateButton privacy={privacy} id={privateKey(line)} name={line.description || line.type} busy={busy} />
      {line.edit && <button type="button" className="edit-icon" aria-label="Edit" title="Edit" onClick={onEdit}><Icon name="edit" size={18} /></button>}
      {canDelete(line) && <button type="button" className="edit-icon" aria-label="Delete" title="Delete" onClick={onAsk}><Icon name="trash" size={18} /></button>}
    </div>
  )
}

type StatusStep = { kind: 'expense' | 'income' | 'receivable'; forward: boolean; label: string }

/** The status an entry can move to from the list. Card and loan entries follow their own payments, so they have none. */
export function statusStep(line: Line): StatusStep | null {
  if (line.incomeRecord) return line.status === 'received' ? null : { kind: 'income', forward: true, label: 'Mark as received' }
  if (line.edit?.table === 'expense' && line.draft.paymentMethod !== 'credit_card') {
    // What the other person in Family paid is not taken back from here.
    if (line.status === 'paid' && line.settled !== undefined && Number(line.settled) > Number(line.edit.amountPaid)) return null
    return line.status === 'paid' ? { kind: 'expense', forward: false, label: 'Mark as not paid' } : { kind: 'expense', forward: true, label: 'Mark as paid' }
  }
  if (line.edit?.table === 'receivable') {
    return line.status === 'repaid' ? { kind: 'receivable', forward: false, label: 'Mark as not repaid' } : { kind: 'receivable', forward: true, label: 'Mark as repaid' }
  }
  return null
}

function LineStatus({ line, busy, onChange, onStep, onPart }: { line: Line; busy: boolean; onPart: (line: Line) => void; onChange: (line: Line, status: 'expected' | 'received' | 'delayed') => void; onStep: (line: Line) => void }) {
  const step = statusStep(line)
  return (
    <span className="status-cell">
      <StatusValue line={line} busy={busy} onChange={onChange} />
      {step && <button type="button" className={`edit-icon status-step${step.forward ? '' : ' is-back'}`} aria-label={`${step.label}: ${line.description || line.type}`} title={step.label} disabled={busy} onClick={() => onStep(line)}><Icon name={step.forward ? 'arrow' : 'undo'} size={17} /></button>}
      {canPayPart(line) && <button type="button" className="edit-icon status-step" aria-label={`Pay part: ${line.description || line.type}`} title="Pay part" disabled={busy} onClick={() => onPart(line)}><Icon name="part" size={17} /></button>}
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

/** The month's entries, with their filter, search and columns. */
export function Activity({ privacy, lines, month, filter, search, deleting, statusBusy, money, onFilter, onSearch, onIncomeStatus, onStep, onPart, onEdit, onDelete, onHealth, onTakeBack }: {
  lines: Line[]
  month: string
  filter: Filter
  search: string
  /** True while an entry is being deleted. */
  deleting: boolean
  privacy?: Privacy
  statusBusy: boolean
  money: (value: string) => string
  onFilter: (filter: Filter) => void
  onSearch: (search: string) => void
  onIncomeStatus: (line: Line, status: 'expected' | 'received' | 'delayed') => void
  onStep: (line: Line) => void
  /** Asks how much of a bill was paid. */
  onPart: (line: Line) => void
  onEdit: (line: Line) => void
  onDelete: (line: Line) => Promise<void>
  /** Only in Family. */
  onTakeBack?: (line: Line) => void
  onHealth: (cardId: string) => void
}) {
  const [columns, setColumns] = useState<ColumnId[]>(readColumns)
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  useEffect(() => {
    localStorage.setItem('ledger-columns-v2', JSON.stringify(columns))
  }, [columns])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setConfirmKey(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const shared = lines.some((line) => line.by)
  const hasLinkedPeople = lines.some((line) => line.person)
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
  const shown = lines.filter((line) => activeFilter.test(line) && (!query || [line.type, line.by ?? '', line.description, line.person, line.who, line.amount, ...(line.figures ?? []).map((figure) => figure.amount)].some((text) => text.toLowerCase().includes(query))))
  const left = (line: Line) => leftAfterPart(line) && `${money(leftAfterPart(line))} left to pay`
  const described = (line: Line) => [line.description, left(line), ...(line.figures ?? []).map((figure) => `${figure.label} ${money(figure.amount)}`)].filter(Boolean).join(' · ')
  const signed = (line: Line) => `${line.positive ? '+' : ''}${money(line.amount)}`
  const tools = (line: Line) => {
    const card = line.billCard
    return <RowTools line={line} privacy={privacy} note={deleteNote(line, money)} confirming={confirmKey === line.key} busy={deleting} onHealth={card ? () => onHealth(card) : undefined} onTakeBack={onTakeBack && (() => onTakeBack(line))} onEdit={() => onEdit(line)} onAsk={() => setConfirmKey(line.key)} onCancel={() => setConfirmKey(null)} onConfirm={() => void onDelete(line)} />
  }

  return (
    <section className="activity" id="activity" aria-label="Activity">
      <header className="activity-head">
        <h2>Activity</h2>
        <div className="chips" role="group" aria-label="Filter entries">
          {FILTERS.map((item) => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => onFilter(item.id)}>{item.label} <span>{lines.filter(item.test).length}</span></button>)}
        </div>
        <label className="search-box"><Icon name="search" size={18} /><input type="search" placeholder="Search entries" aria-label="Search entries" value={search} onChange={(event) => onSearch(event.target.value)} /></label>
        <ColumnGear open={columnsOpen} columns={columns} onToggle={() => setColumnsOpen((open) => !open)} onColumn={toggleColumn} />
      </header>
      {shown.length === 0 ? (
        <div className="empty">
          <span className="kind-icon"><Icon name={lines.length === 0 ? 'receipt' : 'search'} /></span>
          {lines.length === 0
            ? <><h3>No entries for {monthLabel(month)}</h3><p>Add your first one with the + button, or press N.</p></>
            : <><h3>No matching entries</h3><p>Try another filter or search.</p><button type="button" className="text-btn" onClick={() => { onFilter('all'); onSearch('') }}>Show all entries</button></>}
        </div>
      ) : (
        <>
          <div className="ledger-table">
            <table>
              <thead>
                <tr>{shared && <th className="col-by">Entered by</th>}{visible.map((column) => <th key={column.id} className={`col-${column.id}${column.id === 'amount' ? ' num' : ''}`}>{column.label}</th>)}<th className="actions-head"><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {shown.map((line) => {
                  const late = stillToPay(line) > 0 && line.due !== '' && line.due < todayIso()
                  const date = lineDate(line)
                  const values: Record<ColumnId, ReactNode> = {
                    type: <span className="type-cell"><KindIcon type={line.type} />{line.type}</span>,
                    description: described(line) || '—',
                    person: line.person || '—',
                    party: line.who || '—',
                    amount: signed(line),
                    bill: line.bill ? formatDate(line.bill) : '—',
                    due: date ? <span className={late ? 'is-late' : ''} title={late ? dueHint(line.due) : date.means}>{formatDate(date.on)}</span> : '—',
                    status: <LineStatus line={line} busy={statusBusy} onChange={onIncomeStatus} onStep={onStep} onPart={onPart} />,
                  }
                  return <tr key={line.key} className={line.tone && `tone-${line.tone}`}>
                    {shared && <td className="col-by"><EnteredBy line={line} /></td>}
                    {visible.map((column) => <td key={column.id} className={`col-${column.id}${column.id === 'amount' ? ` num${line.positive ? ' amount-pos' : ''}` : ''}`}>{values[column.id]}</td>)}
                    <td>{tools(line)}</td>
                  </tr>
                })}
              </tbody>
            </table>
          </div>
          <ul className="mobile-list">
            {shown.map((line) => <li key={line.key} className={line.tone && `tone-${line.tone}`}>
              <KindIcon type={line.type} />
              <div className="mobile-main">
                <strong>{line.figures ? line.type : line.description || line.type} <EnteredBy line={line} /></strong>
                <span>{[line.figures ? '' : line.description ? line.type : '', line.who, line.person, line.figures ? described(line) : left(line)].filter(Boolean).join(' · ')}</span>
              </div>
              <b className={line.positive ? 'amount-pos' : ''}>{signed(line)}</b>
              <div className="mobile-foot"><LineStatus line={line} busy={statusBusy} onChange={onIncomeStatus} onStep={onStep} onPart={onPart} />{lineDate(line) && <span>{lineDate(line)!.means} {formatDate(lineDate(line)!.on)}</span>}{tools(line)}</div>
            </li>)}
          </ul>
        </>
      )}
    </section>
  )
}
