import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { Banner, Button } from '../components/ui'
import { Icon } from '../components/icons'
import { PeriodFields } from '../components/periodFields'
import { hasEnded, isInvestmentRule, monthlyInto, repeatsOn, type RecurringRule } from '../domain/recurring'
import { closingShown, nextClosing, type Closing } from '../domain/closing'
import { guideFor, guidePage, type GuideId } from '../domain/guide'
import { INVESTMENT_KINDS, NAMED_SECTIONS, holdingFigures, likelyIncluded, movedSince, periodTotals, sectionLabel, type HoldingFigures, type Investment, type InvestmentEntry, type InvestmentKind, type InvestmentMovement } from '../domain/investments'
import { currentPeriod, periodName, periodRange, type PeriodMode, type Quarter } from '../domain/launch'
import { formatPaise, parsePaise } from '../domain/money'
import { netWorthPoints, netWorthStart, type NetWorthPoint } from '../domain/netWorth'
import { formatDate, monthLabel, todayIso } from '../lib/format'
import type { Account, CardRow } from '../services/repository'
import * as api from '../services/repository'
import { loadPotData, type PotData } from '../services/potData'
import { loadInvestmentActivity } from '../services/screens'
import type { Pot } from '../domain/pots'
import { Guide, type GuideStart } from './guide'
import { PotsPanel } from './pots'
import { RuleCards } from './recurringPanel'
import { BreakdownPanel } from './analytics'
import { InvestmentSheet } from './investmentSheet'
import { NetWorth } from './netWorth'
import { Counting } from '../components/counting'

/** Financial and calendar quarters cover the same months, so one choice is enough here. */
const FILTERS: { mode: PeriodMode; label: string }[] = [
  { mode: 'month', label: 'Month' },
  { mode: 'financial', label: 'Financial year' },
  { mode: 'financial-quarter', label: 'Quarter' },
  { mode: 'calendar', label: 'Calendar year' },
]

type Holding = { investment: Investment; figures: HoldingFigures }
type Loaded = { stored: boolean; holdings: Holding[]; entries: InvestmentEntry[]; movements: InvestmentMovement[]; accounts: Account[]; netWorth: NetWorthPoint[] | null }
type Sheet = { kind: InvestmentKind; section: string; pot: Pot | null; editing: Holding | null }

/** Null when it cannot be worked out, which must not keep the investments themselves off the screen. */
async function loadNetWorth(investments: Investment[], movements: InvestmentMovement[], accounts: Account[]): Promise<NetWorthPoint[] | null> {
  try {
    const history = await api.listInvestmentHistory()
    if (!history) return null
    return netWorthPoints(await api.netWorthBalances(netWorthStart(investments, history), todayIso()), investments, history, movements, accounts)
  } catch (err) {
    console.error('Working out net worth failed', err)
    return null
  }
}

async function loadAll(): Promise<Loaded> {
  const { investments, accounts, entries, movements } = await loadInvestmentActivity()
  const open = accounts.filter((account) => account.enabled)
  return { stored: investments !== null, entries, movements, accounts: open, netWorth: investments && await loadNetWorth(investments, movements, open), holdings: (investments ?? []).map((investment) => ({ investment, figures: holdingFigures(investment, movements) })) }
}

/** Pots that cannot be read must not keep the investments themselves off the screen. */
async function loadPots(): Promise<PotData | 'failed' | null> {
  try {
    return await loadPotData()
  } catch (err) {
    console.error('Loading savings pots failed', err)
    return 'failed'
  }
}

const sum = (values: bigint[]) => values.reduce((total, value) => total + value, 0n)
const largestFirst = (left: bigint, right: bigint) => (right > left ? 1 : right < left ? -1 : 0)

function percent(part: bigint, whole: bigint): string {
  const tenths = Number((part * 1000n) / whole) / 10
  return `${tenths > 0 ? '+' : ''}${tenths}%`
}

