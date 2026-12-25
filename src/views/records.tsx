import { useEffect, useState } from 'react'
import { plainError } from '../services/errors'
import { Banner, Button, Empty, Field, FormError, Modal, Status, onSubmit } from '../components/ui'
import { formatMoney, parsePositiveAmount } from '../lib/format'
import type { Account, Category, ExpenseRow, IncomeRow, ReceivableRow, RepaymentRow } from '../services/repository'
import * as api from '../services/repository'

function useLoad<T>(loader: () => Promise<T>, refresh: number): { data: T | null; error: string } {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setData(null)
    loader().then((value) => active && setData(value)).catch((err) => active && setError(plainError(err)))
    return () => { active = false }
  }, [refresh])
  return { data, error }
}

export function Expenses({ currency, month }: { currency: string; month: string }) {
  const [refresh, setRefresh] = useState(0)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<ExpenseRow | null>(null)
  const [actionError, setActionError] = useState('')
  const rows = useLoad(() => Promise.all([api.listExpenses(), api.listCategories(), api.listAccounts(), api.listCards(), api.listPeople()]), refresh)
  if (rows.error) return <Banner tone="error">{rows.error}</Banner>
  if (!rows.data) return <p>Loading expenses…</p>
  const [expenses, categories, accounts, cards, directoryPeople] = rows.data
  const people = [...new Set([...directoryPeople.map((person) => person.name), ...expenses.map((expense) => expense.personName).filter((name): name is string => Boolean(name))])]
  const monthKey = month.slice(0, 7)
  const visible = expenses.filter((row) => {
    const inMonth = (row.dueDate ?? row.billingDate).startsWith(monthKey) || row.billingDate.startsWith(monthKey)
    const matchesQuery = row.name.toLowerCase().includes(query.toLowerCase())
    const matchesCategory = category === 'all' || row.categoryId === category
    return inMonth && matchesQuery && matchesCategory
  })
  return (
    <section>
      {actionError && <Banner tone="error">{actionError}</Banner>}
      <div className="row">
        <input className="search" placeholder="Search expenses" value={query} onChange={(event) => setQuery(event.target.value)} />
        <select value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="all">All categories</option>
          {categories.filter((item) => item.kind === 'expense' && item.enabled).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <Button onClick={() => { setEditing(null); setOpen(true) }}>Add expense</Button>
      </div>
      {visible.length === 0 ? <Empty title="No expenses this month" body="Add a bill or card purchase. Card purchases increase the card balance. Paying the card bill is a separate action and is not another expense." /> : (
        <table>
          <thead><tr><th>Name</th><th>Category</th><th>Method</th><th>Due</th><th>Status</th><th>Amount</th><th></th></tr></thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.id}>
                <td>{row.name}<div className="muted">{row.notes}</div></td>
                <td>{row.categoryName}</td>
                <td>{row.paymentMethod}</td>
                <td>{row.dueDate ?? row.billingDate}</td>
                <td><Status value={row.status} />{row.paymentMethod !== 'credit_card' && <div className="muted">Paid {formatMoney(row.amountPaid, currency)}</div>}</td>
                <td>{formatMoney(row.amount, currency)}</td>
                <td className="row">
                  <Button tone="ghost" onClick={() => { setEditing(row); setOpen(true) }}>Edit</Button>
                  {row.paymentMethod !== 'credit_card' && row.status !== 'paid' && <PayButton label="Pay" onPay={(amount, date, accountId) => api.payExpense(row.id, amount, date, accountId).then(() => setRefresh((value) => value + 1))} accounts={accounts} />}
                  <Button tone="danger" onClick={() => api.deleteExpense(row.id).then(() => setRefresh((value) => value + 1)).catch((err) => setActionError(plainError(err)))}>Delete</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && <ExpenseForm currency={currency} initial={editing} categories={categories} accounts={accounts} cards={cards} people={people} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); setRefresh((value) => value + 1) }} />}
    </section>
  )
}

