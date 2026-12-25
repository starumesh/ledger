import { useEffect, useState } from 'react'
import { plainError } from '../services/errors'
import { Banner, Button, Empty, Field, onSubmit } from '../components/ui'
import { formatMoney, parsePositiveAmount } from '../lib/format'
import type { Account, CardRow, StatementRow } from '../services/repository'
import * as api from '../services/repository'

export function Cards({ currency }: { currency: string }) {
  const [cards, setCards] = useState<CardRow[] | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<CardRow | null>(null)
  const [statements, setStatements] = useState<StatementRow[]>([])
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let active = true
    Promise.all([api.listCards(), api.listAccounts()])
      .then(([nextCards, nextAccounts]) => {
        if (!active) return
        setCards(nextCards)
        setAccounts(nextAccounts)
      })
      .catch((err) => active && setError(plainError(err)))
    return () => { active = false }
  }, [refresh])

  useEffect(() => {
    if (!selected) return
    api.listStatements(selected.id).then(setStatements).catch((err) => setError(plainError(err)))
  }, [selected, refresh])

  if (error) return <Banner tone="error">{error}</Banner>
  if (!cards) return <p>Loading cards…</p>
  return (
    <section>
      <p>A purchase on a card is spending that increases what you owe. Paying the statement is cash leaving your account. Ledger does not record that payment as a second expense.</p>
      {cards.length === 0 ? <Empty title="No cards yet" body="Add cards in Settings, then record purchases as expenses paid by that card and statements when the bill arrives." /> : (
        <div className="grid">
          {cards.map((card) => (
            <article className="card" key={card.id}>
              <strong>{card.name}</strong>
              <div className="muted">{card.bank} · bill day {card.billingDay} · due day {card.dueDay}</div>
              <p className="money">{formatMoney(card.outstanding, currency)}</p>
              <div className="muted">Limit {formatMoney(card.creditLimit, currency)} · available {formatMoney(card.availableLimit, currency)}</div>
              <div className="muted">Purchases {formatMoney(card.purchases, currency)} · payments {formatMoney(card.payments, currency)} · open bills {formatMoney(card.statementDues, currency)}</div>
              <Button tone="ghost" onClick={() => setSelected(card)}>Statements</Button>
            </article>
          ))}
        </div>
      )}
      {selected && (
        <div className="panel">
          <h2>{selected.name} statements</h2>
          <StatementForm cardId={selected.id} onSaved={() => setRefresh((value) => value + 1)} />
          {statements.length === 0 ? <p>No statements yet.</p> : statements.map((statement) => (
            <div key={statement.id} className="row">
              <span>Due {statement.dueDate}</span>
              <span>Total {formatMoney(statement.totalDue, currency)}</span>
              <span>Minimum {formatMoney(statement.minimumDue, currency)}</span>
              <span>Paid {formatMoney(statement.amountPaid, currency)}</span>
              <PayStatement accounts={accounts} statement={statement} onSaved={() => setRefresh((value) => value + 1)} />
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function StatementForm({ cardId, onSaved }: { cardId: string; onSaved: () => void }) {
  const [statementDate, setStatementDate] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [totalDue, setTotalDue] = useState('')
  const [minimumDue, setMinimumDue] = useState('0')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <form className="form-grid" onSubmit={onSubmit(async () => {
      const total = parsePositiveAmount(totalDue) ?? (totalDue.trim() === '0' || totalDue.trim() === '0.00' ? '0.00' : null)
      const minimum = parsePositiveAmount(minimumDue) ?? '0.00'
      if (!total || !statementDate || !dueDate) {
        setError('Statement date, due date, and total are required.')
        return
      }
      await api.saveStatement({ cardId, statementDate, dueDate, totalDue: total, minimumDue: minimum })
      setTotalDue('')
      onSaved()
    }, setBusy, setError)}>
      {error && <Banner tone="error">{error}</Banner>}
      <Field label="Statement date"><input type="date" value={statementDate} onChange={(event) => setStatementDate(event.target.value)} /></Field>
      <Field label="Due date"><input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} /></Field>
      <Field label="Total due"><input value={totalDue} onChange={(event) => setTotalDue(event.target.value)} /></Field>
      <Field label="Minimum due"><input value={minimumDue} onChange={(event) => setMinimumDue(event.target.value)} /></Field>
      <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Add statement'}</Button>
    </form>
  )
}

function PayStatement({ accounts, statement, onSaved }: { accounts: Account[]; statement: StatementRow; onSaved: () => void }) {
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState('')
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <form className="row" onSubmit={onSubmit(async () => {
      const parsed = parsePositiveAmount(amount)
      if (!parsed || !date || !accountId) {
        setError('Amount, date, and account are required.')
        return
      }
      await api.payStatement(statement.id, parsed, date, accountId)
      onSaved()
    }, setBusy, setError)}>
      {error && <Banner tone="error">{error}</Banner>}
      <input placeholder="Amount" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
      <select value={accountId} onChange={(event) => setAccountId(event.target.value)}>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select>
      <Button type="submit" disabled={busy}>Pay bill</Button>
    </form>
  )
}
