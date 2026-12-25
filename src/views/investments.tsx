import { useCallback, useEffect, useRef, useState } from 'react'
import { Banner, Button } from '../components/ui'
import { Icon } from '../components/icons'
import { PeriodFields } from '../components/periodFields'
import { INVESTMENT_KINDS, holdingFigures, investmentEntries, periodTotals, sectionLabel, type EntryLinks, type HoldingFigures, type Investment, type InvestmentEntry, type InvestmentKind } from '../domain/investments'
import { currentPeriod, periodName, periodRange, type PeriodMode, type Quarter } from '../domain/launch'
import { formatPaise, parsePaise } from '../domain/money'
import { formatDate, monthLabel, todayIso } from '../lib/format'
import * as api from '../services/repository'
import { BreakdownPanel } from './analytics'
import { InvestmentSheet } from './investmentSheet'

/** Financial and calendar quarters cover the same months, so one choice is enough here. */
const FILTERS: { mode: PeriodMode; label: string }[] = [
  { mode: 'month', label: 'Month' },
  { mode: 'financial', label: 'Financial year' },
  { mode: 'financial-quarter', label: 'Quarter' },
  { mode: 'calendar', label: 'Calendar year' },
]

type Holding = { investment: Investment; figures: HoldingFigures }
type Loaded = { stored: boolean; holdings: Holding[]; entries: InvestmentEntry[] }
type Sheet = { kind: InvestmentKind; editing: Holding | null }

const NO_LINKS: EntryLinks = { expenses: new Map(), income: new Map() }

async function loadAll(): Promise<Loaded> {
  const [investments, expenses, income, payments] = await Promise.all([api.listInvestments(), api.listExpenses(), api.listIncome(), api.listExpensePayments()])
  const { entries, movements } = investmentEntries(expenses, income, payments, investments ? await api.listInvestmentLinks() : NO_LINKS)
  return { stored: investments !== null, entries, holdings: (investments ?? []).map((investment) => ({ investment, figures: holdingFigures(investment, movements) })) }
}

const sum = (values: bigint[]) => values.reduce((total, value) => total + value, 0n)
const largestFirst = (left: bigint, right: bigint) => (right > left ? 1 : right < left ? -1 : 0)

function percent(part: bigint, whole: bigint): string {
  const tenths = Number((part * 1000n) / whole) / 10
  return `${tenths > 0 ? '+' : ''}${tenths}%`
}

