import { emptyDraft, type EntryDraft } from './ledger'

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
}

const MONTH_WORD = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?'

export type QuickContext = {
  ledgerMonth: string
  today: string
  cards: { name: string }[]
  loans: { name: string; lender?: string }[]
  people: string[]
}

type FoundDate = {
  role: 'bill' | 'due' | 'received' | 'on' | 'plain'
  day: number
  month: number | null
  year: number | null
  yearExplicit: boolean
}

export function parseQuickAdd(line: string, context: QuickContext): EntryDraft {
  const dates: FoundDate[] = []
  let rest = line
  const take = (pattern: RegExp, roleFrom: (match: RegExpExecArray) => FoundDate | null) => {
    rest = rest.replace(pattern, (full, ...args) => {
      const match = [full, ...args] as unknown as RegExpExecArray
      const found = roleFrom(match)
      if (!found) return full
      dates.push(found)
      return ' '
    })
  }

  take(new RegExp(`\\b(due|on|bill|received)\\s+(\\d{1,2})[\\/.](\\d{1,2})(?:[\\/.](\\d{2,4}))?\\b`, 'gi'), (match) => ({
    role: role(match[1]),
    day: Number(match[2]),
    month: Number(match[3]),
    year: match[4] ? expandYear(match[4]) : null,
    yearExplicit: Boolean(match[4]),
  }))
  take(new RegExp(`\\b(due|on|bill|received)\\s+(\\d{1,2})\\s+(${MONTH_WORD})(?:\\s+(\\d{4}))?\\b`, 'gi'), (match) => ({
    role: role(match[1]),
    day: Number(match[2]),
    month: monthNumber(match[3]),
    year: match[4] ? Number(match[4]) : null,
    yearExplicit: Boolean(match[4]),
  }))
  take(new RegExp(`\\b(due|on|bill|received)\\s+(\\d{1,2})\\b`, 'gi'), (match) => ({
    role: role(match[1]),
    day: Number(match[2]),
    month: null,
    year: null,
    yearExplicit: false,
  }))
  take(new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_WORD})(?:\\s+(\\d{4}))?\\b`, 'gi'), (match) => ({
    role: 'plain',
    day: Number(match[1]),
    month: monthNumber(match[2]),
    year: match[3] ? Number(match[3]) : null,
    yearExplicit: Boolean(match[3]),
  }))
  take(/\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b/g, (match) => ({
    role: 'plain',
    day: Number(match[1]),
    month: Number(match[2]),
    year: match[3] ? expandYear(match[3]) : null,
    yearExplicit: Boolean(match[3]),
  }))

  const amount = takeAmount(rest)
  rest = amount.rest
  const lower = line.toLowerCase()
  const kind = /\brepaid\b|\brepayment\b/.test(lower)
    ? 'Repayment Received'
    : /\bemi\b/.test(lower)
      ? 'Loan EMI'
      : /\bcard\b/.test(lower)
        ? 'Card Expense'
        : /\breceived\b/.test(lower)
          ? 'Income'
          : 'Expense'

  const description = cleanupDescription(rest, kind) || cleanupDescription(line.replace(amount.raw, ' '), kind)
  const draft = emptyDraft(kind, '')
  draft.amount = amount.value
  draft.description = description
  const resolved = dates.map((item) => ({ ...item, iso: resolveDate(item, context) }))
  const due = resolved.find((item) => item.role === 'due' || item.role === 'plain' || item.role === 'on')
  const bill = resolved.find((item) => item.role === 'bill')
  const received = resolved.find((item) => item.role === 'received')
  if (kind === 'Income') {
    draft.source = description
    draft.status = 'received'
    draft.date = received?.iso || due?.iso || ''
    draft.actualDate = draft.date
  } else if (kind === 'Loan EMI') {
    draft.dueDate = due?.iso || ''
    draft.date = draft.dueDate
    const loan = bestName(line, context.loans.map((item) => item.name).concat(context.loans.map((item) => item.lender || '')))
    draft.loan = loan
    if (!draft.description) draft.description = loan
  } else if (kind === 'Card Expense') {
    draft.billDate = bill?.iso || ''
    draft.dueDate = due?.iso || ''
    draft.date = draft.billDate || draft.dueDate || ''
    draft.card = bestName(line, context.cards.map((item) => item.name))
  } else if (kind === 'Repayment Received') {
    draft.status = 'received'
    const named = line.match(/^\s*([A-Za-z][\w'.-]*)\s+repaid\b/i)?.[1] ?? description
    const person = context.people.find((item) => item.toLowerCase() === named.toLowerCase()) ?? ''
    draft.person = person
    draft.description = named
    draft.date = due?.iso || ''
  } else {
    draft.date = due?.iso || ''
    draft.dueDate = due?.iso || ''
  }
  return draft
}

function role(value: string): FoundDate['role'] {
  const word = value.toLowerCase()
  if (word === 'bill' || word === 'due' || word === 'received' || word === 'on') return word
  return 'plain'
}

function monthNumber(word: string): number | null {
  return MONTHS[word.toLowerCase()] ?? null
}

function expandYear(value: string): number {
  const year = Number(value)
  return year < 100 ? 2000 + year : year
}

function clampIso(year: number, month: number, day: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const clamped = Math.min(Math.max(day, 1), last)
  return `${year}-${String(month).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`
}

function resolveDate(found: FoundDate, context: QuickContext): string {
  const [ledgerYear, ledgerMonth] = context.ledgerMonth.split('-').map(Number)
  const year = found.year ?? ledgerYear
  const month = found.month ?? ledgerMonth
  let iso = clampIso(year, month, found.day)
  if (found.role === 'bill' || found.role === 'received' || found.yearExplicit || iso >= context.today) return iso
  if (found.month) return clampIso(year + 1, month, found.day)
  const [todayYear, todayMonth] = context.today.split('-').map(Number)
  let cursorYear = ledgerYear
  let cursorMonth = ledgerMonth
  for (let i = 0; i < 18; i += 1) {
    iso = clampIso(cursorYear, cursorMonth, found.day)
    if (iso >= context.today) return iso
    cursorMonth += 1
    if (cursorMonth > 12) {
      cursorMonth = 1
      cursorYear += 1
    }
    if (cursorYear < todayYear || (cursorYear === todayYear && cursorMonth < todayMonth)) continue
  }
  return iso
}

function takeAmount(input: string): { value: string; rest: string; raw: string } {
  const match = input.match(/(?:₹\s*)?(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?\s*(k)?/i)
  if (!match || match.index == null) return { value: '', rest: input, raw: '' }
  const whole = match[1].replace(/,/g, '')
  const frac = match[2] ?? ''
  const multiplier = match[3] ? 1000 : 1
  const numeric = Number(`${whole}${frac ? `.${frac}` : ''}`) * multiplier
  if (!Number.isFinite(numeric) || numeric <= 0) return { value: '', rest: input, raw: '' }
  const rounded = Math.round(numeric * 100) / 100
  const value = rounded.toFixed(2)
  const rest = `${input.slice(0, match.index)} ${input.slice(match.index + match[0].length)}`
  return { value, rest, raw: match[0] }
}

function cleanupDescription(input: string, kind: string): string {
  return input
    .replace(/₹/g, ' ')
    .replace(/\b(repaid|repayment|received|emi|card|bill|due|on)\b/gi, ' ')
    .replace(kind === 'Loan EMI' ? /\bloan\b/gi : /$^/, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function bestName(line: string, names: string[]): string {
  const lower = line.toLowerCase()
  let best = ''
  for (const name of names) {
    const trimmed = name.trim()
    if (!trimmed) continue
    const token = trimmed.toLowerCase()
    const head = token.split(/\s+/)[0]
    const hit = lower.includes(token) || (head.length >= 3 && new RegExp(`\\b${head.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(line))
    if (hit && trimmed.length > best.length) best = trimmed
  }
  return best
}
