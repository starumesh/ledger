import type { ReactNode } from 'react'
import { investmentKindOf } from '../domain/investments'
import { canonicalType } from '../domain/ledger'

const PATHS = {
  ledger: <path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Zm0 13a3 3 0 0 1 3-3h11M9 8h6" />,
  insights: <path d="M4 20h16M7 16v-5m5 5V6m5 10v-7" />,
  growth: <path d="M4 17.5l5.5-6 4 3.5L20 7M15 7h5v5" />,
  settings: <path d="M4 7h9m4 0h3M4 17h3m4 0h9M15 4.8v4.4M9 14.8v4.4" />,
  signout: <path d="M10 17l5-5-5-5m5 5H4m9-8h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5" />,
  eye: <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Zm9.5-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z" />,
  eyeOff: <path d="M4 4l16 16M10 5.7A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.7M6.3 7.5A15.5 15.5 0 0 0 2.5 12S6 18.5 12 18.5a9.3 9.3 0 0 0 4-.9M9.9 9.9a3 3 0 0 0 4.2 4.2" />,
  plus: <path d="M12 5v14M5 12h14" />,
  more: <path d="M5.5 12h.01M12 12h.01M18.5 12h.01" strokeWidth="2.6" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  back: <path d="M14.5 5.5 8 12l6.5 6.5" />,
  next: <path d="M9.5 5.5 16 12l-6.5 6.5" />,
  arrow: <path d="M4.5 12h14M13 6.5l5.5 5.5-5.5 5.5" />,
  undo: <path d="M8.5 5.5l-4 4 4 4M5 9.5h9a5 5 0 0 1 0 10h-3" />,
  calculate: <path d="M6 3.5h12v17H6zM9 7h6v3H9zM9 13.5h.01M12 13.5h.01M15 13.5h.01M9 17h.01M12 17h.01M15 17h.01" />,
  part: <path d="M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 0v16M12 8h3.5M12 12h4M12 16h3.5" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  edit: <path d="M4 20l.8-4L16 4.8a1.7 1.7 0 0 1 2.4 0l.8.8a1.7 1.7 0 0 1 0 2.4L8 19.2 4 20Zm10.5-13.5 3 3" />,
  trash: <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10.5 11v5m3-5v5" />,
  columns: <path d="M4 5h16v14H4zM9.5 5v14m5-14v14" />,
  search: <path d="M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm4.8 11.3L20 20" />,
  bell: <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15L6 16.5ZM10 20.5h4" />,
  calendar: <path d="M4.5 6h15v13.5h-15zM4.5 10.5h15M8.5 3.5V8m7-4.5V8" />,
  home: <path d="M4 11l8-6.5 8 6.5M6 9.5V19.5h12V9.5M10 19.5V14h4v5.5" />,
  bolt: <path d="M13 3.5 5.5 13.5H11l-1 7 8-10.5h-5.5l.5-6.5Z" />,
  drop: <path d="M12 3.5s6 6.3 6 10.7a6 6 0 0 1-12 0C6 9.8 12 3.5 12 3.5Z" />,
  basket: <path d="M3.5 10h17l-1.7 9.5H5.2L3.5 10Zm4.5 0 3-5.5M16 10l-3-5.5M9.5 13.5V16m5-2.5V16" />,
  food: <path d="M7 3.5v17M4.5 3.5V8A2.5 2.5 0 0 0 7 10.5 2.5 2.5 0 0 0 9.5 8V3.5M17 20.5V3.5c-2.5 1.5-3.5 4-3.5 7.5V13H17" />,
  car: <path d="M4 16.5V12l2-5.5h12l2 5.5v4.5H4Zm0-4.5h16M6.5 16.5v2.5m11-2.5v2.5M7.5 14.2h1m7 0h1" />,
  phone: <path d="M7.5 3.5h9v17h-9zM11 17.5h2" />,
  wifi: <path d="M3.5 9.5a12.5 12.5 0 0 1 17 0M6.5 13a8 8 0 0 1 11 0m-8 3.5a3.7 3.7 0 0 1 5 0M12 19.5h.01" />,
  bag: <path d="M5.5 8h13l1 12h-15l1-12ZM9 10.5V7a3 3 0 0 1 6 0v3.5" />,
  repeat: <path d="M5 11V9.5a3 3 0 0 1 3-3h10.5M16 4l2.5 2.5L16 9M19 13v1.5a3 3 0 0 1-3 3H5.5M8 20l-2.5-2.5L8 15" />,
  health: <path d="M12 19.5S4 15 4 9.5A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 8 2.2c0 5.5-8 10-8 10Z" />,
  book: <path d="M12 6.5C9.5 5 7 4.8 4 5.5v13c3-.7 5.5-.5 8 1 2.5-1.5 5-1.7 8-1v-13c-3-.7-5.5-.5-8 1Zm0 0v13" />,
  tools: <path d="M14.5 7.5a4 4 0 0 1 5-3.8l-2.3 2.5.6 1.8 1.9.4 1.3-1.3a4 4 0 0 1-5.5 4.2L8 18.8a2 2 0 0 1-2.8-2.8l7.5-7.5a4 4 0 0 1 1.8-1Z" />,
  card: <path d="M3.5 6h17v12.5h-17zM3.5 10h17M7 14.8h3.5" />,
  info: <path d="M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 11v5.5M12 7.8h.01" />,
  lock: <path d="M6 10.5h12v9.5H6zM8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5M12 14v2.5" />,
  shield: <path d="M12 3.5l7 2.5v5.5c0 4.3-2.9 7.5-7 9-4.1-1.5-7-4.7-7-9V6l7-2.5ZM9 12l2.2 2.2L15.2 10" />,
  bank: <path d="M4 9.5 12 4.5l8 5H4Zm1.5 10h13M7 12v5m5-5v5m5-5v5" />,
  person: <path d="M12 4.5a3.7 3.7 0 1 0 0 7.4 3.7 3.7 0 0 0 0-7.4ZM5 20c.5-3.5 3.2-5.5 7-5.5s6.5 2 7 5.5" />,
  family: <path d="M8.5 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM2.8 19c.3-3.2 2.6-5 5.7-5s5.4 1.8 5.7 5M15.5 5.3a3 3 0 0 1 0 5.4M17 14.2c2.4.5 3.9 2.2 4.2 4.8" />,
  income: <path d="M12 4v12m-5-5 5 5 5-5M5 20h14" />,
  receipt: <path d="M6 3.5h12v17l-2.4-1.5-1.8 1.5-1.8-1.5-1.8 1.5L8.4 19 6 20.5v-17ZM9 8.5h6m-6 4h6" />,
  tag: <path d="M4 4.5h7.5l8.5 8.5-7 7L4.5 11.5 4 4.5Zm4 4h.01" />,
  grid: <path d="M4.5 4.5h6v6h-6zm9 0h6v6h-6zm-9 9h6v6h-6zm9 0h6v6h-6z" />,
  upload: <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M4.5 19.5h15" />,
  statement: <path d="M6 3.5h8l4 4v13H6v-17Zm8 0v4h4M12 17.5v-6m-2.5 2.5 2.5-2.5 2.5 2.5" />,
  download: <path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M4.5 19.5h15" />,
  target: <path d="M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0 4h.01" />,
  wallet: <path d="M4 7.5V18a1.5 1.5 0 0 0 1.5 1.5h14V8.5h-14A1.5 1.5 0 0 1 4 7a1.5 1.5 0 0 1 1.5-1.5H17v3M15.5 14h.01" />,
  transfer: <path d="M5 8.5h13.5M15 5l3.5 3.5L15 12M19 15.5H5.5M9 12l-3.5 3.5L9 19" />,
  plane: <path d="M10.5 13.5 4 11l1.5-1.5 6 .5 4.5-4.5c1-1 2.5-1.5 3.5-1 .5 1 0 2.5-1 3.5L14 12.5l.5 6L13 20l-2.5-6.5Zm0 0L7 17m-2.5-.5 3 3" />,
  gift: <path d="M4.5 9h15v3.5h-15zM6 12.5V20h12v-7.5M12 9v11M12 9S11 4.5 8.5 4.5 7 9 12 9Zm0 0s1-4.5 3.5-4.5S17 9 12 9Z" />,
} satisfies Record<string, ReactNode>

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  )
}

const KIND_ICONS: Record<string, IconName> = {
  rent: 'home',
  maintenance: 'tools',
  electricity: 'bolt',
  water: 'drop',
  groceries: 'basket',
  food: 'food',
  transport: 'car',
  fuel: 'car',
  mobile: 'phone',
  internet: 'wifi',
  shopping: 'bag',
  subscription: 'repeat',
  medical: 'health',
  insurance: 'shield',
  education: 'book',
  household: 'home',
}

/** Entry types people make up themselves fall back to a receipt. */
export function kindIcon(type: string): IconName {
  const named = KIND_ICONS[type.trim().toLowerCase()]
  if (named) return named
  if (type === 'Card bill due') return 'card'
  if (type === 'Extra loan payment' || type === 'Loan closing payment') return 'bank'
  if (investmentKindOf(type)) return 'growth'
  switch (canonicalType(type)) {
    case 'Card Expense':
    case 'Card Bill Payment':
      return 'card'
    case 'Loan EMI':
      return 'bank'
    case 'Transfer':
      return 'transfer'
    case 'Receivable':
    case 'Repayment Received':
      return 'person'
    case 'Income':
    case 'Investment Credit':
    case 'Refund':
      return 'income'
    default:
      return 'receipt'
  }
}
