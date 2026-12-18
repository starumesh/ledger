import { formatPaise, parsePaise } from '../domain/money'

export function formatMoney(amount: string, currency = 'INR'): string {
  try {
    const paise = parsePaise(amount)
    const negative = paise < 0n
    const abs = negative ? -paise : paise
    const grouped = groupIndian((abs / 100n).toString())
    const frac = (abs % 100n).toString().padStart(2, '0')
    const symbol = currency === 'INR' ? '₹' : `${currency} `
    return `${negative ? '-' : ''}${symbol}${grouped}.${frac}`
  } catch {
    return amount
  }
}

function groupIndian(whole: string): string {
  if (whole.length <= 3) return whole
  const head = whole.slice(0, whole.length - 3)
  const tail = whole.slice(-3)
  return `${head.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${tail}`
}

export function formatPaiseDisplay(paise: bigint, currency = 'INR'): string {
  return formatMoney(formatPaise(paise), currency)
}

export function todayIso(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export function currentMonthStart(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
}

export function shiftMonth(monthStart: string, delta: number): string {
  const [year, month] = monthStart.split('-').map(Number)
  const date = new Date(year, month - 1 + delta, 1)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`
}

export function monthLabel(monthStart: string): string {
  const [year, month] = monthStart.split('-').map(Number)
  return new Date(year, month - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' })
}

export function parsePositiveAmount(input: string): string | null {
  const trimmed = input.trim()
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null
  const [whole, frac = ''] = trimmed.split('.')
  if (whole.length > 12) return null
  const normalized = `${whole.replace(/^0+(?=\d)/, '') || '0'}.${(frac + '00').slice(0, 2)}`
  if (normalized === '0.00') return null
  return normalized
}

export function parseNonNegativeAmount(input: string): string | null {
  const trimmed = input.trim()
  if (trimmed === '' || trimmed === '0' || trimmed === '0.0' || trimmed === '0.00') return '0.00'
  return parsePositiveAmount(trimmed)
}