export function Investments({ money }: { money: (value: string) => string }) {
  const today = todayIso()
  const [data, setData] = useState<Loaded | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [linking, setLinking] = useState('')
  const [mode, setMode] = useState<PeriodMode>('month')
  const [month, setMonth] = useState(today.slice(0, 7))
  const [year, setYear] = useState(today.slice(0, 4))
  const [quarter, setQuarter] = useState<Quarter>(1)
  const newestLoad = useRef(0)

  const load = useCallback(async () => {
    const turn = ++newestLoad.current
    try {
      const next = await loadAll()
      if (turn !== newestLoad.current) return
      setData(next)
      setError('')
    } catch (err) {
      console.error('Loading investments failed', err)
      if (turn === newestLoad.current) setError('Your investments could not be loaded. Check your connection and try again.')
    }
  }, [])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 6000)
    return () => window.clearTimeout(timer)
  }, [notice])
  const closeSheet = useCallback(() => setSheet(null), [])

  const chooseMode = (next: PeriodMode) => {
    const current = currentPeriod(next, today)
    setMode(next)
    setMonth(today.slice(0, 7))
    setYear(String(current.year))
    setQuarter(current.quarter)
  }

  const paise = (value: bigint) => money(formatPaise(value))
  const gain = (value: bigint) => `${value > 0n ? '+' : ''}${paise(value)}`
  const held = (data?.holdings ?? []).filter((holding) => holding.investment.enabled)
  const closed = (data?.holdings ?? []).filter((holding) => !holding.investment.enabled)
  const wealth = sum(held.map((holding) => holding.figures.value))
  const invested = sum(held.map((holding) => holding.figures.invested))
  const monthly = sum(held.map((holding) => holding.investment.monthlyAmount ? parsePaise(holding.investment.monthlyAmount) : 0n))
  const next = held.filter((holding) => holding.investment.maturesOn >= today).sort((left, right) => left.investment.maturesOn.localeCompare(right.investment.maturesOn))[0]
  const labels = [...new Set(held.map((holding) => sectionLabel(holding.investment)))]
  const sections = labels
    .map((label) => {
      const holdings = held.filter((holding) => sectionLabel(holding.investment) === label).sort((left, right) => largestFirst(left.figures.value, right.figures.value))
      return { label, holdings, value: sum(holdings.map((holding) => holding.figures.value)) }
    })
    .sort((left, right) => largestFirst(left.value, right.value))

  const validYear = /^\d{4}$/.test(year)
  const range = mode === 'month' || validYear ? periodRange(mode, Number(year), quarter, month) : null
  const entries = range ? (data?.entries ?? []).filter((entry) => entry.date >= range.start && entry.date <= range.end) : []
  const totals = periodTotals(entries)
  const period = !range ? '' : mode === 'month' ? monthLabel(range.start) : periodName(mode, Number(year), quarter)
  const unlinked = entries.filter((entry) => entry.kind !== 'return' && !entry.investmentId).length

  const link = async (entry: InvestmentEntry, investmentId: string) => {
    setLinking(entry.id)
    let failure = ''
    try {
      await api.linkEntry(entry.table, entry.id, investmentId || null)
    } catch (err) {
      console.error('Linking an investment entry failed', err)
      failure = 'That entry could not be linked. Please try again.'
    }
    await load()
    if (failure) setError(failure)
    setLinking('')
  }

  const add = (kind: InvestmentKind) => setSheet({ kind, editing: null })
  const card = (holding: Holding) => <HoldingCard key={holding.investment.id} holding={holding} today={today} paise={paise} money={money} gain={gain} onEdit={() => setSheet({ kind: holding.investment.kind, editing: holding })} />

  return (
    <section className="investments">
      <header className="page-head">
        <div><h1>Investments</h1><p>What you hold, what it is worth, and what you add to it.</p></div>
        {data?.stored && held.length > 0 && <div className="page-head-actions"><Button onClick={() => add('fd')}><Icon name="plus" size={18} />Add investment</Button></div>}
      </header>
      {error && <Banner tone="error">{error} <button type="button" className="text-btn" onClick={() => void load()}>Retry</button></Banner>}
      {!data ? (!error && <div className="skeleton" role="status"><span className="sr-only">Loading your investments…</span><i /><i /></div>) : (
        <>
          {!data.stored && <Banner tone="info">Adding investments isn’t available right now. Investment entries from your ledger still show below.</Banner>}
          {data.stored && <div className={`overview${sections.length ? '' : ' is-single'}`}>
            <article className="balance">
              <span className="balance-label">Wealth</span>
              <div className="balance-figure"><strong>{paise(wealth)}</strong></div>
              <p>{held.length === 0 ? 'Add what you hold to see what it is worth in total.' : `What your ${held.length === 1 ? 'investment is' : `${held.length} investments are`} worth, from the latest values you entered. Bank balances, loans and card dues are not included.`}</p>
              <dl className="balance-parts">
                <div><dt>Invested</dt><dd>{paise(invested)}</dd></div>
                <div><dt>{wealth < invested ? 'Loss' : 'Gain'} so far</dt><dd>{gain(wealth - invested)}{invested > 0n && wealth !== invested ? <small> {percent(wealth - invested, invested)}</small> : ''}</dd></div>
                <div><dt>Going in monthly</dt><dd>{paise(monthly)}</dd></div>
                <div><dt>Next to mature</dt><dd>{next ? <>{formatDate(next.investment.maturesOn)}<small> {next.investment.name}</small></> : '—'}</dd></div>
              </dl>
            </article>
            {sections.length > 0 && <BreakdownPanel title="Where it is" empty="" rows={sections.map((section) => ({ name: section.label, amount: formatPaise(section.value) }))} money={money} />}
          </div>}
          {data.stored && held.length === 0 && (
            <div className="panel invest-start">
              <h2>Which of these do you hold?</h2>
              <p>Pick one to fill in its details. You can add as many as you like.</p>
              <ul>{INVESTMENT_KINDS.map((kind) => <li key={kind.id}><button type="button" onClick={() => add(kind.id)}><Icon name="plus" size={17} />{kind.label}</button></li>)}</ul>
            </div>
          )}
          {sections.length > 0 && (
            <section className="invest-section" aria-label="What you hold">
              <h2>What you hold</h2>
              <div className="invest-cards">{sections.flatMap((section) => section.holdings).map(card)}</div>
            </section>
          )}
          {closed.length > 0 && <details className="invest-section invest-closed"><summary>Closed ({closed.length})</summary><div className="invest-cards">{closed.map(card)}</div></details>}

          <section className="activity invest-activity" aria-label="Investment entries">
            <header className="activity-head">
              <h2>From your ledger</h2>
              <div className="page-head-actions">
                <select className="control" aria-label="Period" value={mode} onChange={(event) => chooseMode(event.target.value as PeriodMode)}>{FILTERS.map((item) => <option key={item.mode} value={item.mode}>{item.label}</option>)}</select>
                <PeriodFields mode={mode} month={month} year={year} quarter={quarter} nameMonths onMonth={setMonth} onYear={setYear} onQuarter={setQuarter} />
              </div>
            </header>
            {!range ? <div className="empty"><p>Enter a year, such as {today.slice(0, 4)}.</p></div> : (
              <>
                <dl className="stat-row">
                  <div><dt>Invested</dt><dd>{paise(totals.paidIn)}</dd></div>
                  <div><dt>Still to pay</dt><dd>{paise(totals.pending)}</dd></div>
                  <div><dt>Dividends and interest</dt><dd>{paise(totals.returns)}</dd></div>
                  <div><dt>Withdrawn</dt><dd>{paise(totals.withdrawn)}</dd></div>
                </dl>
                {data.stored && unlinked > 0 && <p className="invest-unlinked">{unlinked === 1 ? '1 entry is' : `${unlinked} entries are`} not linked to an investment, so {unlinked === 1 ? 'it does' : 'they do'} not change your Wealth.{held.length > 0 ? ` Choose the investment for ${unlinked === 1 ? 'it' : 'each one'} below.` : ' Add the investment first, then link them here.'}</p>}
                {entries.length === 0
                  ? <div className="empty"><span className="kind-icon"><Icon name="growth" /></span><h3>No investment entries for {period}</h3><p>Add one in the <a href="#/ledger">Ledger</a> with a type such as Mutual fund / SIP or Dividend.</p></div>
                  : <ul className="invest-entries">{entries.map((entry) => (
                    <li key={`${entry.table}-${entry.id}`}>
                      <span className="kind-icon"><Icon name={entry.kind === 'paid-in' ? 'growth' : 'income'} size={18} /></span>
                      <div className="invest-entry-main"><strong>{entry.type}</strong><span>{[formatDate(entry.date), entry.notes].filter(Boolean).join(' · ')}</span></div>
                      {data.stored && data.holdings.length > 0 ? <select className="control" aria-label={`Investment for ${entry.type} on ${formatDate(entry.date)}`} value={entry.investmentId ?? ''} disabled={linking !== ''} onChange={(event) => void link(entry, event.target.value)}>
                        <option value="">Not linked</option>
                        {data.holdings.filter((holding) => holding.investment.enabled || holding.investment.id === entry.investmentId).map(({ investment }) => <option key={investment.id} value={investment.id}>{investment.name}</option>)}
                      </select> : <span />}
                      <span className={`status status-${entry.status}`}>{entry.status}</span>
                      <b className={entry.kind === 'paid-in' ? '' : 'amount-pos'}>{entry.kind === 'paid-in' ? '' : '+'}{money(entry.amount)}</b>
                    </li>
                  ))}</ul>}
              </>
            )}
          </section>
        </>
      )}
      {notice && <div className="settings-message" role="status"><Banner tone="ok">{notice}</Banner><button type="button" className="edit-icon" aria-label="Dismiss" onClick={() => setNotice('')}><Icon name="close" size={18} /></button></div>}
      {sheet && <InvestmentSheet key={sheet.editing?.investment.id ?? 'new'} kind={sheet.kind} editing={sheet.editing} linkedCount={(data?.entries ?? []).filter((entry) => entry.investmentId === sheet.editing?.investment.id).length} money={money} onClose={closeSheet} onSaved={(message) => { setSheet(null); setNotice(message); void load() }} />}
    </section>
  )
}

