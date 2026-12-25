/** Reads the figures the ledger needs out of a statement's text. A figure that is missing or unclear is left out, never guessed. */

export type Cell = { text: string; x: number; right: number }
export type TextLine = Cell[]
export type StatementKind = 'card' | 'account' | 'loan'

export type CardFigures = { amountDue: string; dueDate: string; statementDate: string; outstanding: string }
export type AccountFigures = { month: string; spent: string; received: string }
export type LoanFigures = { emi: string; dueDate: string; monthsLeft: string; outstanding: string; statementDate: string }

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DATE = String.raw`(?:\d{4}-\d{2}-\d{2}|\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{1,2}(?:st|nd|rd|th)?[\s\-\/,]*[a-z]{3,9}[\s\-\/,.']*\d{2,4}|[a-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})`

/** An ISO date, or an empty string. Numbers are read day first, as Indian banks print them. */
export function readDate(text: string): string {
  const value = text.trim().toLowerCase()
  let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match) return iso(match[1], match[2], match[3])
  match = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/.exec(value)
  if (match) return iso(match[3], match[2], match[1])
  match = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/,]*([a-z]{3,9})[\s\-/,.']*(\d{4}|\d{2})$/.exec(value)
  if (match) return iso(match[3], monthNumber(match[2]), match[1])
  match = /^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(value)
  return match ? iso(match[3], monthNumber(match[1]), match[2]) : ''
}

function monthNumber(name: string): string {
  const index = MONTHS.indexOf(name.slice(0, 3))
  const full = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'][index]
  return index >= 0 && (full.startsWith(name) || name === 'sept') ? String(index + 1) : '0'
}

function iso(year: string, month: string, day: string): string {
  const y = year.length === 2 ? 2000 + Number(year) : Number(year)
  const date = new Date(Date.UTC(y, Number(month) - 1, Number(day)))
  if (y < 2000 || y > 2099 || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) return ''
  return date.toISOString().slice(0, 10)
}

/** A plain amount such as 12345.60, or an empty string. Some PDFs print the rupee sign as another character, such as C or a backquote. */
export function readAmount(text: string): string {
  const match = /^(?:₹|rs\.?|inr|`|c(?=\s*\d))?\s*(\d{1,3}(?:,\d{2,3})*|\d+)(\.\d{1,2})?\s*(?:\/-)?\s*(?:dr\.?)?$/i.exec(text.trim())
  if (!match) return ''
  const whole = match[1].replaceAll(',', '').replace(/^0+(?=\d)/, '')
  return whole.length > 12 ? '' : `${whole}.${((match[2] ?? '').slice(1) + '00').slice(0, 2)}`
}

const readCount = (text: string) => /^\d{1,3}(?:\s*(?:months?|emis?|instal?lments?))?$/i.test(text.trim()) ? String(parseInt(text, 10)) : ''
const REFUND = /\d\s*\(?cr\.?\)?$/i

type Reader = (text: string) => string

/** The value that belongs to a label: after it, to its right, or below it in the same column. */
function valueFor(lines: TextLine[], label: RegExp, read: Reader): string[] {
  const found: string[] = []
  lines.forEach((line, row) => line.forEach((cell, column) => {
    const match = label.exec(cell.text)
    if (!match || match.index > 0) return
    const rest = cell.text.slice(match[0].length).replace(/^[\s:*#=\-–]+/, '').trim()
    // Anything else after the label means a sentence or a different label.
    if (rest && !/^\((?:in\s*)?(?:₹|rs\.?|inr|`)\)[\s:]*$/i.test(rest)) {
      const value = read(rest.replace(/^\((?:in\s*)?(?:₹|rs\.?|inr|`)\)[\s:]*/i, ''))
      if (value) found.push(value)
      else if (REFUND.test(rest)) found.push('')
      return
    }
    const right = line.slice(column + 1).find((next) => !/^[\s:₹`*\-–]*$|^(?:rs\.?|inr)$/i.test(next.text))
    if (right) {
      const text = right.text.replace(/^[\s:]+/, '')
      const value = read(text)
      if (value) { found.push(value); return }
      if (REFUND.test(text)) { found.push(''); return }
    }
    for (const below of lines.slice(row + 1, row + 4)) {
      const under = below.filter((next) => next.x < cell.right && next.right > cell.x)
      if (!under.length) continue
      const values = under.map((next) => read(next.text)).filter(Boolean)
      if (values.length === 1) { found.push(values[0]); return }
      if (under.some((next) => REFUND.test(next.text))) { found.push(''); return }
    }
  }))
  return found
}

