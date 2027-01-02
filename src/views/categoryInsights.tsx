import { useEffect, useState } from 'react'
import { Counting } from '../components/counting'
import { MonthChart } from '../components/monthChart'
import { Banner, Button, Empty, Field } from '../components/ui'
import { Icon } from '../components/icons'
import { categoryChoices, categoryTotals, comparedWith, isOneMonth, limitIn, limitState, monthTotals, peopleTotals, periodBefore, total, usualMonths, usualSpending, type CategoryEntry, type CategoryLimit, type CategoryTotal } from '../domain/categories'
import { NO_TAG, entriesTagged, tagTotals, type Tag, type TagTotal } from '../domain/tags'
import { withDigits } from '../domain/lastFour'
import { formatPaise } from '../domain/money'
import { currentMonthStart, formatDate, monthLabel, parsePositiveAmount, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import * as api from '../services/repository'
import type { Account, CardRow, Category, CategorySpending } from '../services/repository'
import { BreakdownPanel } from './analytics'

const FIRST_ENTRIES = 25

type Data = { /** The period it was read for. */ period: string; spending: CategorySpending; categories: Category[]; limits: CategoryLimit[]; accounts: Account[]; cards: CardRow[]; usual: Record<string, string>; /** Null while the database cannot store them yet. */ tags: Tag[] | null }

/** The Categories page of Insights: what was spent in each category, from accounts, cash and cards together, and its limit for a month. */
export function CategoryInsights({ start, end, first, chart, money, amountsHidden, onLimits }: { start: string; end: string; /** The category to open at first. */ first: string; chart: boolean; money: (value: string) => string; amountsHidden: boolean; /** A limit, or what counts towards one, was changed. */ onLimits: () => void }) {
  /** Undefined while loading, and null while the database cannot answer it yet. */
  const [loaded, setData] = useState<Data | null>()
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [open, setOpen] = useState(first)
  const [sorting, setSorting] = useState(false)
  const [loads, setLoads] = useState(0)
  /** The tag to show only the entries of, NO_TAG for those without one, or '' for all. */
  const [tag, setTag] = useState('')

  useEffect(() => {
    if (!start || !end || end < start) return
    let active = true
    setError('')
    const load = async (): Promise<Data | null> => {
      const spending = await api.categorySpending(periodBefore(start, end).start, end)
      if (!spending) return null
      const [categories, limits, accounts, cards, usual, tags] = await Promise.all([api.listCategories(), api.listLimits(), api.listAccounts(), api.listCards(), api.personCategories(), api.listTags()])
      return { period: `${start} ${end}`, spending, categories, limits, accounts, cards, usual, tags }
    }
    load().then((next) => { if (active) setData(next) }).catch((err) => { if (active) setError(plainError(err)) })
    return () => { active = false }
  }, [start, end, loads])

  const data = loaded && loaded.period !== `${start} ${end}` ? undefined : loaded
  const changed = (text: string) => {
    setInfo(text)
    setLoads((count) => count + 1)
    onLimits()
  }

  if (error && !data) return <Banner tone="error">{error}</Banner>
  if (data === undefined) return <div className="skeleton" role="status"><span className="sr-only">Loading insights…</span><i /><i /></div>
  if (data === null) return <div className="panel"><Empty title="Not available yet" body="This part of Insights is still being set up. Please try again later. Overall works as before." /></div>

  const { categories, limits } = data
  const show = (paise: bigint) => money(formatPaise(paise))
  const all = data.spending.entries.filter((entry) => entry.day >= start && entry.day <= end)
  // One that was deleted in another tab shows everything again.
  const known = tag === NO_TAG || data.tags?.some((item) => item.id === tag) ? tag : ''
  /** Those of the tag picked, also from the period before, which this one is compared with. */
  const spent = entriesTagged(data.spending.entries, known)
  const entries = entriesTagged(all, known)
  const unsorted = entries.filter((entry) => entry.categoryId === null)
  const notListed = total(data.spending.unlisted.filter((row) => row.day >= start && row.day <= end))
  // A limit is for one month and for everyone, so another period or a tag shows none.
  const limitOf = (id: string) => isOneMonth(start, end) && !known ? limitIn(limits, id, start) : null
  const limited = categories.filter((category) => limitOf(category.id) !== null).map((category) => category.id)
  const rows = categoryTotals(entries, categories, limited)
  const category = categories.find((item) => item.id === open)
  const messages = <>{error && <Banner tone="error">{error}</Banner>}{info && <Banner tone="ok">{info}</Banner>}</>
  const picker = data.tags && data.tags.length > 0 && <TagPicker totals={tagTotals(all, data.tags, known)} all={total(all)} picked={known} show={show} onPick={(next) => { setInfo(''); setTag(next) }} />
  const label = known === NO_TAG ? 'Spent without a tag' : known ? `Spent for ${data.tags?.find((item) => item.id === known)?.name}` : 'Spent'

  if (sorting && unsorted.length > 0) return <>{messages}<SortEntries entries={unsorted} data={data} money={show} onError={setError} onBack={() => setSorting(false)} onSaved={(count) => { setError(''); if (count === unsorted.length) setSorting(false); changed(`${count} ${count === 1 ? 'entry' : 'entries'} sorted.`) }} /></>
  if (category) return <>{messages}{picker}<OneCategory key={category.id} category={category} label={label} limits={!known} {...{ data, start, end, chart, money, amountsHidden }} entries={spent.filter((entry) => entry.categoryId === category.id)} limit={limitOf(category.id)} onError={setError} onSaved={(text) => { setError(''); changed(text) }} onBack={() => { setOpen(''); setInfo('') }} /></>

  const largest = rows.reduce((most, row) => row.amount > most ? row.amount : most, 1n)
  return (
    <>
      {messages}
      {picker}
      <Spent label={label} entries={spent} start={start} end={end} show={show} />
      {rows.length === 0 ? <div className="panel"><Empty title="Nothing spent in this period" body="Expenses from your accounts, cash and cards show here by category." /></div> : (
        <div className="panel category-list">
          <h2>Where it went</h2>
          <ul>{rows.map((row) => <CategoryLine key={row.id ?? 'none'} row={row} limit={row.id === null ? null : limitOf(row.id)} largest={largest} show={show} onOpen={() => { setInfo(''); if (row.id === null) setSorting(true); else setOpen(row.id) }} />)}</ul>
        </div>
      )}
      {notListed > 0n && !known && <div className="panel category-unlisted"><span><strong>Not itemised</strong><small>On your statements, without an entry. It is not part of the total above.</small></span><b>{show(notListed)}</b></div>}
      {chart && <Months entries={entries} start={start} end={end} money={money} amountsHidden={amountsHidden} />}
      <p className="hint">An expense counts in full on its own date, paid or not, and a card purchase on the day you bought it. Cash expenses paid, under Overall, goes by the day you paid. Card bill payments, loan EMIs, investments, transfers and money lent are left out.</p>
    </>
  )
}

/** Everything, or only what was for one tag. */
function TagPicker({ totals, all, picked, show, onPick }: { totals: TagTotal[]; all: bigint; picked: string; show: (paise: bigint) => string; onPick: (id: string) => void }) {
  return (
    <div className="item-picker tag-picker" role="group" aria-label="Who it was for">
      {[{ id: '', name: 'All', amount: all }, ...totals].map((row) => <button key={row.id} type="button" aria-pressed={picked === row.id} onClick={() => onPick(row.id)}>{row.name}<span>{show(row.amount)}</span></button>)}
    </div>
  )
}

function Spent({ label, entries, start, end, show }: { label: string; entries: CategoryEntry[]; start: string; end: string; show: (paise: bigint) => string }) {
  const compared = comparedWith(entries, start, end, todayIso())
  return (
    <div className="panel category-spent">
      <span>{label}</span>
      <b><Counting paise={total(entries.filter((entry) => entry.day >= start && entry.day <= end))} show={show} /></b>
      {compared && <small>{compared.more === 0n ? `The same as ${compared.than}.` : `${show(compared.more < 0n ? -compared.more : compared.more)} ${compared.more > 0n ? 'more' : 'less'} than ${compared.than}.`}</small>}
    </div>
  )
}

function Months({ entries, start, end, money, amountsHidden }: { entries: CategoryEntry[]; start: string; end: string; money: (value: string) => string; amountsHidden: boolean }) {
  const months = monthTotals(entries, start, end)
  if (months.length < 2) return null
  return <MonthChart title="Spent by month" bars={[{ colour: 'expense', label: 'Spent', tip: 'spent' }]} months={months.map((month) => ({ start: month.start, amounts: [formatPaise(month.amount)] }))} money={money} amountsHidden={amountsHidden} />
}

const count = (entries: number) => `${entries} ${entries === 1 ? 'entry' : 'entries'}`

/** What is left of a limit, or how far over it is. */
function LimitLeft({ spent, limit, show }: { spent: bigint; limit: bigint; show: (paise: bigint) => string }) {
  return <span className={`limit-left is-${limitState(spent, limit)}`}>{spent > limit ? `${show(spent - limit)} over ${show(limit)}` : `${show(limit - spent)} left of ${show(limit)}`}</span>
}

/** The bar is the share of the limit, or without one the share of the largest category. */
function Bar({ spent, limit, largest }: { spent: bigint; limit: bigint | null; largest: bigint }) {
  const of = limit ?? largest
  return <i className={`category-bar${limit === null ? '' : ` is-${limitState(spent, limit)}`}`} aria-hidden="true"><i style={{ width: `${spent >= of ? 100 : Number((spent * 1000n) / of) / 10}%` }} /></i>
}

function CategoryLine({ row, limit, largest, show, onOpen }: { row: CategoryTotal; limit: bigint | null; largest: bigint; show: (paise: bigint) => string; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen}>
        <strong>{row.name}</strong><b>{show(row.amount)}</b>
        <small>{count(row.count)}</small>
        <small>{row.id === null ? <span className="category-sort">Choose categories</span> : limit === null ? '' : <LimitLeft spent={row.amount} limit={limit} show={show} />}</small>
        <Bar spent={row.amount} limit={limit} largest={largest} />
      </button>
    </li>
  )
}

