import { useState } from 'react'
import { plainError } from '../services/errors'
import { Button, Field } from '../components/ui'
import { exportRange, exportRows, toCsv, type ExportPeriod } from '../domain/exportData'
import { accountMovements } from '../domain/monthCards'
import { todayIso } from '../lib/format'
import * as api from '../services/repository'

const PERIODS: { id: ExportPeriod; label: string }[] = [
  { id: 'this-year', label: 'This financial year' },
  { id: 'last-year', label: 'Last financial year' },
  { id: 'this-month', label: 'This month' },
  { id: 'last-month', label: 'Last month' },
  { id: 'all', label: 'All entries' },
  { id: 'custom', label: 'Choose dates' },
]

export function ExportPanel({ onError, onInfo }: { onError: (message: string) => void; onInfo: (message: string) => void }) {
  const [period, setPeriod] = useState<ExportPeriod>('this-year')
  const [custom, setCustom] = useState({ start: '', end: '' })
  const [busy, setBusy] = useState(false)
  const range = period === 'custom' ? custom : exportRange(period, todayIso())

  const download = async () => {
    onError('')
    onInfo('')
    if (period === 'custom' && (!custom.start || !custom.end || custom.start > custom.end)) {
      onError('Choose a start date and an end date that is not before it.')
      return
    }
    setBusy(true)
    try {
      const [expenses, income, receivables, statements, cardPayments, accounts, cards, installments, uploads, expensePayments, loanPayments, accountRepayments, transfers, marks, loanExtras, loans] = await Promise.all([
        api.listExpenses(), api.listIncome(), api.listReceivables(), api.listStatementRows(), api.listStatementPayments(), api.listAccounts(), api.listCards(), api.listInstallments(),
        api.listStatementUploads(), api.listExpensePayments(), api.listLoanPayments(), api.listReceivableRepayments(), api.listTransfers(), api.listRecurringMarks(), api.listLoanExtras(), api.listLoans(),
      ])
      const repayments = await Promise.all(receivables.filter((item) => Number(item.amountRepaid) > 0).map((item) => api.listRepayments(item.id)))
      const movements = accountMovements({ expenses, income, receivables, expensePayments, cardPayments, loanPayments, repayments: accountRepayments, transfers: transfers ?? [] })
      const rows = exportRows({ transfers: transfers ?? [], uploads: uploads ?? [], movements, expenses, waiting: new Set([...marks?.expenses ?? []].flatMap(([id, waits]) => waits ? [id] : [])), income, receivables, statements, cardPayments, accounts, cards, installments, loanExtras, loans, repayments: repayments.flat() }, range, todayIso())
      if (!rows.length) {
        onInfo('There are no entries in this period.')
        return
      }
      const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' }))
      const link = document.createElement('a')
      link.href = url
      link.download = range.start ? `ledger-${range.start}-to-${range.end}.csv` : `ledger-all-to-${todayIso()}.csv`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
      onInfo(`Downloaded ${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}.`)
    } catch (err) {
      onError(plainError(err, 'Could not export your entries.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-export">
      <p>Download your entries as a CSV file, which opens in Excel, Google Sheets or Numbers.</p>
      <div className="settings-export-fields">
        <Field label="Period">
          <select value={period} onChange={(event) => setPeriod(event.target.value as ExportPeriod)}>
            {PERIODS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </Field>
        {period === 'custom' && <>
          <Field label="From"><input type="date" value={custom.start} onChange={(event) => setCustom({ ...custom, start: event.target.value })} /></Field>
          <Field label="To"><input type="date" value={custom.end} onChange={(event) => setCustom({ ...custom, end: event.target.value })} /></Field>
        </>}
        <Button onClick={() => void download()} disabled={busy}>{busy ? 'Preparing…' : 'Download CSV'}</Button>
      </div>
      <p className="hint">Card purchases are marked “On card”. Leave them out when you add up money out, because card bill payments already cover them. Loan EMIs are included up to this month.</p>
    </div>
  )
}
