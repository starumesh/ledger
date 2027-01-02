import { useEffect, useState } from 'react'
import { Counting } from '../components/counting'
import { MonthChart, type ChartBar } from '../components/monthChart'
import { Banner, Empty } from '../components/ui'
import { accountFigures, cardFigures, categoriesOf, entriesOf, itemsOf, loanFigures, monthsOf, personFigures, type ItemData, type ItemEntry, type ItemKind } from '../domain/itemInsights'
import { withDigits } from '../domain/lastFour'
import { formatPaise } from '../domain/money'
import { formatDate, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import { loadItemInsights } from '../services/screens'
import { BreakdownPanel } from './analytics'

export const ITEM_KINDS: { kind: ItemKind; label: string }[] = [
  { kind: 'accounts', label: 'Accounts' },
  { kind: 'cards', label: 'Cards' },
  { kind: 'people', label: 'People' },
  { kind: 'loans', label: 'Loans' },
]

const WORDS: Record<ItemKind, { all: string; empty: string; body: string; chart: string; bars: [ChartBar, ChartBar] }> = {
  accounts: { all: 'All accounts', empty: 'No accounts yet', body: 'Accounts you add in Settings show here.', chart: 'Money in and spent by month', bars: [{ colour: 'income', label: 'Money in', tip: 'in' }, { colour: 'expense', label: 'Spent', tip: 'spent' }] },
  cards: { all: 'All cards', empty: 'No cards yet', body: 'Cards you add in Settings show here.', chart: 'Purchases and bill payments by month', bars: [{ colour: 'expense', label: 'Purchases', tip: 'bought' }, { colour: 'income', label: 'Bill payments', tip: 'paid' }] },
  people: { all: 'Everyone', empty: 'Nobody in this period', body: 'People and vendors show here once an entry names them, or you lend them money.', chart: 'Spent and lent by month', bars: [{ colour: 'expense', label: 'Spent', tip: 'spent' }, { colour: 'income', label: 'Lent', tip: 'lent' }] },
  loans: { all: 'All loans', empty: 'No loans yet', body: 'Loans you add in Settings show here.', chart: 'Principal and interest paid by month', bars: [{ colour: 'income', label: 'Principal', tip: 'principal' }, { colour: 'expense', label: 'Interest', tip: 'interest' }] },
}

/** How many show before the rest are asked for. */
const FIRST_ITEMS = 8
const FIRST_ENTRIES = 25
const FIRST_CATEGORIES = 8

type Figure = { label: string; amount: bigint | null } | { label: string; count: number }

/** The pages of Insights for accounts, cards, people and loans. One or several can be picked, and none picked shows all. */
export function ItemInsights({ kind, start, end, picked, onPicked, chart, money, amountsHidden }: { kind: ItemKind; start: string; end: string; picked: string[]; onPicked: (picked: string[]) => void; chart: boolean; money: (value: string) => string; amountsHidden: boolean }) {
  /** Undefined while loading, and null while the database cannot answer it yet. */
  const [data, setData] = useState<ItemData | null>()
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    setError('')
    loadItemInsights(start, end)
      .then((next) => { if (active) setData(next) })
      .catch((err) => { if (active) setError(plainError(err)) })
    return () => { active = false }
  }, [start, end])

  if (error) return <Banner tone="error">{error}</Banner>
  if (data === undefined) return <div className="skeleton" role="status"><span className="sr-only">Loading insights…</span><i /><i /></div>
  if (data === null) return <div className="panel"><Empty title="Not available yet" body="This part of Insights is still being set up. Please try again later. Overall works as before." /></div>
  const words = WORDS[kind]
  if (itemsOf(kind, data, picked).length === 0) return <div className="panel"><Empty title={words.empty} body={words.body} /></div>
  // The key puts the shortened lists back when another page opens.
  return <Page key={kind} {...{ kind, data, start, end, picked, onPicked, chart, money, amountsHidden }} />
}