/** Labels are tried in order. A label that leads to two different values is unclear, so the figure is left out. */
function pick(lines: TextLine[], labels: RegExp[], read: Reader): string {
  for (const label of labels) {
    const values = [...new Set(valueFor(lines, label, read))]
    if (values.length === 1) return values[0]
    if (values.length > 1) return ''
  }
  return ''
}

const STATEMENT_DATE = [/^(?:credit card )?statement (?:generation )?date\b/i, /^bill(?:ing)? date\b/i, /^statement as on\b/i, /^as on(?: date)?\b/i]

export function readCardStatement(lines: TextLine[]): CardFigures {
  return {
    amountDue: pick(lines, [/^(?:your )?total (?:amount|payment) due\b/i, /^total dues?\b/i, /^(?:total )?amount payable\b/i], readAmount),
    dueDate: pick(lines, [/^payment due date\b/i, /^due date(?: for payment)?\b/i, /^(?:pay by|payment due by|please pay by)\b/i], readDate),
    statementDate: pick(lines, STATEMENT_DATE, readDate),
    outstanding: pick(lines, [/^(?:total |current )outstanding(?: amount| balance| dues?)?\b/i, /^outstanding (?:amount|balance)\b/i], readAmount),
  }
}

export function readLoanStatement(lines: TextLine[]): LoanFigures {
  return {
    emi: pick(lines, [/^(?:current |monthly )?emi(?: amount)?\b(?! (?:due|date|start|paid|end))/i, /^(?:monthly )?instal?lment amount\b/i, /^equated monthly instal?lment\b/i], readAmount),
    dueDate: pick(lines, [/^next (?:emi|instal?lment|payment)?\s*(?:due )?date\b/i, /^emi due date\b/i, /^instal?lment due date\b/i, /^due date\b/i], readDate),
    monthsLeft: pick(lines, [
      /^(?:balance|remaining|residual) (?:tenure|tenor|term|emis?|instal?lments?)(?: \(?(?:in )?months\)?)?/i,
      /^(?:no\.?|number) of (?:balance|remaining|future|pending|outstanding) (?:emis?|instal?lments?)\b/i,
      /^(?:emis?|instal?lments?) (?:left|remaining|pending)\b/i,
    ], readCount),
    outstanding: pick(lines, [/^(?:principal|loan) outstanding(?: amount| balance)?\b/i, /^(?:total )?outstanding (?:principal|loan)(?: amount| balance)?\b/i, /^(?:balance principal|principal balance)\b/i, /^(?:total |current )?outstanding(?: amount| balance)\b/i], readAmount),
    statementDate: pick(lines, STATEMENT_DATE, readDate),
  }
}

/** The dates a statement covers, when it prints them as a range. */
export function readPeriod(lines: TextLine[]): { start: string; end: string } | null {
  const range = new RegExp(String.raw`(?:from|period|between|for)\b[\s:a-z]*?(${DATE})\s*(?:to|-|–|till|and)\s*[:]?\s*(${DATE})`, 'i')
  const periods = lines.flatMap((line) => {
    const match = range.exec(line.map((cell) => cell.text).join(' '))
    const start = match && readDate(match[1])
    const end = match && readDate(match[2])
    return start && end && start <= end ? [`${start} ${end}`] : []
  })
  const unique = [...new Set(periods)]
  if (unique.length !== 1) return null
  const [start, end] = unique[0].split(' ')
  return { start, end }
}

export function readAccountStatement(lines: TextLine[]): AccountFigures & { severalMonths: boolean } {
  const period = readPeriod(lines)
  const severalMonths = period !== null && period.start.slice(0, 7) !== period.end.slice(0, 7)
  const printed = {
    spent: pick(lines, [/^total (?:debits?|withdrawals?|dr)(?: amount)?\b/i], readAmount),
    received: pick(lines, [/^total (?:credits?|deposits?|cr)(?: amount)?\b/i], readAmount),
  }
  const added = printed.spent && printed.received ? null : readSummary(lines) ?? addTransactions(lines)
  return {
    month: period && !severalMonths ? period.start.slice(0, 7) : '',
    spent: printed.spent || (added?.spent ?? ''),
    received: printed.received || (added?.received ?? ''),
    severalMonths,
  }
}

