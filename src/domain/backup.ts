/** What importing a backup adds, and what of it is in the ledger already, by section. The sections are in 20270118090000_backup.sql. */
export type ImportResult = {
  /** True when the backup came from this same ledger. */
  sameLedger: boolean
  /** True when this ledger has anything of its own. */
  inUse: boolean
  added: Record<string, number>
  kept: Record<string, number>
}

/** What the person sees each section as. Those left out are part of something else here, such as the EMIs of a loan. */
const SHOWN: { sections: string[]; one: string; many: string }[] = [
  { sections: ['accounts'], one: 'account', many: 'accounts' },
  { sections: ['cards'], one: 'credit card', many: 'credit cards' },
  { sections: ['loans'], one: 'loan', many: 'loans' },
  { sections: ['expenses', 'income', 'card_payments', 'money_lent', 'transfers'], one: 'entry', many: 'entries' },
  { sections: ['statements'], one: 'card bill or statement', many: 'card bills and statements' },
  { sections: ['investments'], one: 'investment', many: 'investments' },
  { sections: ['pots'], one: 'savings pot', many: 'savings pots' },
  { sections: ['recurring'], one: 'recurring entry', many: 'recurring entries' },
  { sections: ['coming_up'], one: 'item in Coming up', many: 'items in Coming up' },
  { sections: ['opening_balances'], one: 'month’s opening balance', many: 'months’ opening balances' },
  { sections: ['categories'], one: 'category', many: 'categories' },
  { sections: ['category_limits'], one: 'category limit', many: 'category limits' },
  { sections: ['tags'], one: 'tag', many: 'tags' },
  { sections: ['people'], one: 'person / vendor', many: 'people / vendors' },
]

/** "2 accounts", "1 loan" and so on, without the sections that have nothing. */
export function listCounts(counts: Record<string, number>): string[] {
  return SHOWN.flatMap(({ sections, one, many }) => {
    const total = sections.reduce((sum, section) => sum + (counts[section] ?? 0), 0)
    return total ? [`${total.toLocaleString('en-IN')} ${total === 1 ? one : many}`] : []
  })
}

export type BackupHeader = { madeAt: string; username: string }

/** When and whose a backup is, or null when the file is not one. The rest of it is checked when it is imported. */
export function readBackupHeader(file: string): BackupHeader | null {
  try {
    const value = JSON.parse(file)
    if (value?.app !== 'ledger' || typeof value.made_at !== 'string' || Number.isNaN(Date.parse(value.made_at)) || typeof value.data !== 'object') return null
    return { madeAt: value.made_at, username: typeof value.username === 'string' ? value.username : '' }
  } catch {
    return null
  }
}
