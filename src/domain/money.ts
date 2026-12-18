/** Integer paise. Production totals come from Postgres; these helpers lock the same rounding. */

export function parsePaise(amount: string): bigint {
  const trimmed = amount.trim()
  const negative = trimmed.startsWith('-')
  const raw = negative ? trimmed.slice(1) : trimmed
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    throw new Error(`Invalid money amount: ${amount}`)
  }
  const [whole, frac = ''] = raw.split('.')
  const paise = BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2))
  return negative ? -paise : paise
}

export function formatPaise(paise: bigint): string {
  const negative = paise < 0n
  const abs = negative ? -paise : paise
  const whole = abs / 100n
  const frac = (abs % 100n).toString().padStart(2, '0')
  return `${negative ? '-' : ''}${whole}.${frac}`
}

/** Half-up division for positive divisors. */
export function divRound(numerator: bigint, divisor: bigint): bigint {
  if (divisor <= 0n) throw new Error('Divisor must be positive')
  const negative = numerator < 0n
  const abs = negative ? -numerator : numerator
  const rounded = (abs + divisor / 2n) / divisor
  return negative ? -rounded : rounded
}

/** annualRatePct is a decimal string such as "8.50". */
export function interestPaise(openingPaise: bigint, annualRatePct: string): bigint {
  const rate = parsePaise(annualRatePct)
  return divRound(openingPaise * rate, 120000n)
}

export function addMonths(isoDate: string, months: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!match) throw new Error(`Invalid date: ${isoDate}`)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const index = month - 1 + months
  const targetYear = year + Math.floor(index / 12)
  const targetMonth = ((index % 12) + 12) % 12
  const last = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  const clamped = Math.min(Math.max(day, 1), last)
  const m = String(targetMonth + 1).padStart(2, '0')
  const d = String(clamped).padStart(2, '0')
  return `${targetYear}-${m}-${d}`
}

export type ScheduleRow = {
  number: number
  dueDate: string
  opening: string
  principal: string
  interest: string
  emi: string
  closing: string
}

export function buildSchedule(input: {
  principal: string
  annualRatePct: string
  emi: string
  months: number
  firstDue: string
  startNumber?: number
}): ScheduleRow[] {
  if (input.months < 1 || input.months > 600) throw new Error('Tenure must be between 1 and 600 months')
  let opening = parsePaise(input.principal)
  const contractual = parsePaise(input.emi)
  if (opening <= 0n || contractual <= 0n) throw new Error('Principal and EMI must be positive')
  const rows: ScheduleRow[] = []
  const startNumber = input.startNumber ?? 1
  for (let i = 0; i < input.months && opening > 0n; i += 1) {
    const interest = interestPaise(opening, input.annualRatePct)
    const last = i === input.months - 1
    let principal = last ? opening : contractual - interest
    let emi = last ? principal + interest : contractual
    if (principal > opening) {
      principal = opening
      emi = principal + interest
    }
    if (principal <= 0n) throw new Error('EMI does not cover interest')
    const closing = opening - principal
    rows.push({
      number: startNumber + i,
      dueDate: addMonths(input.firstDue, i),
      opening: formatPaise(opening),
      principal: formatPaise(principal),
      interest: formatPaise(interest),
      emi: formatPaise(emi),
      closing: formatPaise(closing),
    })
    opening = closing
  }
  return rows
}

export function allocatePayment(interestComponent: string, interestAlreadyPaid: string, amount: string): { interest: string; principal: string } {
  const remainingInterest = parsePaise(interestComponent) - parsePaise(interestAlreadyPaid)
  const dueInterest = remainingInterest > 0n ? remainingInterest : 0n
  const paid = parsePaise(amount)
  if (paid <= 0n) throw new Error('Payment must be positive')
  const interest = paid < dueInterest ? paid : dueInterest
  return { interest: formatPaise(interest), principal: formatPaise(paid - interest) }
}

export type ProjectionLines = {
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
}

/** Mirrors month_report. Outstanding principal is intentionally not an input. */
export function projectionClosing(lines: ProjectionLines): string {
  const closing =
    parsePaise(lines.opening) +
    parsePaise(lines.income) -
    parsePaise(lines.cashExpenses) -
    parsePaise(lines.lateExpenses) -
    parsePaise(lines.emis) -
    parsePaise(lines.lateEmis) -
    parsePaise(lines.cardDues) -
    parsePaise(lines.lateCard) -
    parsePaise(lines.lending) +
    parsePaise(lines.repayments)
  return formatPaise(closing)
}

export function indianFinancialYearStart(isoDate: string): number {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(isoDate)
  if (!match) throw new Error(`Invalid date: ${isoDate}`)
  const year = Number(match[1])
  const month = Number(match[2])
  return month >= 4 ? year : year - 1
}

export function indianFinancialYearRange(startYear: number): { start: string; end: string } {
  return { start: `${startYear}-04-01`, end: `${startYear + 1}-03-31` }
}

export function calendarYearRange(year: number): { start: string; end: string } {
  return { start: `${year}-01-01`, end: `${year}-12-31` }
}

export function calendarQuarterRange(year: number, quarter: 1 | 2 | 3 | 4): { start: string; end: string } {
  const startMonth = (quarter - 1) * 3 + 1
  const endMonth = startMonth + 2
  const endDay = endMonth === 3 || endMonth === 12 ? 31 : 30
  return {
    start: `${year}-${String(startMonth).padStart(2, '0')}-01`,
    end: `${year}-${String(endMonth).padStart(2, '0')}-${endDay}`,
  }
}

/** Indian FY quarters: Q1 Apr–Jun, Q2 Jul–Sep, Q3 Oct–Dec, Q4 Jan–Mar. */
export function financialQuarterRange(fyStartYear: number, quarter: 1 | 2 | 3 | 4): { start: string; end: string } {
  if (quarter === 1) return { start: `${fyStartYear}-04-01`, end: `${fyStartYear}-06-30` }
  if (quarter === 2) return { start: `${fyStartYear}-07-01`, end: `${fyStartYear}-09-30` }
  if (quarter === 3) return { start: `${fyStartYear}-10-01`, end: `${fyStartYear}-12-31` }
  return { start: `${fyStartYear + 1}-01-01`, end: `${fyStartYear + 1}-03-31` }
}
