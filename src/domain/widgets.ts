export type WidgetPlace = 'Reminders' | 'Ledger' | 'Insights'

/** The parts of each screen that can be turned off in Settings. The keys are what the database stores. */
export const WIDGETS: { key: string; label: string; place: WidgetPlace }[] = [
  { key: 'reminders', label: 'Bell with card bills and EMIs due', place: 'Reminders' },
  { key: 'projected', label: 'Projected closing', place: 'Ledger' },
  { key: 'expectedIncome', label: 'Expected in', place: 'Ledger' },
  { key: 'expenses', label: 'Outgoing', place: 'Ledger' },
  { key: 'upcomingDues', label: 'Pending dues', place: 'Ledger' },
  { key: 'cards', label: 'Credit cards', place: 'Ledger' },
  { key: 'emi', label: 'Loans', place: 'Ledger' },
  { key: 'accounts', label: 'Accounts', place: 'Ledger' },
  { key: 'upcoming', label: 'Other bills to pay', place: 'Ledger' },
  { key: 'chart', label: 'Monthly chart', place: 'Insights' },
]

/** Everything shows until it is turned off. */
export function widgetShown(widgets: Record<string, unknown>, key: string): boolean {
  return widgets[key] !== false
}