function Back({ onBack }: { onBack: () => void }) {
  return <button type="button" className="text-btn category-back" onClick={onBack}>All categories</button>
}

const placeOf = (entry: CategoryEntry, { accounts, cards }: Data) => {
  const place = cards.find((card) => card.id === entry.cardId) ?? accounts.find((account) => account.id === entry.accountId)
  return place ? withDigits(place) : ''
}

/** What to call an entry in a list: what it was for, or who it went to. */
const titleOf = (entry: CategoryEntry) => entry.notes.trim() || entry.person || entry.name

function OneCategory({ category, label, limits, entries: every, limit, data, start, end, chart, money, amountsHidden, onError, onSaved, onBack }: { category: Category; label: string; /** Whether its monthly limit shows. */ limits: boolean; entries: CategoryEntry[]; limit: bigint | null; data: Data; start: string; end: string; chart: boolean; money: (value: string) => string; amountsHidden: boolean; onError: (error: string) => void; onSaved: (text: string) => void; onBack: () => void }) {
  const [editing, setEditing] = useState(false)
  const [shown, setShown] = useState(FIRST_ENTRIES)
  const show = (paise: bigint) => money(formatPaise(paise))
  const entries = every.filter((entry) => entry.day >= start && entry.day <= end)
  const spent = total(entries)
  const now = limitIn(data.limits, category.id, currentMonthStart())
  return (
    <>
      <Back onBack={onBack} />
      <h2 className="category-title">{category.name}</h2>
      <Spent label={label} entries={every} start={start} end={end} show={show} />
      {limits && <div className="panel category-limit">
        <h2>Monthly limit</h2>
        {limit !== null && <><p><LimitLeft spent={spent} limit={limit} show={show} /></p><Bar spent={spent} limit={limit} largest={limit} /></>}
        {limit === null && now === null && <p>No limit. Set one to be warned when this category is close to it or over it.</p>}
        {now !== null && now !== limit && <p>{show(now)} a month from {monthLabel(currentMonthStart())}.</p>}
        {limit !== null && now === null && <p>No limit from {monthLabel(currentMonthStart())}.</p>}
        {editing
          ? <LimitForm category={category} limit={now} show={show} onError={onError} onSaved={(text) => { setEditing(false); onSaved(text) }} onClose={() => setEditing(false)} />
          : <button type="button" className="text-btn" onClick={() => setEditing(true)}>{now === null ? 'Set a limit' : 'Change limit'}</button>}
      </div>}
      {chart && <Months entries={entries} start={start} end={end} money={money} amountsHidden={amountsHidden} />}
      <BreakdownPanel title="With whom" empty="Nothing spent in this period." rows={peopleTotals(entries).map((row) => ({ name: row.name, amount: formatPaise(row.amount) }))} money={money} />
      <div className="panel">
        <h2>Entries</h2>
        {entries.length === 0 ? <p>No entries in this period.</p> : <ul className="category-entries">
          {entries.slice(0, shown).map((entry) => <li key={entry.id}><div><strong>{titleOf(entry)}</strong><small>{[formatDate(entry.day), titleOf(entry) !== entry.person && entry.person, placeOf(entry, data)].filter(Boolean).join(' · ')}</small></div><b>{show(entry.amount)}</b></li>)}
        </ul>}
        {entries.length > shown && <button type="button" className="text-btn" onClick={() => setShown(shown + 100)}>Show more ({entries.length - shown} left)</button>}
      </div>
    </>
  )
}

