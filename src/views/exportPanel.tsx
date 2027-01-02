import { useState } from 'react'
import { plainError } from '../services/errors'
import { Button, Field } from '../components/ui'
import { EXPORT_COLUMNS, INVESTMENT_COLUMNS, POT_COLUMNS, exportRange, exportRows, investmentRows, potRows, toCsv, type ExportPeriod } from '../domain/exportData'
import { holdingFigures } from '../domain/investments'
import { accountMovements } from '../domain/monthCards'
import { todayIso } from '../lib/format'
import * as api from '../services/repository'
import { loadInvestmentActivity } from '../services/screens'

const PERIODS: { id: ExportPeriod; label: string }[] = [
  { id: 'this-year', label: 'This financial year' },
  { id: 'last-year', label: 'Last financial year' },
  { id: 'this-month', label: 'This month' },
  { id: 'last-month', label: 'Last month' },
  { id: 'all', label: 'All entries' },
  { id: 'custom', label: 'Choose dates' },
]

type What = 'entries' | 'investments' | 'pots'
type File = { name: string; text: string; rows: number }

function saveFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

async function entriesFile(range: { start: string; end: string }): Promise<File> {
  const [expenses, income, receivables, statements, cardPayments, accounts, cards, installments, uploads, expensePayments, loanPayments, accountRepayments, transfers, marks, loanExtras, loans, tags] = await Promise.all([
    api.listExpenses(), api.listIncome(), api.listReceivables(), api.listStatementRows(), api.listStatementPayments(), api.listAccounts(), api.listCards(), api.listInstallments(),
    api.listStatementUploads(), api.listExpensePayments(), api.listLoanPayments(), api.listReceivableRepayments(), api.listTransfers(), api.listRecurringMarks(), api.listLoanExtras(), api.listLoans(), api.tagNames(),
  ])
  const repayments = await Promise.all(receivables.filter((item) => Number(item.amountRepaid) > 0).map((item) => api.listRepayments(item.id)))
  const movements = accountMovements({ expenses, income, receivables, expensePayments, cardPayments, loanPayments, repayments: accountRepayments, transfers: transfers ?? [] })
  const rows = exportRows({ tags, transfers: transfers ?? [], uploads: uploads ?? [], movements, expenses, waiting: new Set([...marks?.expenses ?? []].flatMap(([id, waits]) => waits ? [id] : [])), income, receivables, statements, cardPayments, accounts, cards, installments, loanExtras, loans, repayments: repayments.flat() }, range, todayIso())
  return { name: range.start ? `ledger-${range.start}-to-${range.end}.csv` : `ledger-all-to-${todayIso()}.csv`, text: toCsv(rows, EXPORT_COLUMNS), rows: rows.length }
}

async function holdingsFile(what: 'investments' | 'pots'): Promise<File> {
  const [{ investments, movements, accounts }, book] = await Promise.all([loadInvestmentActivity(), api.listPots()])
  const holdings = (investments ?? []).map((investment) => ({ investment, figures: holdingFigures(investment, movements) }))
  if (what === 'investments') return { name: `ledger-investments-${todayIso()}.csv`, text: toCsv(investmentRows(holdings, book), INVESTMENT_COLUMNS), rows: holdings.length }
  return { name: `ledger-savings-pots-${todayIso()}.csv`, text: toCsv(book ? potRows(book, holdings, accounts) : [], POT_COLUMNS), rows: book?.pots.length ?? 0 }
}

const WORDS: Record<What, { one: string; many: string; none: string }> = {
  entries: { one: 'entry', many: 'entries', none: 'There are no entries in this period.' },
  investments: { one: 'investment', many: 'investments', none: 'There are no investments to download yet.' },
  pots: { one: 'savings pot', many: 'savings pots', none: 'There are no savings pots to download yet.' },
}

export function ExportPanel({ backups, onError, onInfo }: { /** Whether a full backup can be made yet. */ backups: boolean; onError: (message: string) => void; onInfo: (message: string) => void }) {
  const [what, setWhat] = useState<What>('entries')
  const [period, setPeriod] = useState<ExportPeriod>('this-year')
  const [custom, setCustom] = useState({ start: '', end: '' })
  const [busy, setBusy] = useState<'' | 'sheet' | 'backup'>('')
  const range = period === 'custom' ? custom : exportRange(period, todayIso())

  const run = async (kind: 'sheet' | 'backup', work: () => Promise<void>, failed: string) => {
    onError('')
    onInfo('')
    setBusy(kind)
    try {
      await work()
    } catch (err) {
      onError(plainError(err, failed))
    } finally {
      setBusy('')
    }
  }

  const download = () => {
    if (what === 'entries' && period === 'custom' && (!custom.start || !custom.end || custom.start > custom.end)) {
      onInfo('')
      onError('Choose a start date and an end date that is not before it.')
      return
    }
    void run('sheet', async () => {
      const file = what === 'entries' ? await entriesFile(range) : await holdingsFile(what)
      const words = WORDS[what]
      if (!file.rows) return onInfo(words.none)
      saveFile(file.name, file.text, 'text/csv;charset=utf-8')
      onInfo(`Downloaded ${file.rows} ${file.rows === 1 ? words.one : words.many}.`)
    }, 'Could not export this.')
  }

  const backUp = () => void run('backup', async () => {
    saveFile(`ledger-backup-${todayIso()}.json`, await api.readBackup(), 'application/json')
    onInfo('Backup downloaded. Keep it somewhere safe.')
  }, 'Could not make a backup.')

  return (
    <div className="settings-export">
      {backups && <h3>For a spreadsheet</h3>}
      <p>Download a CSV file, which opens in Excel, Google Sheets or Numbers.</p>
      <div className="settings-export-fields">
        <Field label="What to download">
          <select value={what} onChange={(event) => setWhat(event.target.value as What)}>
            <option value="entries">Entries</option>
            <option value="investments">Investments</option>
            <option value="pots">Savings pots</option>
          </select>
        </Field>
        {what === 'entries' && <Field label="Period">
          <select value={period} onChange={(event) => setPeriod(event.target.value as ExportPeriod)}>
            {PERIODS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </Field>}
        {what === 'entries' && period === 'custom' && <>
          <Field label="From"><input type="date" value={custom.start} onChange={(event) => setCustom({ ...custom, start: event.target.value })} /></Field>
          <Field label="To"><input type="date" value={custom.end} onChange={(event) => setCustom({ ...custom, end: event.target.value })} /></Field>
        </>}
        <Button onClick={download} disabled={busy !== ''}>{busy === 'sheet' ? 'Preparing…' : 'Download CSV'}</Button>
      </div>
      <p className="hint">{what === 'entries'
        ? 'Card purchases are marked “On card”. Leave them out when you add up money out, because card bill payments already cover them. Loan EMIs are included up to this month.'
        : what === 'investments' ? 'Every investment, open or closed, with what it stands at today.' : 'Every savings pot, with what is set aside for it today.'}</p>
      {backups && <>
        <h3>Full backup</h3>
        <p>One file with everything in your ledger: accounts, cards, loans, every entry, investments and their past values, savings pots, recurring entries and Coming up. You can add it back with Import data.</p>
        <Button onClick={backUp} disabled={busy !== ''}>{busy === 'backup' ? 'Preparing…' : 'Download backup'}</Button>
        <p className="hint">The file is not locked, so anyone who has it can read it. Sharing with Family and your sign-in details are not in it.</p>
      </>}
    </div>
  )
}