function ExpenseForm({ initial, categories, accounts, cards, people, onClose, onSaved }: { currency: string; initial: ExpenseRow | null; categories: Category[]; accounts: Account[]; cards: api.CardRow[]; people: string[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(initial?.name ?? '')
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? '')
  const [method, setMethod] = useState(initial?.paymentMethod ?? 'upi')
  const [accountId, setAccountId] = useState(initial?.accountId ?? accounts[0]?.id ?? '')
  const [cardId, setCardId] = useState(initial?.cardId ?? cards[0]?.id ?? '')
  const [personName, setPersonName] = useState(initial?.personName ?? '')
  const [amount, setAmount] = useState(initial?.amount ?? '')
  const [billingDate, setBillingDate] = useState(initial?.billingDate ?? '')
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [cadence, setCadence] = useState<'none' | 'weekly' | 'monthly' | 'yearly'>('none')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  return (
    <Modal title={initial ? 'Edit expense' : 'Add expense'} onClose={onClose}>
      <form onSubmit={onSubmit(async () => {
        const parsed = parsePositiveAmount(amount)
        const nextErrors = []
        if (!name.trim()) nextErrors.push('Name is required.')
        if (!parsed) nextErrors.push('Enter an amount greater than zero.')
        if (!billingDate || !dueDate) nextErrors.push('Billing and due dates are required.')
        if (method === 'credit_card' && !cardId) nextErrors.push('Choose a card.')
        if (method !== 'credit_card' && !accountId) nextErrors.push('Choose an account.')
        setErrors(nextErrors)
        if (nextErrors.length || !parsed) return
        if (!initial && cadence !== 'none') {
          await api.saveRecurring({ kind: 'expense', cadence, startDate: dueDate, name, amount: parsed, categoryId: categoryId || null, accountId: method === 'credit_card' ? null : accountId, cardId: method === 'credit_card' ? cardId : null, paymentMethod: method, personName, notes })
        } else {
          await api.saveExpense({ id: initial?.id, name, categoryId: categoryId || null, accountId, cardId, personName, amount: parsed, paymentMethod: method, billingDate, dueDate, notes })
        }
        onSaved()
      }, setBusy, setError)}>
        <FormError errors={errors} />
        {error && <Banner tone="error">{error}</Banner>}
        <div className="form-grid">
          <Field label="Name"><input value={name} onChange={(event) => setName(event.target.value)} /></Field>
          <Field label="Amount"><input value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
          <Field label="Category"><select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}><option value="">None</option>{categories.filter((item) => item.kind === 'expense' && item.enabled).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
          <Field label="Method"><select value={method} onChange={(event) => setMethod(event.target.value)}><option value="upi">UPI</option><option value="bank">Bank</option><option value="cash">Cash</option><option value="credit_card">Credit card</option></select></Field>
          <Field label="Person"><select value={personName} onChange={(event) => setPersonName(event.target.value)}><option value="">No person linked</option>{people.map((person) => <option key={person} value={person}>{person}</option>)}</select></Field>
          {method === 'credit_card'
            ? <Field label="Card"><select value={cardId} onChange={(event) => setCardId(event.target.value)}><option value="">{cards.length ? 'Choose a card' : 'No cards added'}</option>{cards.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}</select></Field>
            : <Field label="Account"><select value={accountId} onChange={(event) => setAccountId(event.target.value)}><option value="">{accounts.length ? 'Choose an account' : 'No accounts added'}</option>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></Field>}
          <Field label="Billing date"><input type="date" value={billingDate} onChange={(event) => setBillingDate(event.target.value)} /></Field>
          <Field label="Due date"><input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} /></Field>
          {!initial && <Field label="Repeat"><select value={cadence} onChange={(event) => setCadence(event.target.value as typeof cadence)}><option value="none">One time</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></Field>}
          <Field label="Notes"><input value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        </div>
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
      </form>
    </Modal>
  )
}

export function Income({ currency, month }: { currency: string; month: string }) {
  const [refresh, setRefresh] = useState(0)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [actionError, setActionError] = useState('')
  const rows = useLoad(() => Promise.all([api.listIncome(), api.listCategories(), api.listAccounts()]), refresh)
  if (rows.error) return <Banner tone="error">{rows.error}</Banner>
  if (!rows.data) return <p>Loading income…</p>
  const [income, categories, accounts] = rows.data
  const visible = income.filter((row) => row.expectedDate.startsWith(month.slice(0, 7)) && row.source.toLowerCase().includes(query.toLowerCase()))
  return (
    <section>
      {actionError && <Banner tone="error">{actionError}</Banner>}
      <div className="row"><input className="search" placeholder="Search income" value={query} onChange={(event) => setQuery(event.target.value)} /><Button onClick={() => setOpen(true)}>Add income</Button></div>
      {visible.length === 0 ? <Empty title="No income this month" body="Add salary, freelance, or any other expected credit. A repayment of money you lent is recorded under Receivables, not here." /> : (
        <table>
          <thead><tr><th>Source</th><th>Category</th><th>Expected</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.id}>
                <td>{row.source}<div className="muted">{row.description}</div></td>
                <td>{row.categoryName}</td>
                <td>{row.expectedDate}<div>{formatMoney(row.expectedAmount, currency)}</div></td>
                <td><Status value={row.status} />{row.actualAmount && <div className="muted">Received {formatMoney(row.actualAmount, currency)}</div>}</td>
                <td><Button tone="danger" onClick={() => api.deleteIncome(row.id).then(() => setRefresh((n) => n + 1)).catch((err) => setActionError(plainError(err)))}>Delete</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && <IncomeForm categories={categories} accounts={accounts} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); setRefresh((n) => n + 1) }} />}
    </section>
  )
}

