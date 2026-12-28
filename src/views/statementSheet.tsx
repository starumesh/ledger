import { useEffect, useRef, useState, type ReactNode } from 'react'
import { plainError } from '../services/errors'
import { Button, Field, FormError } from '../components/ui'
import { Icon, type IconName } from '../components/icons'
import { leaveRef } from '../components/leaving'
import { cardPurchaseBalances, type CardPayment, type CardPurchase } from '../domain/cardPurchase'
import type { AccountMovement } from '../domain/monthCards'
import { monthEnd } from '../domain/monthCards'
import { formatPaise, parsePaise } from '../domain/money'
import { accountTotals, billDateFor, billedInMonth, type StatementUpload } from '../domain/statements'
import { readAccountStatement, readCardStatement, readLoanStatement, type StatementKind, type TextLine } from '../domain/statementText'
import { currentMonthStart, formatDate, monthLabel, parseNonNegativeAmount, parsePositiveAmount, shiftMonth, todayIso } from '../lib/format'
import { PdfPasswordError, readPdfLines } from '../services/pdfText'
import type { Account, CardRow, LoanRow } from '../services/repository'
import * as api from '../services/repository'

type FigureKey = 'amountDue' | 'dueDate' | 'statementDate' | 'outstanding' | 'month' | 'spent' | 'received' | 'emi' | 'monthsLeft'
type Figures = Record<FigureKey, string>

const EMPTY: Figures = { amountDue: '', dueDate: '', statementDate: '', outstanding: '', month: '', spent: '', received: '', emi: '', monthsLeft: '' }

const KINDS: { id: StatementKind; label: string; icon: IconName }[] = [
  { id: 'card', label: 'Card', icon: 'card' },
  { id: 'account', label: 'Account', icon: 'bank' },
  { id: 'loan', label: 'Loan', icon: 'receipt' },
]

const FIELDS: Record<StatementKind, { key: FigureKey; label: string; input: 'amount' | 'date' | 'month' | 'count'; optional?: boolean }[]> = {
  card: [
    { key: 'amountDue', label: 'Total due', input: 'amount' },
    { key: 'dueDate', label: 'Due date', input: 'date' },
    { key: 'outstanding', label: 'Outstanding (optional)', input: 'amount', optional: true },
  ],
  account: [
    { key: 'month', label: 'Month', input: 'month' },
    { key: 'spent', label: 'Spent', input: 'amount' },
    { key: 'received', label: 'Received', input: 'amount' },
  ],
  loan: [
    { key: 'emi', label: 'EMI amount', input: 'amount' },
    { key: 'dueDate', label: 'Next EMI due date', input: 'date' },
    { key: 'monthsLeft', label: 'EMIs left', input: 'count' },
    { key: 'outstanding', label: 'Outstanding (optional)', input: 'amount', optional: true },
  ],
}

function readFigures(kind: StatementKind, lines: TextLine[]): { figures: Figures; severalMonths: boolean } {
  if (kind === 'card') return { figures: { ...EMPTY, ...readCardStatement(lines) }, severalMonths: false }
  if (kind === 'loan') return { figures: { ...EMPTY, ...readLoanStatement(lines) }, severalMonths: false }
  const { severalMonths, month, ...totals } = readAccountStatement(lines)
  // Totals for several months would land in one, so they are left out.
  return severalMonths ? { figures: EMPTY, severalMonths } : { figures: { ...EMPTY, ...totals, month: month && `${month}-01` }, severalMonths }
}

const amountOf = (text: string, zero = false) => {
  const plain = text.replace(/[,\s₹]/g, '')
  return plain ? (zero ? parseNonNegativeAmount(plain) : parsePositiveAmount(plain)) : null
}

export type SavedStatement = { text: string; month: string; undo?: () => Promise<void> }

