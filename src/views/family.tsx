import { useEffect, useRef, useState } from 'react'
import { Banner, Button, Field, FormError, KindIcon, MonthNavigator } from '../components/ui'
import { Icon, type IconName } from '../components/icons'
import { addableDays, familyBills, familyEntries, familyPaid, type FamilyItem, type FamilyPerson, type ShareKind } from '../domain/family'
import { EXPENSE_KINDS } from '../domain/ledger'
import { formatPaise, parsePaise } from '../domain/money'
import { currentMonthStart, dueHint, formatDate, monthLabel, parsePositiveAmount, todayIso } from '../lib/format'
import { AppError, plainError } from '../services/errors'
import * as family from '../services/family'

type Money = (value: string) => string

const ICONS: Record<ShareKind, IconName> = { account: 'bank', card: 'card', loan: 'bank', pot: 'target', bill: 'repeat' }
const BALANCES: Record<ShareKind, string> = { account: 'balance', card: 'owed', loan: 'left to pay', pot: 'saved', bill: '' }
const INCOME_TYPES = ['Salary', 'Refund', 'Income']

/** Chooses between a person's own money and what is shared, on every screen but Settings. It is there only while two people are linked. */
export function FamilySwitch({ shown, onShow }: { shown: 'mine' | 'family'; onShow: (shown: 'mine' | 'family') => void }) {
  return (
    <div className="family-toggle" role="group" aria-label="Whose money to show">
      <button type="button" aria-pressed={shown === 'mine'} onClick={() => onShow('mine')}>Mine</button>
      <button type="button" aria-pressed={shown === 'family'} onClick={() => onShow('family')}>Family</button>
    </div>
  )
}

/** The Investments screen of Family: the goals the two share. It keeps its own month, because what is saved is known only as of today. */
export function FamilyGoals(props: Omit<Parameters<typeof Family>[0], 'month' | 'onMonth' | 'goals'>) {
  const [month, setMonth] = useState(currentMonthStart())
  return <Family {...props} goals month={month} onMonth={setMonth} />
}

