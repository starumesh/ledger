import { readLegacyBundle, legacyExpenseKey, planImport } from '../../domain/importPlan'
import { listAccounts, saveAccount, listCategories } from './setup'
import { listExpenses, saveExpense } from './entries'

export async function importLegacyPayload(raw: unknown): Promise<{ inserted: number; skipped: number; message: string }> {
  const bundle = readLegacyBundle(raw)
  if (!bundle) return { inserted: 0, skipped: 0, message: 'No previous ledger data was found in this browser.' }
  const accounts = await listAccounts()
  const accountByName = new Map(accounts.map((account) => [account.name.trim().toLowerCase(), account]))
  let inserted = 0
  let skipped = 0
  for (const account of bundle.accounts) {
    if (accountByName.has(account.name.trim().toLowerCase())) {
      skipped += 1
      continue
    }
    await saveAccount({ name: account.name, kind: account.kind, openingBalance: account.openingBalance, openingOn: account.openingOn, enabled: true })
    inserted += 1
  }
  const refreshed = await listAccounts()
  refreshed.forEach((account) => accountByName.set(account.name.trim().toLowerCase(), account))
  const existing = await listExpenses()
  const planned = planImport(existing.map((row) => legacyExpenseKey(row.name, row.amount, row.dueDate ?? row.billingDate)), bundle.expenses.map((row) => ({ ...row, key: legacyExpenseKey(row.name, row.amount, row.dueDate) })))
  skipped += planned.skipped
  const categories = await listCategories()
  for (const row of planned.insert) {
    const expense = row as typeof row & { name: string; amount: string; dueDate: string; paymentMethod: 'cash' | 'upi' | 'bank'; accountName: string; categoryName?: string }
    const account = accountByName.get(expense.accountName.trim().toLowerCase())
    if (!account) {
      skipped += 1
      continue
    }
    const category = categories.find((item) => item.kind === 'expense' && item.name.toLowerCase() === (expense.categoryName ?? 'other').toLowerCase())
    await saveExpense({
      name: expense.name,
      categoryId: category?.id ?? null,
      accountId: account.id,
      cardId: null,
      amount: expense.amount,
      paymentMethod: expense.paymentMethod,
      billingDate: expense.dueDate,
      dueDate: expense.dueDate,
      notes: 'Imported from this browser',
    })
    inserted += 1
  }
  return { inserted, skipped, message: `Imported ${inserted} rows. Skipped ${skipped} duplicates or incomplete rows.` }
}