/** Wealth has no month of its own, so it uses one name for the figure on show. */
const WEALTH = 'wealth'
const wealthBasis = (loaded: Loaded) => loaded.holdings.filter((holding) => holding.investment.enabled).map((holding) => [holding.investment.id, formatPaise(holding.figures.value), formatPaise(holding.figures.invested)])

const NET_WORTH = 'net-worth'
const netWorthBasis = (points: NetWorthPoint[]) => points.map((point) => [point.cash, point.investments, point.cards, point.loans].map(formatPaise))

export function Investments({ money, amountsHidden, wealth: shown, onWealth, netWorth, onNetWorth }: { money: (value: string) => string; amountsHidden: boolean; wealth: Closing; onWealth: Dispatch<SetStateAction<Closing>>; netWorth: Closing; onNetWorth: Dispatch<SetStateAction<Closing>> }) {
  const today = todayIso()
  const [data, setData] = useState<Loaded | null>(null)
  /** Null while loading, or while recurring entries cannot be stored yet. */
  const [rules, setRules] = useState<RecurringRule[] | null>(null)
  const [cards, setCards] = useState<CardRow[]>([])
  const [canChoose, setCanChoose] = useState(false)
  /** Null while loading, or while pots cannot be stored yet. */
  const [potData, setPotData] = useState<PotData | 'failed' | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [guide, setGuide] = useState<GuideStart | null>(null)
  const [linking, setLinking] = useState('')
  const [mode, setMode] = useState<PeriodMode>('month')
  const [month, setMonth] = useState(today.slice(0, 7))
  const [year, setYear] = useState(today.slice(0, 4))
  const [quarter, setQuarter] = useState<Quarter>(1)
  const [calculating, setCalculating] = useState(false)
  const newestLoad = useRef(0)

  /** `asked` is true when the person taps Calculate. Any other load can only blank the Wealth and net worth figures. */
  const load = useCallback(async (asked = false) => {
    const turn = ++newestLoad.current
    try {
      const [next, repeating, nextCards, nextPots, choose] = await Promise.all([loadAll(), api.listRecurring().catch(() => null), api.listCards(), loadPots(), api.canChooseFrequency()])
      if (turn !== newestLoad.current) return
      setData(next)
      setCards(nextCards)
      setCanChoose(choose)
      setPotData(nextPots)
      setRules(repeating && repeating.filter(isInvestmentRule))
      onWealth((current) => nextClosing(current, WEALTH, wealthBasis(next), asked))
      const points = next.netWorth
      if (points) onNetWorth((current) => nextClosing(current, NET_WORTH, netWorthBasis(points), asked))
      setError('')
    } catch (err) {
      console.error('Loading investments failed', err)
      if (turn === newestLoad.current) setError('Your investments could not be loaded. Check your connection and try again.')
    }
  }, [onWealth, onNetWorth])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 6000)
    return () => window.clearTimeout(timer)
  }, [notice])
  const calculate = async () => {
    setCalculating(true)
    await load(true)
    setCalculating(false)
  }
  const closeSheet = useCallback(() => setSheet(null), [])
  const closeGuide = useCallback(() => setGuide(null), [])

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
  const intoHolding = (holding: Holding) => monthlyInto(holding.investment, rules ?? [], today)
  const loose = (rules ?? []).filter((rule) => !rule.investmentId)
  const monthly = sum(held.map((holding) => parsePaise(intoHolding(holding) || '0')))
  const next = held.filter((holding) => holding.investment.maturesOn >= today).sort((left, right) => left.investment.maturesOn.localeCompare(right.investment.maturesOn))[0]
  const showsWealth = closingShown(shown, WEALTH)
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

  /** How a linked entry bears on its holding's value. Null when it cannot change it, such as a dividend or an unpaid entry. */
  const effect = (entry: InvestmentEntry): { counts: boolean; canChange: boolean } | null => {
    const holding = data?.holdings.find((item) => item.investment.id === entry.investmentId)
    const moved = (data?.movements ?? []).filter((movement) => movement.entryId === entry.id)
    if (!holding || !moved.length) return null
    return { counts: moved.some((movement) => movedSince(holding.investment, movement)), canChange: moved.some((movement) => movedSince(holding.investment, { ...movement, included: false })) }
  }

  const link = async (entry: InvestmentEntry, investmentId: string, included?: boolean) => {
    const holding = data?.holdings.find((item) => item.investment.id === investmentId)?.investment
    setLinking(entry.id)
    let failure = ''
    try {
      await api.linkEntry(entry.table, entry.id, investmentId || null, included ?? Boolean(holding && likelyIncluded(holding, { day: entry.date, amount: entry.amount, paysIn: entry.kind === 'paid-in' })))
    } catch (err) {
      console.error('Linking an investment entry failed', err)
      failure = 'That entry could not be linked. Please try again.'
    }
    await load()
    if (failure) setError(failure)
    setLinking('')
  }

  const effectNote = (entry: InvestmentEntry) => {
    const state = effect(entry)
    if (!state) return null
    return <span className="invest-effect">{state.counts ? (entry.kind === 'withdrawn' ? 'Taken off its value' : 'Added to its value') : 'Already in its value'}{state.canChange && <> <button type="button" className="text-btn" aria-label={`Change how ${entry.type} on ${formatDate(entry.date)} counts`} disabled={linking !== ''} onClick={() => void link(entry, entry.investmentId!, state.counts)}>Change</button></>}</span>
  }

  const pots = potData === 'failed' ? null : potData
  const together = (pots?.accounts ?? []).filter((account) => account.enabled && account.joint)
  const potOf = (id: string) => pots?.book.pots.find((pot) => pot.id === pots.book.links.get(id))?.name ?? ''
  const add = (kind: InvestmentKind, section = '', pot: Pot | null = null) => setSheet({ kind, section, pot, editing: null })
  const about = (id: GuideId) => setGuide({ view: 'page', id })
  const start = (id: GuideId, pot: Pot | null) => {
    const adds = guidePage(id).adds
    setGuide(null)
    if (adds) add(adds.kind, adds.section, pot)
  }
  const card = (holding: Holding) => <HoldingCard key={holding.investment.id} holding={holding} pot={potOf(holding.investment.id)} rules={(rules ?? []).filter((rule) => rule.investmentId === holding.investment.id && rule.kind === 'expense' && rule.enabled && !hasEnded(rule, today))} monthly={intoHolding(holding)} today={today} paise={paise} money={money} gain={gain} onGuide={about} onEdit={() => setSheet({ kind: holding.investment.kind, section: holding.investment.section, pot: null, editing: holding })} />

  return (
    <section className="investments">
      <header className="page-head">
        <div><h1>Investing in tomorrow</h1><p>What you hold, what it is worth, and what you add to it.</p></div>
        <div className="page-head-actions"><Button tone="ghost" onClick={() => setGuide({ view: 'list' })}><Icon name="book" size={18} />Guide</Button>{data?.stored && held.length > 0 && <Button onClick={() => add('fd')}><Icon name="plus" size={18} />Add investment</Button>}</div>
      </header>
      {error && <Banner tone="error">{error} <button type="button" className="text-btn" onClick={() => void load()}>Retry</button></Banner>}
      {!data ? (!error && <div className="skeleton" role="status"><span className="sr-only">Loading your investments…</span><i /><i /></div>) : (
        <>
          {!data.stored && <Banner tone="info">Adding investments isn’t available right now. Investment entries from your ledger still show below.</Banner>}
          {data.stored && <div className={`overview${sections.length ? '' : ' is-single'}`}>
            <article className="balance">
              <span className="balance-label">Wealth</span>
              <div className="balance-figure" role="status">{held.length === 0 || showsWealth
                ? <strong><Counting paise={wealth} show={paise} /></strong>
                : <button type="button" className="calculate" disabled={calculating} onClick={() => void calculate()}><Icon name="calculate" size={22} />{calculating ? 'Calculating…' : 'Calculate'}</button>}</div>
              <p>{held.length === 0 ? 'Add what you hold to see what it is worth in total.' : !showsWealth ? 'Not calculated yet with your latest investments and entries. Tap Calculate to see it.' : `What your ${held.length === 1 ? 'investment is' : `${held.length} investments are`} worth, from the latest values you entered. Bank balances, loans and card dues are not included.`}</p>
              <dl className="balance-parts">
                <div><dt>Invested</dt><dd><Counting paise={invested} show={paise} /></dd></div>
                <div><dt>{showsWealth && wealth < invested ? 'Loss' : 'Gain'} so far</dt><dd>{!showsWealth ? '—' : <><Counting paise={wealth - invested} show={gain} />{invested > 0n && wealth !== invested ? <small> {percent(wealth - invested, invested)}</small> : ''}</>}</dd></div>
                <div><dt>Going in monthly</dt><dd><Counting paise={monthly} show={paise} /></dd></div>
                <div><dt>Next to mature</dt><dd>{next ? <>{formatDate(next.investment.maturesOn)}<small> {next.investment.name}</small></> : '—'}</dd></div>
              </dl>
            </article>
            {sections.length > 0 && <BreakdownPanel title="Where it is" empty="" rows={sections.map((section) => ({ name: section.label, amount: formatPaise(section.value) }))} money={money} />}
          </div>}
          {data.stored && <NetWorth points={data.netWorth} joint={together.length > 0 && pots ? { names: together.map((account) => account.name), balance: sum(together.map((account) => pots.balances.get(account.id) ?? 0n)) } : null} shown={closingShown(netWorth, NET_WORTH)} calculating={calculating} amountsHidden={amountsHidden} money={money} onCalculate={() => void calculate()} />}
          {data.stored && held.length === 0 && (
            <div className="panel invest-start">
              <h2>Which of these do you hold?</h2>
              <p>Pick one to fill in its details. You can add as many as you like.</p>
              <ul>{[...INVESTMENT_KINDS.filter((kind) => kind.id !== 'other').map((kind) => ({ kind: kind.id, section: '', label: kind.label })), ...NAMED_SECTIONS.map((section) => ({ kind: 'other' as const, section, label: section })), { kind: 'other' as const, section: '', label: 'Other investments' }].map(({ kind, section, label }) => <li key={label}><button type="button" onClick={() => add(kind, section)}><Icon name="plus" size={17} />{label}</button></li>)}</ul>
            </div>
          )}
          {data.stored && potData && <PotsPanel data={pots} holdings={data.holdings.map((holding) => ({ investment: holding.investment, value: holding.figures.value }))} rules={rules ?? []} money={money} onGuide={about} onOptions={(pot) => setGuide({ view: 'fit', pot })} onChanged={(message) => { setNotice(message); return load() }} />}
          {sections.length > 0 && (
            <section className="invest-section" aria-label="What you hold">
              <h2>What you hold</h2>
              <div className="invest-cards">{sections.flatMap((section) => section.holdings).map(card)}</div>
            </section>
          )}
          {closed.length > 0 && <details className="invest-section invest-closed"><summary>Closed ({closed.length})</summary><div className="invest-cards">{closed.map(card)}</div></details>}

          {data.stored && loose.length > 0 && <section className="invest-section invest-loose" aria-label="Payments without an investment">
            <h2>Payments without an investment</h2>
            <p>These repeat, but do not say which investment they are for. Edit one to choose it, and it moves into that investment.</p>
            <RuleCards rules={loose} holdings={data.holdings.map((holding) => holding.investment)} withHolding accounts={data.accounts} cards={cards} canChoose={canChoose} money={money} onChanged={() => load()} onError={setError} onInfo={setNotice} />
          </section>}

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
                      <div className="invest-entry-main"><strong>{entry.type}</strong><span>{[formatDate(entry.date), entry.notes].filter(Boolean).join(' · ')}</span>{effectNote(entry)}</div>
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
      {sheet && <InvestmentSheet key={sheet.editing?.investment.id ?? 'new'} kind={sheet.kind} section={sheet.section} pot={sheet.pot} covered={guide !== null} onGuide={about} editing={sheet.editing} linkedCount={(data?.entries ?? []).filter((entry) => entry.investmentId === sheet.editing?.investment.id).length} rules={rules && rules.filter((rule) => rule.investmentId === sheet.editing?.investment.id)} entries={(data?.entries ?? []).filter((entry) => entry.kind === 'paid-in' && !entry.investmentId && entry.settled > 0n)} holdings={(data?.holdings ?? []).map((holding) => holding.investment)} accounts={data?.accounts ?? []} cards={cards} canChoose={canChoose} money={money} onClose={closeSheet} onSaved={(message, problem) => {
        setSheet(null)
        setNotice(problem ? '' : message)
        void load().then(() => { if (problem) setError(message) })
      }} />}
      {guide && <Guide key={guide.view} start={guide} holdings={(data?.holdings ?? []).map((holding) => ({ investment: holding.investment, value: holding.figures.value }))} pots={pots} money={money} onStart={data?.stored && !sheet ? start : null} onClose={closeGuide} />}
    </section>
  )
}

function HoldingCard({ holding, pot, rules, monthly, today, paise, money, gain, onGuide, onEdit }: { holding: Holding; pot: string; rules: RecurringRule[]; monthly: string; today: string; paise: (value: bigint) => string; money: (value: string) => string; gain: (value: bigint) => string; onGuide: (id: GuideId) => void; onEdit: () => void }) {
  const { investment, figures } = holding
  const change = figures.value - figures.invested
  const facts = [
    ['Invested', paise(figures.invested)],
    monthly && ['Monthly', money(monthly)],
    investment.units && ['Quantity', String(Number(investment.units))],
    investment.annualRate && ['Interest', `${Number(investment.annualRate)}%`],
    investment.maturesOn && [investment.maturesOn < today ? 'Matured' : 'Matures', formatDate(investment.maturesOn)],
    investment.maturityAmount && ['At maturity', money(investment.maturityAmount)],
  ].filter(Boolean) as [string, string][]
  const entered = formatDate(investment.valuedOn)
  const about = guideFor(investment)
  return (
    <article className="invest-card">
      <header>
        <div><span>{sectionLabel(investment)}</span><strong>{investment.name}</strong>{investment.institution && <span>{investment.institution}</span>}</div>
        {about && <button type="button" className="edit-icon" aria-label={`About ${sectionLabel(investment)}`} title="About this type" onClick={() => onGuide(about)}><Icon name="info" size={18} /></button>}
        <button type="button" className="edit-icon" aria-label={`Edit ${investment.name}`} title="Edit or update value" onClick={onEdit}><Icon name="edit" size={18} /></button>
      </header>
      <div className="invest-value"><b>{paise(figures.value)}</b>{figures.valued && change !== 0n && <span>{gain(change)}{figures.invested > 0n && ` (${percent(change, figures.invested)})`}</span>}</div>
      <dl>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <p>{figures.valued ? `Value entered as on ${entered}` : 'No value entered, so it counts at the amount invested'}{figures.since !== 0n ? `, ${gain(figures.since)} from entries since${figures.valued ? '' : ` ${entered}`}` : ''}.</p>
      {rules.map((rule) => <p key={rule.id}>{rule.cadence === 'monthly' ? '' : `${money(rule.amount)} `}{rule.cadence === 'monthly' ? repeatsOn(rule) : repeatsOn(rule).replace('Every', 'every')}{rule.endDate ? `, until ${formatDate(rule.endDate)}` : ''}.</p>)}
      {pot && <p>{investment.enabled ? 'Counts towards' : 'Linked to'} your {pot} pot.</p>}
      {investment.notes && <p>{investment.notes}</p>}
    </article>
  )
}