/** What the two share in a month: the goals on the Investments screen, and everything else on the Ledger. */
export function Family({ goals = false, partner, month, onMonth, currency, money, onEnded }: { goals?: boolean; partner: FamilyPerson; month: string; onMonth: (month: string) => void; currency: string; money: Money; onEnded: () => void }) {
  const [items, setItems] = useState<FamilyItem[] | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [adding, setAdding] = useState<FamilyItem | null>(null)
  const [confirming, setConfirming] = useState('')
  const [busy, setBusy] = useState(false)
  const newest = useRef(0)

  const load = async () => {
    const turn = ++newest.current
    try {
      const next = await family.loadFamilyMonth(month)
      if (turn !== newest.current) return
      if (!next) return onEnded()
      setItems(next)
      setError('')
    } catch (err) {
      if (turn !== newest.current) return
      // Nothing old stays on screen, because it may no longer be shared.
      setItems(null)
      setError(plainError(err, 'What you share could not be loaded.'))
    }
  }
  useEffect(() => {
    setItems(null)
    setConfirming('')
    void load()
    const check = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', check)
    return () => { newest.current += 1; document.removeEventListener('visibilitychange', check) }
  }, [month])

  const remove = async (id: string) => {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      await family.removeFamilyEntry(id)
      setNotice('Removed.')
      setConfirming('')
      await load()
    } catch (err) {
      await load()
      setError(plainError(err, 'This could not be removed.'))
    }
    setBusy(false)
  }

  const monthKey = month.slice(0, 7)
  const owner = (mine: boolean) => mine ? 'Yours' : `${partner.name}’s`
  const bills = familyBills(items ?? [], monthKey)
  const entries = familyEntries(items ?? [], monthKey)
  const paid = familyPaid(items ?? [], monthKey)
  const shown = (items ?? []).filter((item) => (item.kind === 'pot') === goals)
  const elsewhere = (items ?? []).length > shown.length

  const cards = (
    <div className="invest-cards">{shown.map((item) => <ItemCard key={item.share} item={item} owner={owner(item.mine)} partner={partner.name} monthKey={monthKey} money={money} confirming={confirming} busy={busy} onAdd={() => { setNotice(''); setAdding(item) }} onAsk={setConfirming} onRemove={(id) => void remove(id)} />)}</div>
  )

  return (
    <section className="ledger-home family">
      <header className="page-head">
        <div><h1>Family</h1><p>{goals ? `Goals you and ${partner.name} share.` : `What you and ${partner.name} share in ${monthLabel(month)}.`} You both see the same.</p></div>
        <div className="page-head-actions">
          {month !== currentMonthStart() && <button type="button" className="text-btn" onClick={() => onMonth(currentMonthStart())}>This month</button>}
          <MonthNavigator monthStart={month} onMonthChange={onMonth} />
        </div>
      </header>
      {error && <Banner tone="error">{error} <button type="button" className="text-btn" onClick={() => void load()}>Retry</button></Banner>}
      {notice && <Banner tone="ok">{notice}</Banner>}
      {!items ? !error && <p>Loading what you share…</p> : shown.length === 0 ? (
        <div className="panel empty">
          <span className="kind-icon"><Icon name="family" /></span>
          <h3>{goals ? 'No goals are shared' : 'Nothing is shared'} for {monthLabel(month)}</h3>
          <p>{elsewhere ? `What you share is on the ${goals ? 'Ledger' : 'Investments'} screen. ` : ''}Choose what {partner.name} can see. What they share shows here too.</p>
          <a className="text-btn" href="#/settings/family">Choose what to share</a>
        </div>
      ) : goals ? <section className="invest-section" aria-label="Shared goals"><h2>Shared goals</h2>{cards}</section> : <>
        <dl className="family-paid" aria-label="Who paid what">
          <div><dt>You paid</dt><dd>{money(formatPaise(paid.mine))}</dd></div>
          <div><dt>{partner.name} paid</dt><dd>{money(formatPaise(paid.theirs))}</dd></div>
          <p>Counted by whose money it was, from the items you both share.</p>
        </dl>
        <section className="bills" aria-label="Shared bills to pay">
          <header><h2>Shared bills to pay</h2></header>
          {bills.length === 0 ? <p>No shared bills are left to pay this month.</p> : <ul>{bills.map((bill) => (
            <li key={bill.key}>
              <span className="kind-icon"><Icon name={ICONS[bill.kind]} size={18} /></span>
              <div><strong>{bill.name}</strong><b>{bill.amount === null ? 'Not shown' : money(bill.amount)}</b>
                {bill.amount === null
                  ? <span>{owner(bill.mine)} · {formatDate(bill.dueDate)}. This bill covers days before the shared months.</span>
                  : <span className={bill.dueDate < todayIso() ? 'is-late' : ''}>{owner(bill.mine)} · {dueHint(bill.dueDate)}</span>}</div>
            </li>
          ))}</ul>}
        </section>
        <section className="invest-section" aria-label="Shared items"><h2>Accounts, cards, loans and bills</h2>{cards}</section>
        <section className="activity" aria-label="Shared activity">
          <header className="activity-head"><h2>Activity</h2></header>
          {entries.length === 0 ? <div className="empty"><h3>No shared entries for {monthLabel(month)}</h3></div> : <ul className="family-entries">{entries.map((entry) => (
            <li key={entry.key}>
              <KindIcon type={entry.income ? 'Income' : entry.type} />
              <div><strong>{entry.note || entry.type}</strong><span>{[entry.note && entry.note !== entry.type ? entry.type : '', entry.where, entry.mine ? 'You' : partner.name, formatDate(entry.on), entry.addedBy && `added by ${entry.addedBy}`].filter(Boolean).join(' · ')}</span></div>
              <b className={entry.income ? 'amount-pos' : ''}>{entry.income ? '+' : ''}{money(entry.amount)}</b>
              {entry.removeId && <RemoveButton id={entry.removeId} label={entry.note || entry.type} confirming={confirming} busy={busy} onAsk={setConfirming} onRemove={(id) => void remove(id)} />}
            </li>
          ))}</ul>}
        </section>
      </>}
      {adding && <AddSheet item={adding} partner={partner.name} days={addableDays(adding, monthKey)!} currency={currency} onClose={() => setAdding(null)} onSaved={(text) => { setAdding(null); setNotice(text); void load() }} />}
    </section>
  )
}

function RemoveButton({ id, label, confirming, busy, onAsk, onRemove }: { id: string; label: string; confirming: string; busy: boolean; onAsk: (id: string) => void; onRemove: (id: string) => void }) {
  return confirming === id
    ? <button type="button" className="delete-confirm" disabled={busy} aria-label={`Confirm remove ${label}`} onClick={() => onRemove(id)}>Remove</button>
    : <button type="button" className="edit-icon" aria-label={`Remove ${label}`} onClick={() => onAsk(id)}><Icon name="trash" size={18} /></button>
}