/** Sets the limit from this month on. Earlier months keep the one they had. */
function LimitForm({ category, limit, show, onError, onSaved, onClose }: { category: Category; limit: bigint | null; show: (paise: bigint) => string; onError: (error: string) => void; onSaved: (text: string) => void; onClose: () => void }) {
  const [amount, setAmount] = useState(limit === null ? '' : formatPaise(limit).replace(/\.00$/, ''))
  const [usual, setUsual] = useState<bigint | null>(null)
  const [busy, setBusy] = useState(false)
  const month = currentMonthStart()
  useEffect(() => {
    let active = true
    const { start, end } = usualMonths(todayIso())
    api.categorySpending(start, end).then((spending) => active && spending && setUsual(usualSpending(spending.entries, category.id, todayIso()))).catch((err) => console.warn('What is usual could not be read:', err))
    return () => { active = false }
  }, [category.id])
  const save = async (next: string | null) => {
    if (busy) return
    setBusy(true)
    onError('')
    try {
      await api.saveLimit(category.id, month, next)
      onSaved(next === null ? `${category.name} has no limit from ${monthLabel(month)}.` : `Limit saved for ${category.name}.`)
    } catch (err) {
      onError(plainError(err, 'Could not save the limit.'))
      setBusy(false)
    }
  }
  return (
    <form onSubmit={(event) => {
      event.preventDefault()
      const typed = parsePositiveAmount(amount.replace(/[,\s₹]/g, ''))
      if (!typed) return onError('Enter a limit above zero.')
      void save(typed)
    }}>
      <Field label="Limit for each month"><input inputMode="decimal" autoFocus value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
      {usual !== null && usual > 0n && <p className="hint">You usually spend about {show(usual)} a month. <button type="button" className="text-btn" onClick={() => setAmount(formatPaise(usual).replace(/\.00$/, ''))}>Use this</button></p>}
      <p className="hint">It counts from {monthLabel(month)} and repeats every month. What is left over does not carry on. Going over it does not stop you from adding entries.</p>
      <div className="row">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save limit'}</Button>
        <Button tone="ghost" onClick={onClose}>Cancel</Button>
        {limit !== null && <Button tone="ghost" disabled={busy} onClick={() => void save(null)}>Remove limit</Button>}
      </div>
    </form>
  )
}

