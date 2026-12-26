import { parsePaise } from '../domain/money'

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

export function todayIso(): string {
  return localDay(new Date())
}

/** The day a moment falls on where the person is. */
export function localDay(moment: string | Date): string {
  const now = new Date(moment)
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

export function greeting(): string {
  const hour = new Date().getHours()
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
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

/** A yearly rate from 0 to 100, such as "9.25" or "9.25%". Blank gives 0, which stands for not entered. */
export function parseRate(input: string): string | null {
  const text = input.trim().replace(/\s*%$/, '')
  if (text === '') return '0'
  return /^\d{1,3}(\.\d{1,4})?$/.test(text) && Number(text) <= 100 ? String(Number(text)) : null
}

/** "28 Dec", with the year added when it is not the current one. */
export function formatDate(iso: string, today = todayIso()): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  if (!match) return iso
  const month = new Date(Number(match[1]), Number(match[2]) - 1, 1).toLocaleString('en-GB', { month: 'short' }).slice(0, 3)
  return `${Number(match[3])} ${month}${match[1] === today.slice(0, 4) ? '' : ` ${match[1]}`}`
}

/** How far away a due date is, in words. */
export function dueHint(iso: string, today = todayIso()): string {
  const days = Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
  if (Number.isNaN(days)) return ''
  if (days < 0) return days === -1 ? '1 day overdue' : `${-days} days overdue`
  if (days === 0) return 'Due today'
  if (days === 1) return 'Due tomorrow'
  return days <= 30 ? `Due in ${days} days` : `Due ${formatDate(iso, today)}`
}

/** Short axis labels in Indian units, such as 50K, 1.5L and 2Cr. */
export function compactAmount(value: number): string {
  const short = (amount: number, unit: string) => `${Number(amount.toFixed(1))}${unit}`
  if (value >= 10_000_000) return short(value / 10_000_000, 'Cr')
  if (value >= 100_000) return short(value / 100_000, 'L')
  if (value >= 1_000) return short(value / 1_000, 'K')
  return String(value)
}