function Page({ kind, data, start, end, picked, onPicked, chart, money, amountsHidden }: { kind: ItemKind; data: ItemData; start: string; end: string; picked: string[]; onPicked: (picked: string[]) => void; chart: boolean; money: (value: string) => string; amountsHidden: boolean }) {
  const [allItems, setAllItems] = useState(false)
  const [entryCount, setEntryCount] = useState(FIRST_ENTRIES)
  const show = (paise: bigint) => money(formatPaise(paise))
  const words = WORDS[kind]
  const items = itemsOf(kind, data, picked)
  const listed = allItems ? items : items.filter((item, i) => i < FIRST_ITEMS || picked.includes(item.id))
  const [main, minor] = figuresOf(kind, data, picked)
  const months = monthsOf(kind, data, picked, start, end)
  const entries = entriesOf(kind, data, picked)
  const together = data.accounts.filter((account) => account.joint && (picked.length ? picked.includes(account.id) : account.enabled))
  const sharedCards = data.cards.filter((card) => card.joint && (picked.length ? picked.includes(card.id) : card.enabled))
  const chosen = items.filter((item) => picked.includes(item.id)).map((item) => item.name)

  return (
    <>
      <div className="item-picker" role="group" aria-label={`${words.all}, or pick one or more`}>
        <button type="button" aria-pressed={picked.length === 0} onClick={() => onPicked([])}>{words.all}</button>
        {listed.map((item) => (
          <button key={item.id} type="button" aria-pressed={picked.includes(item.id)} onClick={() => onPicked(picked.includes(item.id) ? picked.filter((id) => id !== item.id) : [...picked, item.id])}>
            {item.name}<span>{item.owes > 0n ? `owes ${show(item.owes)}` : show(item.amount)}</span>
          </button>
        ))}
        {items.length > listed.length && <button type="button" className="text-btn" onClick={() => setAllItems(true)}>Show {items.length - listed.length} more</button>}
      </div>
      <p className="item-picked" role="status">{chosen.length === 0 ? `${words.all} together. Pick one or more to see only those.` : chosen.length === 1 ? `Only ${chosen[0]}.` : `${chosen.slice(0, -1).join(', ')} and ${chosen[chosen.length - 1]} together.`}</p>
      <Figures label="Figures" figures={main} show={show} />
      {kind === 'accounts' && together.length > 0 && <p className="hint">{together.map((account) => account.name).join(', ')} {together.length === 1 ? 'is' : 'are'} joint with {together[0].joint}. The balance is what the account holds, and everything else here counts only your own entries.</p>}
      {kind === 'cards' && sharedCards.length > 0 && <p className="hint">{sharedCards.map((card) => card.name).join(', ')} {sharedCards.length === 1 ? 'is' : 'are'} shared with {sharedCards[0].joint}. What is owed is the whole card, and everything else here counts only your own entries.</p>}
      {minor.length > 0 && <Figures label={kind === 'people' ? 'Money lent' : 'More figures'} figures={minor} show={show} minor />}
      {chart && months.length > 1 && <MonthChart title={words.chart} bars={words.bars} months={months.map((month) => ({ start: month.start, amounts: month.amounts.map(formatPaise) }))} money={money} amountsHidden={amountsHidden} />}
      {(kind === 'cards' || kind === 'people') && <BreakdownPanel title="Top categories" empty={kind === 'cards' ? 'No card purchases in this range.' : 'Nothing spent in this range.'} rows={categoriesOf(kind, data, picked).slice(0, FIRST_CATEGORIES).map((row) => ({ name: row.name, amount: formatPaise(row.amount) }))} money={money} />}
      <div className="panel">
        <h2>Entries</h2>
        {entries.length === 0 ? <p>No entries in this range.</p> : <div className="table-scroll">
          <table className="item-entries">
            <thead><tr><th>Date</th><th>Entry</th><th>{kind === 'people' ? 'With' : 'Where'}</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {entries.slice(0, entryCount).map((entry) => {
                const { title, detail } = describe(entry)
                const where = kind === 'people' ? entry.person : whereOf(entry, data)
                return (
                  <tr key={`${entry.kind}-${entry.id}-${entry.day}`}>
                    <td>{formatDate(entry.day)}</td>
                    <td>{title}{detail && <small>{detail}</small>}<small className="entry-where">{[formatDate(entry.day), where].filter(Boolean).join(' · ')}</small></td>
                    <td>{where}</td>
                    <td className="num">{kind === 'accounts' && comesIn(entry, picked) ? '+' : ''}{show(entry.amount)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>}
        {entries.length > entryCount && <button type="button" className="text-btn" onClick={() => setEntryCount(entryCount + 100)}>Show more ({entries.length - entryCount} left)</button>}
      </div>
    </>
  )
}

function Figures({ label, figures, show, minor = false }: { label: string; figures: Figure[]; show: (paise: bigint) => string; minor?: boolean }) {
  return (
    <dl className={`stat-row${figures.length === 1 ? ' is-one' : figures.length === 3 ? ' is-three' : figures.length === 5 ? ' is-five' : ''}${minor ? ' is-minor' : ''}`} aria-label={label}>
      {figures.map((figure) => <div key={figure.label}><dt>{figure.label}</dt><dd>{'count' in figure ? figure.count : figure.amount === null ? '—' : <Counting paise={figure.amount} show={show} />}</dd></div>)}
    </dl>
  )
}

/** The main figures of a page, and the ones below them. */
function figuresOf(kind: ItemKind, data: ItemData, picked: string[]): [Figure[], Figure[]] {
  const when = data.asOf === todayIso() ? 'today' : `on ${formatDate(data.asOf)}`
  if (kind === 'accounts') {
    const { received, spent, bills, invested, lent, movedIn, movedOut, balance } = accountFigures(data, picked)
    return [
      [{ label: 'Money in', amount: received }, { label: 'Spent', amount: spent }, { label: 'Card bills and EMIs', amount: bills }, { label: `Balance ${when}`, amount: balance }],
      [{ label: 'Invested', amount: invested }, { label: 'Lent', amount: lent }, { label: 'Moved in', amount: movedIn }, { label: 'Moved out', amount: movedOut }],
    ]
  }
  if (kind === 'cards') {
    const { purchases, paid, owed } = cardFigures(data, picked)
    return [[{ label: 'Purchases', amount: purchases }, { label: 'Bill payments', amount: paid }, { label: `Owed ${when}`, amount: owed }], []]
  }
  if (kind === 'people') {
    const { spent, lent, repaid, owed } = personFigures(data, picked)
    return [[{ label: 'Spent', amount: spent }], [{ label: 'Lent', amount: lent }, { label: 'Repaid to you', amount: repaid }, { label: `Owed to you ${when}`, amount: owed }]]
  }
  const { paid, principal, interest, owed, emisLeft } = loanFigures(data, picked)
  return [[{ label: 'Paid', amount: paid }, { label: 'Principal', amount: principal }, { label: 'Interest', amount: interest }, { label: `Still owed ${when}`, amount: owed }, { label: 'EMIs left today', count: emisLeft }], []]
}

/** Whether it adds to the accounts picked. Money moved between two of them does not. */
function comesIn(entry: ItemEntry, picked: string[]): boolean {
  if (entry.kind === 'moved') return picked.length > 0 && picked.includes(entry.toAccountId!) && !picked.includes(entry.accountId!)
  return entry.kind === 'received' || entry.kind === 'repaid' || entry.kind === 'statement-in'
}

function describe(entry: ItemEntry): { title: string; detail: string } {
  const titles: Partial<Record<ItemEntry['kind'], string>> = { 'card-bill': 'Card bill payment', emi: 'Loan payment', lent: `Lent to ${entry.person}`, repaid: `Repaid by ${entry.person}`, moved: 'Moved', 'statement-in': 'On the statement, not entered', 'statement-out': 'On the statement, not entered' }
  const title = titles[entry.kind] ?? entry.name
  const notes = entry.notes.trim()
  return { title, detail: [entry.waiting && 'To confirm', entry.kind === 'invested' && 'Invested', notes.toLowerCase() !== title.trim().toLowerCase() && notes].filter(Boolean).join(' · ') }
}

function whereOf(entry: ItemEntry, data: ItemData): string {
  const name = (list: { id: string; name: string; lastFour?: string | null }[], id: string | null) => {
    const item = list.find((row) => row.id === id)
    return item && withDigits(item)
  }
  const [from, to] = [name(data.accounts, entry.accountId), name(data.accounts, entry.toAccountId) ?? name(data.cards, entry.cardId) ?? name(data.loans, entry.loanId)]
  return from && to ? `${from} to ${to}` : from ?? to ?? ''
}
