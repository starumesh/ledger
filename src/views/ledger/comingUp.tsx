import { useEffect, useRef, useState } from 'react'
import { plainError } from '../../services/errors'
import { Banner, Button, Field, FormError, KindIcon } from '../../components/ui'
import { Icon } from '../../components/icons'
import { countsIn, firstShort, groupPlans, lastDayOf, monthEnds, plannedCategories, plannedDate, suggestEveryday, type Outlook, type Planned } from '../../domain/comingUp'
import { formatPaise, parsePaise } from '../../domain/money'
import { currentMonthStart, formatDate, monthLabel, parseNonNegativeAmount, parsePositiveAmount, shiftMonth, todayIso } from '../../lib/format'
import type { Tone } from '../../domain/familyLedger'
import type { Category } from '../../services/repository'
import * as api from '../../services/repository'
import { leaveRef } from '../../components/leaving'
import { PrivateButton, type Privacy } from './privacy'

/** Months that one tap chooses, and how many more the full list offers. */
const NEAR_MONTHS = 6
const ALL_MONTHS = 37

/** What the pane opens with: the list, or the form for one of its expenses. */
export type ComingUpStart = 'list' | Planned

const shortMonth = (month: string) => {
  const [name, year] = monthLabel(month).split(' ')
  return `${name.slice(0, 3)} ${year}`
}

/** The pane beside the ledger with expenses that are expected later. Nothing in it is an entry. */
export function ComingUp({ start, plans, theirs = [], partner, tone, privacy, categories, currency, money, covered, onChanged, onAdd, onDelete, onClose }: {
  start: ComingUpStart
  plans: Planned[]
  /** What the other person in Family shares from their own list. It does not count in the figures. */
  theirs?: Planned[]
  partner?: string
  /** The color of the other person, in Family. */
  tone?: Tone
  privacy?: Privacy
  categories: Category[]
  currency: string
  money: (value: string) => string
  /** True while a form lies over the pane, which then leaves the keyboard to it. */
  covered: boolean
  /** Reads the list again. */
  onChanged: () => Promise<void>
  onAdd: (plan: Planned) => void
  onDelete: (plan: Planned) => void
  onClose: () => void
}) {
  /** Null while the list shows. 'new' for one being added. */
  const [form, setForm] = useState<Planned | 'new' | null>(start === 'list' ? null : start)
  const [outlook, setOutlook] = useState<Outlook | null>(null)
  const [failed, setFailed] = useState(false)
  const [newest, setNewest] = useState('')
  const pane = useRef<HTMLElement>(null)
  const today = todayIso()

  const newestLoad = useRef(0)
  const loadOutlook = () => {
    const turn = ++newestLoad.current
    // A slower, older answer must not replace a newer one.
    const show = (next: () => void) => { if (turn === newestLoad.current) next() }
    return api.comingUpOutlook().then((data) => show(() => { setOutlook(data); setFailed(false) }))
      .catch((err) => { console.error('Working out the months ahead failed', err); show(() => setFailed(true)) })
  }
  // An expense that moves to the ledger changes what the months bring, so they are worked out again with the list.
  useEffect(() => { void loadOutlook() }, [plans])

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    if (start === 'list') pane.current?.focus()
    return () => before?.focus()
  }, [])

  useEffect(() => {
    if (covered) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return form ? setForm(null) : onClose()
      if (event.key !== 'Tab' || !pane.current) return
      // Tab stays inside the pane.
      const stops = [...pane.current.querySelectorAll<HTMLElement>('button:not(:disabled), input, select')]
      const edge = event.shiftKey ? stops[0] : stops.at(-1)
      if (document.activeElement !== edge && pane.current.contains(document.activeElement) && document.activeElement !== pane.current) return
      event.preventDefault()
      ;(event.shiftKey ? stops.at(-1) : stops[0])?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [covered, form])

  const editing = form === 'new' ? null : form
  return (
    <div className="coming-back" ref={leaveRef} onClick={(event) => { if (event.target === event.currentTarget && !form) onClose() }}>
      <aside className="coming" role="dialog" aria-modal="true" aria-label="Coming up" tabIndex={-1} ref={pane}>
        <header>
          {form && <button type="button" className="edit-icon" aria-label="Back to the list" onClick={() => setForm(null)}><Icon name="back" /></button>}
          <div>
            <h2>{editing ? 'Edit expense' : form ? 'Add expense' : 'Coming up'}</h2>
            <p>{form ? 'Only a note and a month are needed.' : 'Expected later, and not in your ledger yet.'}</p>
          </div>
          <button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        </header>
        {form
          ? <PlannedForm
              key={editing?.id ?? 'new'} editing={editing} plans={plans} partner={privacy && partner} outlook={outlook} categories={categories} currency={currency} money={money}
              onCancel={() => setForm(null)}
              onSaved={async (plan) => { await onChanged(); setNewest(plan.id); setForm(null) }}
            />
          : <>
              <div className="coming-body">
                {failed && <Banner tone="error">What each month ends with could not be worked out. <button type="button" className="text-btn" onClick={() => void loadOutlook()}>Try again</button></Banner>}
                <PlannedList plans={plans} theirs={theirs} partner={partner} tone={tone} privacy={privacy} outlook={outlook} newest={newest} today={today} money={money} onAdd={onAdd} onEdit={setForm} onDelete={onDelete} />
                {plans.length > 0 && outlook && <Everyday outlook={outlook} currency={currency} money={money} onSaved={loadOutlook} />}
              </div>
              <footer><Button onClick={() => setForm('new')}><Icon name="plus" size={18} />Add expense</Button></footer>
            </>}
      </aside>
    </div>
  )
}