function IncomeForm({ categories, accounts, onClose, onSaved }: { categories: Category[]; accounts: Account[]; onClose: () => void; onSaved: () => void }) {
  const [source, setSource] = useState('')
  const [description, setDescription] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '')
  const [amount, setAmount] = useState('')
  const [expectedDate, setExpectedDate] = useState('')
  const [received, setReceived] = useState(false)
  const [actualAmount, setActualAmount] = useState('')
  const [actualDate, setActualDate] = useState('')
  const [notes, setNotes] = useState('')
  const [cadence, setCadence] = useState<'none' | 'monthly' | 'yearly'>('none')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  return (
    <Modal title="Add income" onClose={onClose}>
      <form onSubmit={onSubmit(async () => {
        const parsed = parsePositiveAmount(amount)
        const actual = received ? parsePositiveAmount(actualAmount || amount) : null
        const nextErrors = []
        if (!source.trim()) nextErrors.push('Source is required.')
        if (!parsed) nextErrors.push('Enter the expected amount.')
        if (!expectedDate) nextErrors.push('Expected date is required.')
        if (received && (!actual || !actualDate || !accountId)) nextErrors.push('Received income needs an amount, date, and account.')
        setErrors(nextErrors)
        if (nextErrors.length || !parsed) return
        if (cadence !== 'none' && !received) {
          await api.saveRecurring({ kind: 'income', cadence, startDate: expectedDate, name: source, amount: parsed, categoryId: categoryId || null, accountId: accountId || null, cardId: null, paymentMethod: null, notes })
        } else {
          await api.saveIncome({ source, description, categoryId: categoryId || null, accountId: accountId || null, expectedAmount: parsed, expectedDate, notes, status: received ? 'received' : 'expected', actualAmount: actual, actualDate: received ? actualDate : null })
        }
        onSaved()
      }, setBusy, setError)}>
        <FormError errors={errors} />
        {error && <Banner tone="error">{error}</Banner>}
        <div className="form-grid">
          <Field label="Source"><input value={source} onChange={(event) => setSource(event.target.value)} /></Field>
          <Field label="Expected amount"><input value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
          <Field label="Category"><select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}><option value="">None</option>{categories.filter((item) => item.kind === 'income' && item.enabled).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
          <Field label="Expected date"><input type="date" value={expectedDate} onChange={(event) => setExpectedDate(event.target.value)} /></Field>
          <Field label="Account"><select value={accountId} onChange={(event) => setAccountId(event.target.value)}>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></Field>
          <Field label="Repeat"><select value={cadence} onChange={(event) => setCadence(event.target.value as typeof cadence)}><option value="none">One time</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></Field>
          <Field label="Description"><input value={description} onChange={(event) => setDescription(event.target.value)} /></Field>
          <Field label="Notes"><input value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        </div>
        <label className="row"><input type="checkbox" checked={received} onChange={(event) => setReceived(event.target.checked)} /> Already received</label>
        {received && (
          <div className="form-grid">
            <Field label="Actual amount"><input value={actualAmount} onChange={(event) => setActualAmount(event.target.value)} /></Field>
            <Field label="Actual date"><input type="date" value={actualDate} onChange={(event) => setActualDate(event.target.value)} /></Field>
          </div>
        )}
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
      </form>
    </Modal>
  )
}

