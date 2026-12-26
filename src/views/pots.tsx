import { useCallback, useState } from 'react'
import { Banner, Button } from '../components/ui'
import { Icon } from '../components/icons'
import { formatPaise, parsePaise } from '../domain/money'
import { accountUse, kindName, potFigures, potPace, shortAccounts, unlockWarning, type Pot, type PotFigures, type PotHolding, type PotMove } from '../domain/pots'
import { repeatsOn, type RecurringRule } from '../domain/recurring'
import { formatDate, monthLabel, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import type { PotData } from '../services/potData'
import type { Account } from '../services/repository'
import * as api from '../services/repository'
import { LinkSheet, PotSheet, SetAsideSheet, TakeOutSheet } from './potSheets'

type Money = (value: string) => string
const HISTORY_SHOWN = 8

/** Accounts that hold less than what is set aside from them, with the pots that can give some back. */
export function PotShortfalls({ data, holdings, accounts, busy, money, onReduce }: {
  data: PotData; holdings: PotHolding[]; accounts: Account[]; busy: boolean; money: Money; onReduce: (pot: Pot, accountId: string, amount: string) => void
}) {
  return <>{shortAccounts(data.balances, data.book).map((use) => {
    const name = accounts.find((account) => account.id === use.accountId)?.name ?? 'An account'
    const pots = data.book.pots.flatMap((pot) => {
      const held = potFigures(pot, data.book, holdings).accounts.find((item) => item.accountId === use.accountId)?.amount
      return held ? [{ pot, held, take: held < use.short ? held : use.short }] : []
    })
    return (
      <section key={use.accountId} className="pot-short" role="alert" aria-label={`${name} is short`}>
        <h3>{name} is short by {money(formatPaise(use.short))}</h3>
        <p>It holds {money(formatPaise(use.balance))}, but {money(formatPaise(use.setAside))} is set aside from it. Which pot should give some back?</p>
        <ul>{pots.map(({ pot, held, take }) => (
          <li key={pot.id}><Icon name={pot.icon} size={18} /><span>{pot.name}<small>{money(formatPaise(held))} from {name}</small></span>
            <Button tone="ghost" disabled={busy} onClick={() => onReduce(pot, use.accountId, formatPaise(take))}>Reduce by {money(formatPaise(take))}<span className="sr-only"> from {pot.name}</span></Button></li>
        ))}</ul>
      </section>
    )
  })}</>
}

type Sheet = { kind: 'edit'; pot: Pot | null } | { kind: 'in' | 'out' | 'link'; pot: Pot }

/** The pots on the Investments screen. `data` is null when they could not be loaded. */
export function PotsPanel({ data, holdings, rules, accounts, money, onChanged }: { data: PotData | null; holdings: PotHolding[]; rules: RecurringRule[]; accounts: Account[]; money: Money; onChanged: (message: string) => Promise<void> }) {
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const close = useCallback(() => setSheet(null), [])
  if (!data) return <section className="invest-section pots" aria-label="Savings pots"><h2>Savings pots</h2><Banner tone="error">Your pots could not be loaded. Reload the page to try again.</Banner></section>

  const active = accounts.filter((account) => account.enabled)
  const accountName = (id: string) => accounts.find((account) => account.id === id)?.name ?? 'an account'
  const figuresOf = (pot: Pot) => potFigures(pot, data.book, holdings)
  const open = data.book.pots.filter((pot) => pot.status !== 'closed')
  const closed = data.book.pots.filter((pot) => pot.status === 'closed')
  const uses = active.map((account) => ({ account, use: accountUse(account.id, data.balances, data.book) }))
  const saved = (message: string) => { setSheet(null); setError(''); void onChanged(message) }
  const change = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true)
    setError('')
    try {
      await action()
      await onChanged(message)
    } catch (err) {
      setError(plainError(err, 'This could not be saved. Check your connection and try again.'))
    }
    setBusy(false)
  }
  const card = (pot: Pot) => <PotCard key={pot.id} pot={pot} figures={figuresOf(pot)} data={data} rules={rules} accountName={accountName} money={money} busy={busy} onOpen={(kind) => setSheet({ kind, pot })} onChange={change} />

  return (
    <section className="invest-section pots" aria-label="Savings pots">
      <header><h2>Savings pots</h2>{open.length > 0 && <Button tone="ghost" onClick={() => setSheet({ kind: 'edit', pot: null })}><Icon name="plus" size={18} />Add pot</Button>}</header>
      {error && <Banner tone="error">{error}</Banner>}
      <PotShortfalls data={data} holdings={holdings} accounts={accounts} busy={busy} money={money} onReduce={(pot, accountId, amount) => void change(() => api.takeFromPot(pot.id, accountId, amount, { reduced: true }), `${pot.name} reduced by ${money(amount)}.`)} />
      {open.length === 0
        ? <div className="panel pot-start"><span className="kind-icon"><Icon name="target" size={18} /></span><div><strong>Save for something you want</strong><p>Set aside money you already have, or link an investment such as an FD or SIP. Your balances and Wealth stay the same.</p></div><Button onClick={() => setSheet({ kind: 'edit', pot: null })}><Icon name="plus" size={18} />Add pot</Button></div>
        : <>
          {uses.length > 0 && <dl className="pot-free">{uses.map(({ account, use }) => <div key={account.id}><dt>{account.name}</dt><dd>{money(formatPaise(use.free))} <small>free to spend{use.setAside > 0n ? ` of ${money(formatPaise(use.balance))}` : ''}</small></dd></div>)}</dl>}
          <div className="invest-cards">{open.map(card)}</div>
        </>}
      {closed.length > 0 && <details className="invest-closed pot-closed"><summary>Closed pots ({closed.length})</summary><div className="invest-cards">{closed.map(card)}</div></details>}
      {sheet?.kind === 'edit' && <PotSheet pot={sheet.pot} saved={sheet.pot ? figuresOf(sheet.pot).saved : 0n} accounts={active} onClose={close} onSaved={saved} />}
      {sheet?.kind === 'in' && <SetAsideSheet pot={sheet.pot} data={data} accounts={active} money={money} onClose={close} onSaved={saved} />}
      {sheet?.kind === 'out' && <TakeOutSheet pot={sheet.pot} figures={figuresOf(sheet.pot)} others={open.filter((item) => item.id !== sheet.pot.id)} accountName={accountName} money={money} onClose={close} onSaved={saved} />}
      {sheet?.kind === 'link' && <LinkSheet pot={sheet.pot} data={data} holdings={holdings} money={money} onClose={close} onSaved={saved} />}
    </section>
  )
}