function PlannedList({ plans, theirs, partner, tone, privacy, outlook, newest, today, money, onAdd, onEdit, onDelete }: {
  plans: Planned[]
  theirs: Planned[]
  partner?: string
  tone?: Tone
  privacy?: Privacy
  outlook: Outlook | null
  newest: string
  today: string
  money: (value: string) => string
  onAdd: (plan: Planned) => void
  onEdit: (plan: Planned) => void
  onDelete: (plan: Planned) => void
}) {
  if (plans.length + theirs.length === 0) return (
    <div className="coming-empty">
      <span className="kind-icon"><Icon name="calendar" size={18} /></span>
      <h3>Nothing coming up yet</h3>
      <p>Write down an insurance renewal, a trip or school fees. When its time comes, you decide whether it goes into your ledger.</p>
    </div>
  )
  const { months, passed } = groupPlans([...plans, ...theirs], today)
  const ends = outlook && monthEnds(outlook, plans, today)
  const short = ends && firstShort(ends)
  // The first month that would run short shows even when nothing is planned for it.
  const listed = short && !months.some((group) => group.month === short) ? [...months, { month: short, plans: [] }].sort((left, right) => left.month.localeCompare(right.month)) : months
  const row = (plan: Planned, month: string | null) => {
    const when = plan.day !== null ? formatDate(plannedDate(plan)) : month === plan.month ? 'Any day' : monthLabel(plan.month)
    return (
      <li key={plan.id} className={plan.id === newest ? 'is-new' : ''} ref={(node) => { if (plan.id === newest) node?.scrollIntoView({ block: 'nearest' }) }}>
        <KindIcon type={plan.category} />
        <div><strong>{plan.note}{plan.theirs && <> <span className={`entered-by${tone ? ` tone-${tone}` : ''}`}>{partner}</span></>}</strong><small>{[plan.category, when].filter(Boolean).join(' · ')}</small></div>
        {plan.amount ? <b>{money(plan.amount)}</b> : <b className="is-unknown">No amount yet</b>}
        <div className="coming-actions">
          <button type="button" className="text-btn" onClick={() => onAdd(plan)}>Add to ledger<span className="sr-only"> {plan.note}</span></button>
          {!plan.theirs && <>
            <button type="button" className="text-btn" onClick={() => onEdit(plan)}>Edit<span className="sr-only"> {plan.note}</span></button>
            <button type="button" className="text-btn is-quiet" onClick={() => onDelete(plan)}>Delete<span className="sr-only"> {plan.note}</span></button>
            <PrivateButton privacy={privacy} id={`plan-${plan.id}`} name={plan.note} busy={false} />
          </>}
        </div>
      </li>
    )
  }
  return (
    <>
      {listed.map(({ month, plans: list }) => {
        const end = ends?.get(month)
        return (
          <section key={month} className="coming-group">
            <h3>{monthLabel(month)}{end !== undefined && <span className={end < 0n ? 'is-short' : ''}>Month ends with {money(formatPaise(end))}</span>}</h3>
            {list.length > 0 ? <ul>{list.map((plan) => row(plan, month))}</ul> : <p className="hint">Nothing is planned here, but the money runs short this month.</p>}
          </section>
        )
      })}
      {passed.length > 0 && (
        <section className="coming-group">
          <h3>Time passed<span>Not counted</span></h3>
          <ul>{passed.map((plan) => row(plan, null))}</ul>
        </section>
      )}
    </>
  )
}