function HoldingCard({ holding, today, paise, money, gain, onEdit }: { holding: Holding; today: string; paise: (value: bigint) => string; money: (value: string) => string; gain: (value: bigint) => string; onEdit: () => void }) {
  const { investment, figures } = holding
  const change = figures.value - figures.invested
  const facts = [
    ['Invested', paise(figures.invested)],
    investment.monthlyAmount && ['Monthly', money(investment.monthlyAmount)],
    investment.units && ['Quantity', String(Number(investment.units))],
    investment.annualRate && ['Interest', `${Number(investment.annualRate)}%`],
    investment.maturesOn && [investment.maturesOn < today ? 'Matured' : 'Matures', formatDate(investment.maturesOn)],
    investment.maturityAmount && ['At maturity', money(investment.maturityAmount)],
  ].filter(Boolean) as [string, string][]
  const entered = formatDate(investment.valuedOn)
  return (
    <article className="invest-card">
      <header>
        <div><span>{sectionLabel(investment)}</span><strong>{investment.name}</strong>{investment.institution && <span>{investment.institution}</span>}</div>
        <button type="button" className="edit-icon" aria-label={`Edit ${investment.name}`} title="Edit or update value" onClick={onEdit}><Icon name="edit" size={18} /></button>
      </header>
      <div className="invest-value"><b>{paise(figures.value)}</b>{figures.valued && change !== 0n && <span>{gain(change)}{figures.invested > 0n && ` (${percent(change, figures.invested)})`}</span>}</div>
      <dl>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <p>{figures.valued ? `Value entered as on ${entered}` : 'No value entered, so it counts at the amount invested'}{figures.since !== 0n ? `, ${gain(figures.since)} from entries since${figures.valued ? '' : ` ${entered}`}` : ''}.</p>
      {investment.notes && <p>{investment.notes}</p>}
    </article>
  )
}
