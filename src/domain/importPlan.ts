export type ImportRow = { key: string }

/** Skip rows whose natural key is already stored for this user. */
export function planImport(existingKeys: Iterable<string>, rows: ImportRow[]): { insert: ImportRow[]; skipped: number } {
  const seen = new Set(existingKeys)
  const insert: ImportRow[] = []
  let skipped = 0
  for (const row of rows) {
    if (seen.has(row.key)) {
      skipped += 1
      continue
    }
    seen.add(row.key)
    insert.push(row)
  }
  return { insert, skipped }
}

export function legacyExpenseKey(name: string, amount: string, dueDate: string): string {
  return `expense|${name.trim().toLowerCase()}|${amount}|${dueDate}`
}

export type LegacyAccount = { name: string; kind: 'cash' | 'bank' | 'upi'; openingBalance: string; openingOn: string }
export type LegacyExpense = { name: string; amount: string; dueDate: string; paymentMethod: 'cash' | 'upi' | 'bank'; accountName: string; categoryName?: string }
export type LegacyBundle = { accounts: LegacyAccount[]; expenses: LegacyExpense[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Returns null when the payload is missing or not a ledger export. */
export function readLegacyBundle(raw: unknown): LegacyBundle | null {
  if (!isRecord(raw)) return null
  const accounts: LegacyAccount[] = []
  const expenses: LegacyExpense[] = []
  if (Array.isArray(raw.accounts)) {
    for (const row of raw.accounts) {
      if (!isRecord(row)) continue
      if (typeof row.name !== 'string' || typeof row.openingOn !== 'string') continue
      if (row.kind !== 'cash' && row.kind !== 'bank' && row.kind !== 'upi') continue
      if (typeof row.openingBalance !== 'string') continue
      accounts.push({ name: row.name, kind: row.kind, openingBalance: row.openingBalance, openingOn: row.openingOn })
    }
  }
  if (Array.isArray(raw.expenses)) {
    for (const row of raw.expenses) {
      if (!isRecord(row)) continue
      if (typeof row.name !== 'string' || typeof row.amount !== 'string' || typeof row.dueDate !== 'string') continue
      if (row.paymentMethod !== 'cash' && row.paymentMethod !== 'upi' && row.paymentMethod !== 'bank') continue
      if (typeof row.accountName !== 'string') continue
      expenses.push({
        name: row.name,
        amount: row.amount,
        dueDate: row.dueDate,
        paymentMethod: row.paymentMethod,
        accountName: row.accountName,
        categoryName: typeof row.categoryName === 'string' ? row.categoryName : undefined,
      })
    }
  }
  if (!Array.isArray(raw.accounts) && !Array.isArray(raw.expenses)) return null
  return { accounts, expenses }
}