function ItemCard({ item, owner, partner, monthKey, money, confirming, busy, onAdd, onAsk, onRemove }: {
  item: FamilyItem; owner: string; partner: string; monthKey: string; money: Money; confirming: string; busy: boolean; onAdd: () => void; onAsk: (id: string) => void; onRemove: (id: string) => void
}) {
  const target = item.kind === 'pot' ? parsePaise(item.target) : 0n
  const saved = item.kind === 'pot' && item.balance !== null ? parsePaise(item.balance) : null
  const percent = saved === null ? 0 : saved >= target ? 100 : saved <= 0n ? 0 : Number((saved * 100n) / target)
  const latest = item.balanceOn === todayIso()
  return (
    <article className="invest-card family-card">
      <header>
        <span className="kind-icon"><Icon name={item.kind === 'pot' ? item.icon : ICONS[item.kind]} size={18} /></span>
        <div><strong>{item.name}</strong><span>{owner}{item.kind === 'pot' && item.targetDate ? ` · by ${formatDate(item.targetDate)}` : ''}</span></div>
      </header>
      {item.balance !== null && <div className="invest-value"><b>{money(item.balance)}</b><span>{item.kind === 'pot' ? `of ${money(item.target)}` : `${BALANCES[item.kind]}${latest ? '' : ` on ${formatDate(item.balanceOn)}`}`}</span></div>}
      {item.kind === 'pot' && saved === null && <p>The goal is {money(item.target)}.</p>}
      {saved !== null && <div className="pot-bar" role="progressbar" aria-label={`${item.name} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: `${percent}%` }} /></div>}
      {item.kind === 'pot' && item.fromPartner.length > 0 && <ul className="pot-parts">{item.fromPartner.map((payment) => (
        <li key={payment.id}><span>{payment.note || 'Added towards the goal'}<small>{item.mine ? partner : 'You'} · {formatDate(payment.on)}</small></span><span><b>{money(payment.amount)}</b>{(item.mine || item.canAdd) && <RemoveButton id={payment.id} label={payment.note || 'this amount'} confirming={confirming} busy={busy} onAsk={onAsk} onRemove={onRemove} />}</span></li>
      ))}</ul>}
      {addableDays(item, monthKey) && <button type="button" className="text-btn" aria-label={`Add to ${item.name}`} onClick={onAdd}>{item.kind === 'account' || item.kind === 'card' ? 'Add entry' : item.kind === 'pot' ? 'Add towards the goal' : 'Add what you paid'}</button>}
    </article>
  )
}

function AddSheet({ item, partner, days, currency, onClose, onSaved }: { item: FamilyItem; partner: string; days: { first: string; last: string }; currency: string; onClose: () => void; onSaved: (message: string) => void }) {
  const isEntry = item.kind === 'account' || item.kind === 'card'
  const [income, setIncome] = useState(false)
  const [type, setType] = useState('Groceries')
  const [amount, setAmount] = useState('')
  const [on, setOn] = useState(days.last)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const title = isEntry ? `Add entry to ${item.name}` : item.kind === 'pot' ? `Add towards ${item.name}` : `Add what you paid for ${item.name}`

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const save = async () => {
    const value = parsePositiveAmount(amount)
    if (!value) throw new AppError('Enter an amount.')
    if (!on || on < days.first || on > days.last) throw new AppError(`Choose a date from ${formatDate(days.first)} to ${formatDate(days.last)}.`)
    await family.addFamilyEntry(item.share, { income, type, note, amount: value, on })
    onSaved(isEntry ? `Added to ${item.name} in ${partner}’s ledger.` : 'Added. You both see it here.')
  }

  return (
    <div className="sheet-back" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>{title}</h2><p>{isEntry
          ? `This goes into ${partner}’s ledger, marked as added by you. It does not change yours.`
          : item.kind === 'pot' ? `This counts towards the goal here in Family. It moves no money and changes neither ledger.`
            : 'This shows here in Family. It changes neither your ledger nor theirs.'}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form className="entry-form" onSubmit={(event) => {
          event.preventDefault()
          if (busy) return
          setBusy(true)
          setError('')
          save().catch((err) => { setError(plainError(err, 'This could not be saved.')); setBusy(false) })
        }}>
          <FormError errors={error ? [error] : []} />
          <div className="entry-primary-grid">
            {item.kind === 'account' && <Field label="Money"><select value={income ? 'in' : 'out'} onChange={(event) => { const next = event.target.value === 'in'; setIncome(next); setType(next ? INCOME_TYPES[0] : 'Groceries') }}><option value="out">Money out</option><option value="in">Money in</option></select></Field>}
            {isEntry && <Field label="Type"><select value={type} onChange={(event) => setType(event.target.value)}>{(income ? INCOME_TYPES : EXPENSE_KINDS).map((kind) => <option key={kind}>{kind}</option>)}</select></Field>}
            <Field label="Amount"><div className="amount-input"><i aria-hidden="true">{currency === 'INR' ? '₹' : currency}</i><input inputMode="decimal" value={amount} autoFocus onChange={(event) => setAmount(event.target.value)} /></div></Field>
            <Field label="Date"><input type="date" min={days.first} max={days.last} value={on} onChange={(event) => setOn(event.target.value)} /></Field>
            <Field label="Note (optional)"><input value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} /></Field>
          </div>
          <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Add'}</Button></div>
        </form>
      </div>
    </div>
  )
}