/** Puts entries without a category into one. Each starts with the category last used for its person or vendor, if there is one. */
function SortEntries({ entries, data, money, onError, onSaved, onBack }: { entries: CategoryEntry[]; data: Data; money: (paise: bigint) => string; onError: (error: string) => void; onSaved: (count: number) => void; onBack: () => void }) {
  const choices = categoryChoices(data.categories)
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const [shown, setShown] = useState(FIRST_ENTRIES)
  const [busy, setBusy] = useState(false)
  const suggested = (entry: CategoryEntry) => data.usual[entry.person?.trim().toLowerCase() ?? ''] ?? ''
  const pick = (entry: CategoryEntry) => chosen[entry.id] ?? suggested(entry)
  const listed = entries.slice(0, shown)
  const ready = listed.filter((entry) => pick(entry))
  const save = async () => {
    if (busy) return
    setBusy(true)
    onError('')
    try {
      const byName = new Map<string, string[]>()
      for (const entry of ready) byName.set(pick(entry), [...(byName.get(pick(entry)) ?? []), entry.id])
      let categories = data.categories
      const find = (name: string) => categories.find((category) => category.kind === 'expense' && category.name.toLowerCase() === name.toLowerCase())?.id
      for (const [name, ids] of byName) {
        if (!find(name)) {
          await api.saveCategory({ name, kind: 'expense', enabled: true })
          categories = await api.listCategories()
        }
        await api.setEntryCategory(ids, find(name)!)
      }
      onSaved(ready.length)
    } catch (err) {
      onError(plainError(err, 'Could not save the categories.'))
    }
    setBusy(false)
  }
  return (
    <>
      <Back onBack={onBack} />
      <div className="panel">
        <h2>Choose categories</h2>
        <p>These entries have no category. Some are filled in with the one you last used for that person or vendor. Check them, then save.</p>
        <ul className="category-entries is-sorting">
          {listed.map((entry) => {
            const name = titleOf(entry)
            return (
              <li key={entry.id}>
                <span className="kind-icon"><Icon name={entry.cardId ? 'card' : 'receipt'} size={18} /></span>
                <div><strong>{name}</strong><small>{[formatDate(entry.day), name !== entry.person && entry.person, placeOf(entry, data)].filter(Boolean).join(' · ')}</small></div>
                <b>{money(entry.amount)}</b>
                <select aria-label={`Category for ${name}, ${formatDate(entry.day)}`} className="control" value={pick(entry)} onChange={(event) => setChosen({ ...chosen, [entry.id]: event.target.value })}>
                  <option value="">No category</option>
                  {pick(entry) && !choices.includes(pick(entry)) && <option value={pick(entry)}>{pick(entry)}</option>}
                  {choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
                </select>
              </li>
            )
          })}
        </ul>
        {entries.length > shown && <button type="button" className="text-btn" onClick={() => setShown(shown + FIRST_ENTRIES)}>Show more ({entries.length - shown} left)</button>}
        <div className="row"><Button disabled={busy || ready.length === 0} onClick={() => void save()}>{busy ? 'Saving…' : ready.length ? `Save ${count(ready.length)}` : 'Save'}</Button></div>
      </div>
    </>
  )
}