export function Receivables({ currency }: { currency: string }) {
  const [refresh, setRefresh] = useState(0)
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [history, setHistory] = useState<RepaymentRow[]>([])
  const rows = useLoad(() => Promise.all([api.listReceivables(), api.listAccounts(), api.listPeople()]), refresh)
  useEffect(() => {
    if (!selected) return
    api.listRepayments(selected).then(setHistory).catch(() => setHistory([]))
  }, [selected, refresh])
  if (rows.error) return <Banner tone="error">{rows.error}</Banner>
  if (!rows.data) return <p>Loading receivables…</p>
  const [receivables, accounts, directoryPeople] = rows.data
  const people = [...new Set([...directoryPeople.map((person) => person.name), ...receivables.map((person) => person.personName)])]
  return (
    <section>
      <div className="row"><Button onClick={() => setOpen(true)}>Lend money</Button></div>
      <p>Lending leaves your cash and creates a receivable. A repayment comes back as cash. It is not income.</p>
      {receivables.length === 0 ? <Empty title="No money lent" body="When you lend to someone, record it here and add each repayment against the same person." /> : (
        <table>
          <thead><tr><th>Person</th><th>Lent</th><th>Outstanding</th><th>Expected</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {receivables.map((row) => (
              <tr key={row.id}>
                <td>{row.personName}</td>
                <td>{formatMoney(row.amountLent, currency)}<div className="muted">{row.dateLent}</div></td>
                <td>{formatMoney(row.outstanding, currency)}</td>
                <td>{row.expectedRepaymentDate ?? '—'}</td>
                <td><Status value={row.status} /></td>
                <td className="row">
                  <Button tone="ghost" onClick={() => setSelected(row.id)}>History</Button>
                  {row.status !== 'repaid' && <PayButton label="Repayment" onPay={(amount, date, accountId) => api.repayReceivable(row.id, amount, date, accountId, '').then(() => setRefresh((n) => n + 1))} accounts={accounts} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {selected && (
        <div className="panel">
          <h3>Repayments</h3>
          {history.length === 0 ? <p>No repayments yet.</p> : history.map((row) => <p key={row.id}>{row.paymentDate}: {formatMoney(row.amount, currency)}</p>)}
        </div>
      )}
      {open && <ReceivableForm accounts={accounts} people={people} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); setRefresh((n) => n + 1) }} />}
    </section>
  )
}

function ReceivableForm({ accounts, people, onClose, onSaved }: { accounts: Account[]; people: string[]; onClose: () => void; onSaved: () => void }) {
  const [person, setPerson] = useState('')
  const [newPerson, setNewPerson] = useState('')
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '')
  const [amount, setAmount] = useState('')
  const [dateLent, setDateLent] = useState('')
  const [expected, setExpected] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  return (
    <Modal title="Money lent" onClose={onClose}>
      <form onSubmit={onSubmit(async () => {
        const parsed = parsePositiveAmount(amount)
        const nextErrors = []
        const personName = person === '__new__' ? newPerson.trim() : person.trim()
        if (!personName) nextErrors.push('Choose a person or enter a new name.')
        if (!parsed) nextErrors.push('Amount is required.')
        if (!dateLent || !accountId) nextErrors.push('Date and account are required.')
        setErrors(nextErrors)
        if (nextErrors.length || !parsed) return
        await api.saveReceivable({ personName, accountId, amount: parsed, dateLent, expectedDate: expected, notes })
        onSaved()
      }, setBusy, setError)}>
        <FormError errors={errors} />
        {error && <Banner tone="error">{error}</Banner>}
        <div className="form-grid">
          <Field label="Person">
            <select value={person} onChange={(event) => setPerson(event.target.value)}>
              <option value="">Choose a person</option>
              {people.map((name) => <option key={name} value={name}>{name}</option>)}
              <option value="__new__">Add a new person…</option>
            </select>
          </Field>
          {person === '__new__' && <Field label="New person"><input autoFocus value={newPerson} onChange={(event) => setNewPerson(event.target.value)} /></Field>}
          <Field label="Amount"><input value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
          <Field label="From account"><select value={accountId} onChange={(event) => setAccountId(event.target.value)}><option value="">Choose an account</option>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></Field>
          <Field label="Date lent"><input type="date" value={dateLent} onChange={(event) => setDateLent(event.target.value)} /></Field>
          <Field label="Expected back"><input type="date" value={expected} onChange={(event) => setExpected(event.target.value)} /></Field>
          <Field label="Notes"><input value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        </div>
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
      </form>
    </Modal>
  )
}

export function PayButton({ label, accounts, onPay }: { label: string; accounts: Account[]; onPay: (amount: string, date: string, accountId: string) => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState('')
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <>
      <Button tone="ghost" onClick={() => setOpen(true)}>{label}</Button>
      {open && (
        <Modal title={label} onClose={() => setOpen(false)}>
          <form onSubmit={onSubmit(async () => {
            const parsed = parsePositiveAmount(amount)
            if (!parsed || !date || !accountId) {
              setError('Amount, date, and account are required.')
              return
            }
            await onPay(parsed, date, accountId)
            setOpen(false)
          }, setBusy, setError)}>
            {error && <Banner tone="error">{error}</Banner>}
            <div className="form-grid">
              <Field label="Amount"><input value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
              <Field label="Date"><input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></Field>
              <Field label="Account"><select value={accountId} onChange={(event) => setAccountId(event.target.value)}>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></Field>
            </div>
            <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Record'}</Button>
          </form>
        </Modal>
      )}
    </>
  )
}

export type { IncomeRow, ReceivableRow }