export function StatementSheet({ cards, loans, accounts, uploads, entered, currency, money, onClose, onSaved }: {
  cards: CardRow[]
  loans: LoanRow[]
  accounts: Account[]
  /** Null while statements cannot be stored yet. */
  uploads: StatementUpload[] | null
  entered: { purchases: CardPurchase[]; movements: AccountMovement[]; cardPayments: CardPayment[] }
  currency: string
  money: (value: string) => string
  onClose: () => void
  onSaved: (saved: SavedStatement) => void
}) {
  const choices = {
    card: cards.filter((card) => card.enabled),
    account: accounts.filter((account) => account.enabled),
    loan: loans.filter((loan) => loan.status === 'active'),
  }
  const only = (kind: StatementKind) => choices[kind].length === 1 ? choices[kind][0].id : ''
  const [kind, setKind] = useState<StatementKind>('card')
  const [entityId, setEntityId] = useState(() => only('card'))
  const [file, setFile] = useState<File | null>(null)
  const [lines, setLines] = useState<TextLine[] | null>(null)
  const [figures, setFigures] = useState<Figures>(EMPTY)
  const [found, setFound] = useState<Set<FigureKey>>(new Set())
  const [severalMonths, setSeveralMonths] = useState(false)
  const [showFields, setShowFields] = useState(false)
  const [reading, setReading] = useState(false)
  const [locked, setLocked] = useState(false)
  const [password, setPassword] = useState('')
  const [over, setOver] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const latestRead = useRef(0)
  useEffect(() => () => { latestRead.current = -1 }, [])

  const fill = (nextKind: StatementKind, nextLines: TextLine[]) => {
    const result = readFigures(nextKind, nextLines)
    setFigures(result.figures)
    setFound(new Set((Object.keys(result.figures) as FigureKey[]).filter((key) => result.figures[key])))
    setSeveralMonths(result.severalMonths)
  }

  const read = async (next: File, secret: string) => {
    const turn = latestRead.current + 1
    latestRead.current = turn
    setFile(next)
    setLines(null)
    setErrors([])
    setReading(true)
    try {
      const nextLines = await readPdfLines(next, secret)
      if (latestRead.current !== turn) return
      setLocked(false)
      setPassword('')
      setLines(nextLines)
      setShowFields(true)
      fill(kind, nextLines)
      if (!nextLines.length) setErrors(['This PDF holds pictures instead of text, so it cannot be read here. Enter the figures yourself.'])
    } catch (err) {
      if (latestRead.current !== turn) return
      setLocked(err instanceof PdfPasswordError)
      if (err instanceof PdfPasswordError && !err.wrong) return
      setErrors([plainError(err, 'This file could not be read.')])
    } finally {
      if (latestRead.current === turn) setReading(false)
    }
  }

  const choose = (next: File | undefined) => {
    if (!next) return
    setPassword('')
    setLocked(false)
    setFigures(EMPTY)
    setFound(new Set())
    setSeveralMonths(false)
    void read(next, '')
  }

  const changeKind = (next: StatementKind) => {
    setKind(next)
    setEntityId(only(next))
    setErrors([])
    if (lines) fill(next, lines)
    else setFigures(EMPTY)
  }

  const missing = FIELDS[kind].filter((field) => !field.optional && !figures[field.key].trim())
  const entityName = choices[kind].find((item) => item.id === entityId)?.name ?? ''
  const noun = { card: 'card', account: 'account', loan: 'loan' }[kind]
  const target = { card: figures.dueDate && `${figures.dueDate.slice(0, 7)}-01`, account: figures.month, loan: figures.dueDate && `${figures.dueDate.slice(0, 7)}-01` }[kind]
  const previous = uploads?.find((upload) => upload.month === target && (upload.kind === 'card' ? upload.cardId : upload.accountId) === entityId)

  const effect = (): string[] => {
    if (!entityId || !target) return []
    const paise = (value: bigint) => money(formatPaise(value))
    const month = monthLabel(target)
    const notes: string[] = []
    if (kind === 'card') {
      const due = amountOf(figures.amountDue)
      if (!due) return []
      const already = billedInMonth(entered.purchases, entityId, target.slice(0, 7))
      if (already > parsePaise(due)) notes.push(`Purchases already entered for this bill add up to ${paise(already)}, which is more than the statement. The higher figure stays as the Card bill due.`)
      else notes.push(`Card bill due for ${month} becomes ${money(due)}.${already > 0n ? ` ${paise(already)} of it is already entered as purchases, so it is not counted again.` : ''}`)
      const balances = cardPurchaseBalances(entered.purchases, entered.cardPayments)
      const earlier = entered.purchases.reduce((sum, expense) => expense.cardId === entityId && (expense.dueDate ?? expense.billingDate) < target ? sum + (balances.get(expense.id) ?? 0n) : sum, 0n)
      if (earlier > 0n) notes.push(`${paise(earlier)} from earlier bills on this card is still unpaid here. If you have paid it, add the Card bill payment. If this statement includes it, it is counted in both months until then.`)
    } else if (kind === 'account') {
      const account = accounts.find((item) => item.id === entityId)
      const spent = amountOf(figures.spent, true)
      const received = amountOf(figures.received, true)
      if (!account || !spent || !received) return []
      const already = accountTotals(entered.movements, account, target.slice(0, 7))
      const extra = { spent: parsePaise(spent) - already.spent, received: parsePaise(received) - already.received }
      const positive = (value: bigint) => value > 0n ? value : 0n
      notes.push(`Your entries for ${month} already show ${paise(already.spent)} spent and ${paise(already.received)} received. This adds the missing ${paise(positive(extra.spent))} spent and ${paise(positive(extra.received))} received. In Projected closing, entries still pending that month count as part of these amounts first.`)
      if (extra.spent < 0n || extra.received < 0n) notes.push('Your entries show more than the statement does. They stay as they are.')
    } else {
      const emi = amountOf(figures.emi)
      if (!emi || !/^\d+$/.test(figures.monthsLeft.trim())) return []
      notes.push(`${entityName} will have ${Number(figures.monthsLeft)} EMIs of ${money(emi)}, starting ${formatDate(figures.dueDate)}. They replace its unpaid EMIs from ${month} on, so the month keeps one EMI entry.`)
    }
    if (previous) notes.push(`This replaces the statement already saved for ${month}.`)
    return notes
  }

  const validate = (): string[] => {
    const problems: string[] = []
    if (!entityId) problems.push(`Choose the ${noun}.`)
    for (const field of FIELDS[kind]) {
      const value = figures[field.key].trim()
      if (!value) { if (!field.optional) problems.push(`Enter ${field.label.toLowerCase().replace('emi', 'EMI')}.`); continue }
      if (field.input === 'amount' && !amountOf(value, field.key === 'outstanding' || kind === 'account')) problems.push(`Check the amount in ${field.label.replace(' (optional)', '')}.`)
      if (field.input === 'count' && !(/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 600)) problems.push('EMIs left must be between 1 and 600.')
    }
    const account = kind === 'account' ? accounts.find((item) => item.id === entityId) : undefined
    if (account && figures.month && monthEnd(figures.month.slice(0, 7)) < account.openingOn) problems.push(`${account.name} opens on ${formatDate(account.openingOn)}, so an earlier month cannot be added.`)
    return problems
  }

  const save = async (): Promise<SavedStatement> => {
    const restore = previous
    const undo = async () => {
      if (restore) return api.saveStatementUpload(restore)
      const added = (await api.listStatementUploads())?.find((upload) => upload.month === target && (upload.kind === 'card' ? upload.cardId : upload.accountId) === entityId)
      if (added) await api.deleteStatementUpload(added.id)
    }
    const outstanding = amountOf(figures.outstanding, true)
    if (kind === 'card') {
      const card = cards.find((item) => item.id === entityId)!
      const statementDate = figures.statementDate && figures.statementDate <= figures.dueDate ? figures.statementDate : billDateFor(figures.dueDate, card)
      await api.saveStatementUpload({ kind, cardId: entityId, statementDate, dueDate: figures.dueDate, amountDue: amountOf(figures.amountDue)!, outstanding })
      return { text: `Card bill due added for ${entityName}.`, month: target, undo }
    }
    if (kind === 'account') {
      await api.saveStatementUpload({ kind, accountId: entityId, month: figures.month, spent: amountOf(figures.spent, true)!, received: amountOf(figures.received, true)! })
      return { text: `Statement added for ${entityName}.`, month: target, undo }
    }
    const today = todayIso()
    const statementDate = figures.statementDate && figures.statementDate <= today ? figures.statementDate : today
    await api.applyLoanStatement({ loanId: entityId, emi: amountOf(figures.emi)!, dueDate: figures.dueDate, monthsLeft: Number(figures.monthsLeft), outstanding, statementDate })
    return { text: `${entityName} updated from its statement.`, month: target }
  }

  const input = (field: (typeof FIELDS)[StatementKind][number]): ReactNode => {
    const value = figures[field.key]
    const change = (next: string) => {
      setFigures((current) => ({ ...current, [field.key]: next }))
      setFound((current) => { const rest = new Set(current); rest.delete(field.key); return rest })
    }
    if (field.input === 'date') return <input type="date" value={value} onChange={(event) => change(event.target.value)} />
    if (field.input === 'count') return <input inputMode="numeric" value={value} onChange={(event) => change(event.target.value)} />
    if (field.input === 'month') {
      const months = Array.from({ length: 24 }, (_, index) => shiftMonth(currentMonthStart(), -index))
      return <select value={value} onChange={(event) => change(event.target.value)}><option value="">Choose a month</option>{(value && !months.includes(value) ? [value, ...months] : months).map((month) => <option key={month} value={month}>{monthLabel(month)}</option>)}</select>
    }
    return <input inputMode="decimal" placeholder={currency === 'INR' ? '₹ 0.00' : `${currency} 0.00`} value={value} onChange={(event) => change(event.target.value)} />
  }

  const notes = showFields ? effect() : []
  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Upload statement" onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>Upload statement</h2><p>One statement adds one entry. You check the figures before saving.</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form className="entry-form" onSubmit={async (event) => {
          event.preventDefault()
          if (busy || reading || !showFields || uploads === null) return
          const problems = validate()
          setErrors(problems)
          if (problems.length) return
          setBusy(true)
          try {
            onSaved(await save())
          } catch (err) {
            setErrors([plainError(err, 'Could not save the statement.')])
            setBusy(false)
          }
        }}>
          <FormError errors={uploads === null ? ['Statements cannot be saved right now, so nothing here will be added. Please try again later.'] : errors} />
          <fieldset className="statement-kinds" aria-label="Statement for">
            {KINDS.map((item) => (
              <label key={item.id}><input type="radio" name="statement-kind" checked={kind === item.id} onChange={() => changeKind(item.id)} /><Icon name={item.icon} size={18} />{item.label}</label>
            ))}
          </fieldset>
          <Field label={`Which ${noun}?`}>
            <select value={entityId} onChange={(event) => setEntityId(event.target.value)}>
              <option value="">{choices[kind].length ? `Choose a${kind === 'account' ? 'n' : ''} ${noun}` : `No ${noun}s yet. Add one in Settings.`}</option>
              {choices[kind].map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
          <label
            className={`statement-drop${over ? ' is-over' : ''}${lines ? ' is-read' : ''}`}
            onDragOver={(event) => { event.preventDefault(); setOver(true) }}
            onDragLeave={() => setOver(false)}
            onDrop={(event) => { event.preventDefault(); setOver(false); choose(event.dataTransfer.files[0]) }}
          >
            <span className="kind-icon"><Icon name={lines ? 'check' : 'statement'} size={18} /></span>
            <span role="status"><strong>{file?.name ?? 'Choose the statement PDF'}</strong><small>{reading ? 'Reading…' : lines ? 'Read on this device. Tap to choose another file.' : 'It is read on this device and is not uploaded or stored.'}</small></span>
            <input type="file" accept="application/pdf,.pdf" aria-label="Statement PDF" onChange={(event) => { choose(event.target.files?.[0]); event.target.value = '' }} />
          </label>
          {locked && file && (
            <div className="statement-password">
              <Field label="PDF password"><input type="password" autoComplete="off" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (password) void read(file, password) } }} /></Field>
              <Button disabled={!password || reading} onClick={() => void read(file, password)}>Open</Button>
              <p className="hint">Your bank’s email usually explains the password. It is used once here and is not saved.</p>
            </div>
          )}
          {!showFields && !reading && <button type="button" className="text-btn" onClick={() => setShowFields(true)}>Enter the figures without a file</button>}
          {showFields && (
            <>
              {severalMonths && <p className="hint statement-missing">This statement covers more than one month. Use a one-month statement, or enter one month’s totals.</p>}
              {lines && lines.length > 0 && !severalMonths && missing.length > 0 && <p className="hint">Some figures were not clear in this statement, so they are blank.</p>}
              <div className="entry-primary-grid">
                {FIELDS[kind].map((field) => (
                  <div key={field.key} className="entry-field">
                    <Field label={field.label}>{input(field)}</Field>
                    {lines && lines.length > 0 && (found.has(field.key)
                      ? <p className="hint statement-found">Found in the statement</p>
                      : !figures[field.key] && <p className={`hint${field.optional ? '' : ' statement-missing'}`}>{field.optional ? 'Not found' : 'Not found. Please enter it.'}</p>)}
                  </div>
                ))}
              </div>
              {notes.length > 0 && <div className="statement-effect" role="status">{notes.map((note) => <p key={note}>{note}</p>)}</div>}
            </>
          )}
          <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || reading || !showFields || uploads === null}>{busy ? 'Saving…' : kind === 'loan' ? 'Update loan' : 'Add entry'}</Button></div>
        </form>
      </div>
    </div>
  )
}