function PotCard({ pot, figures, data, rules, accountName, money, busy, onOpen, onChange }: {
  pot: Pot; figures: PotFigures; data: PotData; rules: RecurringRule[]; accountName: (id: string) => string; money: Money; busy: boolean
  onOpen: (kind: 'edit' | 'in' | 'out' | 'link') => void; onChange: (action: () => Promise<unknown>, message: string) => Promise<void>
}) {
  const [asking, setAsking] = useState<'close' | 'delete' | null>(null)
  const paise = (value: bigint) => money(formatPaise(value))
  const pace = potPace(pot, figures, data.book, rules, todayIso())
  const history = data.book.moves.filter((move) => move.potId === pot.id)
  const isClosed = pot.status === 'closed'
  const deciding = pot.status === 'saving' && figures.reached && !pot.keepSaving
  const by = pot.targetDate && formatDate(pot.targetDate)
  const remove = () => void onChange(() => api.deletePot(pot.id), `${pot.name} deleted.`)
  const state = isClosed ? `Closed on ${formatDate(pot.endedOn)}` : pot.status === 'achieved' ? `Achieved on ${formatDate(pot.endedOn)}` : by ? `By ${by}` : 'No target date'

  return (
    <article className="invest-card pot-card">
      <header>
        <span className="kind-icon"><Icon name={pot.icon} size={18} /></span>
        <div><strong>{pot.name}</strong><span>{state}</span></div>
        {!isClosed && <button type="button" className="edit-icon" aria-label={`Edit ${pot.name}`} title="Edit pot" onClick={() => onOpen('edit')}><Icon name="edit" size={18} /></button>}
      </header>
      {isClosed ? <p>The target was {money(pot.target)}.</p> : <>
        <div className="invest-value"><b>{paise(figures.saved)}</b><span>of {paise(figures.target)}</span></div>
        <div className="pot-bar" role="progressbar" aria-label={`${pot.name} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={figures.percent}><i style={{ width: `${figures.percent}%` }} /></div>
        <p className="pot-left"><span>{figures.percent}% saved</span><span>{figures.reached ? 'Target reached' : `${paise(figures.left)} left`}</span></p>
        {pace && <p className={`pot-pace is-${pace.state}`}>{pace.state === 'late'
          ? <><b>Target date passed</b> {paise(pace.perMonth)} is still to save. Change the date to get a new monthly figure.</>
          : <><b>{pace.state === 'on-track' ? 'On track' : 'Behind'}</b> Save {paise(pace.perMonth)} a month to reach it by {by}.</>}</p>}
        {deciding && <div className="pot-reached" role="status">
          <strong>You have reached your target. What next?</strong>
          <div><Button disabled={busy} onClick={() => void onChange(() => api.setPotStatus(pot.id, 'achieved', false), `${pot.name} marked as achieved.`)}>Mark as achieved</Button>
            <Button tone="ghost" disabled={busy} onClick={() => onOpen('edit')}>Raise the target</Button>
            <Button tone="ghost" disabled={busy} onClick={() => void onChange(() => api.setPotStatus(pot.id, 'saving', true), `You can keep saving in ${pot.name}.`)}>Keep saving</Button></div>
        </div>}
        {(figures.accounts.length > 0 || figures.holdings.length > 0) && <ul className="pot-parts">
          {figures.accounts.map((item) => <li key={item.accountId}><span>{accountName(item.accountId)}</span><b>{paise(item.amount)}</b></li>)}
          {figures.holdings.map(({ investment, value }) => {
            const warning = unlockWarning(investment, pot.status === 'saving' ? pot.targetDate : '')
            return <li key={investment.id}><span>{investment.name}<small>{kindName(investment)}</small>
              {!investment.enabled && <small className="pot-warning">Closed, so it no longer counts. Set the money aside from the account it went to.</small>}
              {warning === 'too-late' && <small className="pot-warning">Unlocks on {formatDate(investment.maturesOn)}, after your target date. The money may not be ready in time.</small>}
              {warning === 'unknown' && <small>Add its maturity date to check that it unlocks in time.</small>}
            </span><b>{investment.enabled ? paise(value) : '—'}</b></li>
          })}
        </ul>}
        {pot.monthlyAmount && pot.status === 'saving' && <p>{money(pot.monthlyAmount)} {repeatsOn({ cadence: 'monthly', dayOfMonth: pot.monthlyDay, startDate: pot.monthlyFrom }).replace('Every', 'every')}{pot.monthlyAccountId ? ` from ${accountName(pot.monthlyAccountId)}` : ''}, once you confirm it.</p>}
      </>}
      <div className="pot-actions">
        {pot.status === 'saving' && <><button type="button" className="text-btn" onClick={() => onOpen('in')}>Set aside</button><button type="button" className="text-btn" onClick={() => onOpen('link')}>Link investments</button></>}
        {!isClosed && figures.accounts.length > 0 && <button type="button" className="text-btn" onClick={() => onOpen('out')}>Take out or move</button>}
        {pot.status === 'achieved' && <button type="button" className="text-btn" disabled={busy} onClick={() => void onChange(() => api.setPotStatus(pot.id, 'saving', true), `You can keep saving in ${pot.name}.`)}>Save more</button>}
        <button type="button" className="text-btn" aria-label={`${isClosed ? 'Delete' : 'Close'} ${pot.name}`} onClick={() => setAsking(isClosed ? 'delete' : 'close')}>{isClosed ? 'Delete' : 'Close'}</button>
      </div>
      {asking && <div className="pot-ask" role="status"><span>{asking === 'close' ? `Close ${pot.name}? Its money becomes free to spend, and its investments stay as they are.` : `Delete ${pot.name} and its history?`}</span>
        <button type="button" className="delete-confirm" disabled={busy} onClick={() => { setAsking(null); if (asking === 'close') void onChange(() => api.closePot(pot.id), `${pot.name} closed. Its money is free to spend.`); else remove() }}>Yes, {asking}</button>
        <button type="button" className="text-btn" onClick={() => setAsking(null)}>Keep it</button></div>}
      {history.length > 0 && <History moves={history} pots={data.book.pots} accountName={accountName} money={money} />}
    </article>
  )
}

function History({ moves, pots, accountName, money }: { moves: PotMove[]; pots: Pot[]; accountName: (id: string) => string; money: Money }) {
  const [all, setAll] = useState(false)
  const text = (move: PotMove) => {
    const account = move.accountId ? accountName(move.accountId) : ''
    const other = pots.find((pot) => pot.id === move.otherPotId)?.name ?? 'a deleted pot'
    switch (move.kind) {
      case 'in': return `Set aside from ${account}${move.month ? ` for ${monthLabel(move.month)}` : ''}`
      case 'out': return `Taken out, free in ${account}`
      case 'reduced': return `Reduced because ${account} was short`
      case 'moved': return `Moved ${parsePaise(move.amount) > 0n ? 'from' : 'to'} ${other}, in ${account}`
      case 'skipped': return `Skipped ${monthLabel(move.month)}`
      case 'linked': return `Linked ${move.investmentName}`
      case 'unlinked': return `${move.investmentName} no longer linked`
    }
  }
  const moved = (move: PotMove) => {
    const amount = parsePaise(move.amount)
    return amount === 0n ? '' : `${amount > 0n ? '+' : '−'}${money(formatPaise(amount < 0n ? -amount : amount))}`
  }
  return (
    <details className="pot-history"><summary>History</summary>
      <ul>{(all ? moves : moves.slice(0, HISTORY_SHOWN)).map((move) => <li key={move.id}><span>{text(move)}<small>{formatDate(move.on)}</small></span><b>{moved(move)}</b></li>)}</ul>
      {!all && moves.length > HISTORY_SHOWN && <button type="button" className="text-btn" onClick={() => setAll(true)}>Show all {moves.length}</button>}
    </details>
  )
}