/** What the person spends in a usual month. It is asked for once, because months ahead look too rich without it. */
function Everyday({ outlook, currency, money, onSaved }: { outlook: Outlook; currency: string; money: (value: string) => string; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const suggested = suggestEveryday(outlook.spent)
  const typed = amount || (outlook.everyday === null ? suggested : '')
  const save = async (value: string) => {
    const next = parseNonNegativeAmount(value)
    if (next === null) return setError('Enter an amount.')
    setBusy(true)
    setError('')
    try {
      await api.saveEverydaySpending(next)
      await onSaved()
      setOpen(false)
      setAmount('')
    } catch (err) {
      setError(plainError(err, 'Could not save this amount.'))
    } finally {
      setBusy(false)
    }
  }
  const overdue = parsePaise(outlook.overdue) > 0n && <p className="hint coming-everyday">{money(outlook.overdue)} of unpaid bills from earlier months is taken off too.</p>
  if (outlook.everyday !== null && !open) return (
    <>
      <p className="hint coming-everyday">
        {parsePaise(outlook.everyday) > 0n ? `From next month, each month end takes off ${money(outlook.everyday)} for everyday spending.` : 'Everyday spending is not taken off.'}{' '}
        <button type="button" className="text-btn" onClick={() => { setAmount(outlook.everyday!.replace(/\.00$/, '')); setOpen(true) }}>Change</button>
      </p>
      {overdue}
    </>
  )
  return (
    <>
      <form className="coming-ask" onSubmit={(event) => { event.preventDefault(); if (!busy) void save(typed) }}>
        <strong>What do you spend in a usual month?</strong>
        <p>Things like groceries and fuel, but not rent or bills that repeat by themselves. It is taken off each month from next month, so the figures above stay realistic.{outlook.everyday === null && suggested ? ' This amount is based on your last three months.' : ''}</p>
        <FormError errors={error ? [error] : []} />
        <div className="row">
          <div className="field"><input inputMode="decimal" aria-label={`Everyday spending in ${currency}`} placeholder="0" value={typed} onChange={(event) => setAmount(event.target.value)} /></div>
          <Button type="submit" disabled={busy || !typed}>{busy ? 'Saving…' : 'Save'}</Button>
          <Button tone="ghost" disabled={busy} onClick={() => outlook.everyday === null ? void save('0') : setOpen(false)}>{outlook.everyday === null ? 'Skip' : 'Cancel'}</Button>
        </div>
      </form>
      {overdue}
    </>
  )
}

function PlannedForm({ editing, plans, partner, outlook, categories, currency, money, onCancel, onSaved }: {
  editing: Planned | null
  plans: Planned[]
  /** The other person in Family, once something can be kept from them. */
  partner?: string
  outlook: Outlook | null
  categories: Category[]
  currency: string
  money: (value: string) => string
  onCancel: () => void
  onSaved: (plan: Planned) => Promise<void>
}) {
  const thisMonth = currentMonthStart()
  const near = Array.from({ length: NEAR_MONTHS }, (_, step) => shiftMonth(thisMonth, step))
  /** It stays the same when a failed save is tried again. */
  const [draft, setDraft] = useState<Planned>(() => editing ? { ...editing, amount: editing.amount.replace(/\.00$/, '') } : { id: crypto.randomUUID(), note: '', month: '', day: null, category: '', amount: '', putOff: false })
  const [allMonths, setAllMonths] = useState(Boolean(editing && !near.includes(editing.month)))
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<Planned>) => setDraft({ ...draft, ...patch })
  const setMonth = (month: string) => set({ month, day: month && draft.day !== null && draft.day <= Number(lastDayOf(month).slice(8)) ? draft.day : null })

  const options = plannedCategories(categories)
  const every = Array.from({ length: ALL_MONTHS }, (_, step) => shiftMonth(thisMonth, step))
  const amount = draft.amount.trim() ? parsePositiveAmount(draft.amount) : ''
  // Worked out as the person types, before anything is saved.
  const next = draft.month && amount ? { ...draft, amount } : null
  const month = next && countsIn(next, todayIso())
  const end = next && month && outlook ? monthEnds(outlook, [...plans.filter((plan) => plan.id !== next.id), next], todayIso()).get(month) : undefined

  const save = async () => {
    const problems = [
      ...draft.note.trim() ? [] : ['Write a note.'],
      ...draft.month ? [] : ['Choose a month.'],
      ...amount === null ? ['Enter an amount above zero, or leave it empty.'] : [],
    ]
    setErrors(problems)
    if (problems.length || busy) return
    setBusy(true)
    try {
      // Another date gets a new turn under To confirm.
      const moved = editing !== null && (editing.month !== draft.month || editing.day !== draft.day)
      const plan = { ...draft, note: draft.note.trim(), amount: amount ?? '', putOff: draft.putOff && !moved }
      await api.savePlanned(plan)
      await onSaved(plan)
    } catch (err) {
      setErrors([plainError(err, 'Could not save this expense.')])
      setBusy(false)
    }
  }

  return (
    <form className="coming-form" noValidate onSubmit={(event) => { event.preventDefault(); void save() }}>
      <div className="coming-fields">
        <FormError errors={errors} />
        <Field label="Note"><input autoFocus maxLength={200} placeholder="Goa trip, car insurance…" value={draft.note} onChange={(event) => set({ note: event.target.value })} /></Field>
        <fieldset className="coming-months">
          <legend className="field"><span>Month</span></legend>
          <div>{near.map((item) => <button key={item} type="button" aria-pressed={item === draft.month} aria-label={monthLabel(item)} onClick={() => { setMonth(item); setAllMonths(false) }}>{shortMonth(item)}</button>)}</div>
          {allMonths
            ? <div className="field"><select aria-label="Another month" value={near.includes(draft.month) ? '' : draft.month} onChange={(event) => setMonth(event.target.value)}>
                <option value="">Choose a month</option>
                {editing && editing.month < thisMonth && <option value={editing.month}>{monthLabel(editing.month)}</option>}
                {every.slice(NEAR_MONTHS).map((item) => <option key={item} value={item}>{monthLabel(item)}</option>)}
              </select></div>
            : <button type="button" className="text-btn" onClick={() => setAllMonths(true)}>Another month</button>}
        </fieldset>
        <div className="coming-pair">
          <Field label="Day (optional)">
            <select disabled={!draft.month} value={draft.day ?? ''} onChange={(event) => set({ day: event.target.value ? Number(event.target.value) : null })}>
              <option value="">Any day</option>
              {draft.month && Array.from({ length: Number(lastDayOf(draft.month).slice(8)) }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
            </select>
          </Field>
          <Field label="Category (optional)">
            <select value={draft.category} onChange={(event) => set({ category: event.target.value })}>
              <option value="">Not chosen</option>
              {draft.category && !options.some((option) => option.name === draft.category) && <option value={draft.category}>{draft.category}</option>}
              {options.map((option) => <option key={option.name} value={option.name}>{option.name}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Amount (optional)"><div className="amount-input"><i aria-hidden="true">{currency === 'INR' ? '₹' : currency}</i><input inputMode="decimal" placeholder="A guess is fine" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /></div></Field>
        {partner && <label className="manual-opening-toggle"><input type="checkbox" checked={Boolean(draft.isPrivate)} onChange={(event) => set({ isPrivate: event.target.checked })} />Keep private from {partner}</label>}
        <p className={`coming-effect${end !== undefined && end < 0n ? ' is-short' : ''}`} role="status" hidden={end === undefined}>{end !== undefined && month && `${monthLabel(month)} would end with ${money(formatPaise(end))}.`}</p>
      </div>
      <footer><Button tone="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button></footer>
    </form>
  )
}