const cents = (amount: string) => Math.round(Number(amount) * 100)

/**
 * A summary row headed Debits and Credits. The same words can head the transaction columns,
 * so the figures count only when they lead from the opening balance to the closing one.
 */
function readSummary(lines: TextLine[]): { spent: string; received: string } | null {
  const candidates = (label: RegExp) => valueFor(lines, label, readAmount).filter(Boolean)
  const opening = pick(lines, [/^opening bal(?:ance)?\b/i], readAmount)
  const closing = pick(lines, [/^closing bal(?:ance)?\b/i], readAmount)
  if (!opening || !closing) return null
  const matches = candidates(/^(?:debits|withdrawals)\b/i).flatMap((spent) => candidates(/^(?:credits|deposits)\b/i)
    .filter((received) => cents(opening) + cents(received) - cents(spent) === cents(closing))
    .map((received) => ({ spent, received })))
  return new Set(matches.map((item) => `${item.spent} ${item.received}`)).size === 1 ? matches[0] : null
}

/**
 * Adds up the transactions, only when the running balance proves every one of them.
 * Each row must move the balance by exactly an amount printed on it, starting from a printed opening balance.
 */
function addTransactions(lines: TextLine[]): { spent: string; received: string } | null {
  const opening = pick(lines, [/^opening balance\b/i, /^(?:balance )?(?:brought forward|b\/f)\b/i], readAmount)
  if (!opening) return null
  const startsWithDate = new RegExp(`^(?:\\d+\\s+)?(${DATE})(?:\\s|$)`, 'i')
  const rows = lines.flatMap((line) => {
    const amounts = line.map((cell) => /\.\d{2}\s*(?:cr|dr)?\.?$/i.test(cell.text) ? readAmount(cell.text.replace(/\s*(?:cr|dr)\.?$/i, '')) : '').filter(Boolean).map(cents)
    const text = line.map((cell) => cell.text).join(' ')
    if (!startsWithDate.test(text) || amounts.length < 1 || /opening balance|brought forward|\bb\/f\b/i.test(text)) return []
    return [amounts]
  })
  if (!rows.length) return null
  const total = (ordered: number[][]) => {
    let balance = cents(opening)
    const sum = { spent: 0, received: 0 }
    for (const amounts of ordered) {
      const next = amounts[amounts.length - 1]
      const change = next - balance
      if (amounts.length < 2 || !amounts.slice(0, -1).includes(Math.abs(change)) || change === 0) return null
      if (change < 0) sum.spent -= change
      else sum.received += change
      balance = next
    }
    return { spent: (sum.spent / 100).toFixed(2), received: (sum.received / 100).toFixed(2) }
  }
  return total(rows) ?? total([...rows].reverse())
}

export type TextItem = { text: string; x: number; y: number; width: number; size: number }

/** Joins the pieces of text on a page into lines, and splits a line into cells where the gap is wide. */
export function toLines(items: TextItem[]): TextLine[] {
  const rows: { y: number; items: TextItem[] }[] = []
  for (const item of [...items].filter((entry) => entry.text.trim()).sort((left, right) => right.y - left.y)) {
    const row = rows[rows.length - 1]
    if (row && Math.abs(row.y - item.y) <= Math.max(item.size, 6) * 0.35) row.items.push(item)
    else rows.push({ y: item.y, items: [item] })
  }
  return rows.map((row) => {
    const cells: Cell[] = []
    for (const item of row.items.sort((left, right) => left.x - right.x)) {
      const last = cells[cells.length - 1]
      const gap = last ? item.x - last.right : Infinity
      if (last && gap < item.size) {
        last.text += (gap > item.size * 0.12 && !last.text.endsWith(' ') && !item.text.startsWith(' ') ? ' ' : '') + item.text
        last.right = Math.max(last.right, item.x + item.width)
      } else cells.push({ text: item.text, x: item.x, right: item.x + item.width })
    }
    return cells.map((cell) => ({ ...cell, text: cell.text.replace(/\s+/g, ' ').trim() }))
  })
}
