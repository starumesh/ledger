import { useEffect, useRef, useState } from 'react'
import { Banner, MonthNavigator } from '../components/ui'
import { Icon } from '../components/icons'
import { addableDays, type FamilyGoal, type FamilyPerson } from '../domain/family'
import { parsePaise } from '../domain/money'
import { currentMonthStart, formatDate, monthLabel, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import * as family from '../services/family'
import { SharedSheet } from './familySheets'

type Money = (value: string) => string

/** The Investments screen of Family: the goals the two share. It keeps its own month, because what is saved is known only as of today. */
export function FamilyGoals({ partner, currency, money, onEnded }: { partner: FamilyPerson; currency: string; money: Money; onEnded: () => void }) {
  const [month, setMonth] = useState(currentMonthStart())
  const [goals, setGoals] = useState<FamilyGoal[] | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [adding, setAdding] = useState<FamilyGoal | null>(null)
  const [confirming, setConfirming] = useState('')
  const [busy, setBusy] = useState(false)
  const newest = useRef(0)

  const load = async () => {
    const turn = ++newest.current
    try {
      const next = await family.loadFamilyGoals(month)
      if (turn !== newest.current) return
      if (!next) return onEnded()
      setGoals(next)
      setError('')
    } catch (err) {
      if (turn !== newest.current) return
      // Nothing old stays on screen, because it may no longer be shared.
      setGoals(null)
      setError(plainError(err, 'What you share could not be loaded.'))
    }
  }
  useEffect(() => {
    setGoals(null)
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
  const days = adding && addableDays(adding, monthKey)
  return (
    <section className="ledger-home family">
      <header className="page-head">
        <div><h1>Family</h1><p>Goals you and {partner.name} share. You both see the same.</p></div>
        <div className="page-head-actions">
          {month !== currentMonthStart() && <button type="button" className="text-btn" onClick={() => setMonth(currentMonthStart())}>This month</button>}
          <MonthNavigator monthStart={month} onMonthChange={setMonth} />
        </div>
      </header>
      {error && <Banner tone="error">{error} <button type="button" className="text-btn" onClick={() => void load()}>Retry</button></Banner>}
      {notice && <Banner tone="ok">{notice}</Banner>}
      {!goals ? !error && <p>Loading what you share…</p> : goals.length === 0 ? (
        <div className="panel empty">
          <span className="kind-icon"><Icon name="family" /></span>
          <h3>No goals are shared for {monthLabel(month)}</h3>
          <p>Choose which savings pots {partner.name} can see. Those they share show here too.</p>
          <a className="text-btn" href="#/settings/family">Choose what to share</a>
        </div>
      ) : (
        <section className="invest-section" aria-label="Shared goals"><h2>Shared goals</h2>
          <div className="invest-cards">{goals.map((goal) => <GoalCard key={goal.share} goal={goal} partner={partner.name} monthKey={monthKey} money={money} confirming={confirming} busy={busy} onAdd={() => { setNotice(''); setAdding(goal) }} onAsk={setConfirming} onRemove={(id) => void remove(id)} />)}</div>
        </section>
      )}
      {adding && days && <SharedSheet title={`Add towards ${adding.name}`} hint="This counts towards the goal here in Family. It moves no money and changes neither ledger." start={{ income: false, type: 'Groceries', note: '', amount: '', on: days.last }} first={days.first} last={days.last} currency={currency}
        onClose={() => setAdding(null)} onSave={async (draft) => { await family.addFamilyEntry(adding.share, draft); setAdding(null); setNotice('Added. You both see it here.'); void load() }} />}
    </section>
  )
}

function RemoveButton({ id, label, confirming, busy, onAsk, onRemove }: { id: string; label: string; confirming: string; busy: boolean; onAsk: (id: string) => void; onRemove: (id: string) => void }) {
  return confirming === id
    ? <button type="button" className="delete-confirm" disabled={busy} aria-label={`Confirm remove ${label}`} onClick={() => onRemove(id)}>Remove</button>
    : <button type="button" className="edit-icon" aria-label={`Remove ${label}`} onClick={() => onAsk(id)}><Icon name="trash" size={18} /></button>
}

function GoalCard({ goal, partner, monthKey, money, confirming, busy, onAdd, onAsk, onRemove }: {
  goal: FamilyGoal; partner: string; monthKey: string; money: Money; confirming: string; busy: boolean; onAdd: () => void; onAsk: (id: string) => void; onRemove: (id: string) => void
}) {
  const target = parsePaise(goal.target)
  const saved = goal.balance === null ? null : parsePaise(goal.balance)
  const percent = saved === null ? 0 : saved >= target ? 100 : saved <= 0n ? 0 : Number((saved * 100n) / target)
  return (
    <article className="invest-card family-card">
      <header>
        <span className="kind-icon"><Icon name={goal.icon} size={18} /></span>
        <div><strong>{goal.name}</strong><span>{goal.mine ? 'Yours' : `${partner}’s`}{goal.targetDate ? ` · by ${formatDate(goal.targetDate)}` : ''}</span></div>
      </header>
      {goal.balance === null ? <p>The goal is {money(goal.target)}.</p> : <>
        <div className="invest-value"><b>{money(goal.balance)}</b><span>of {money(goal.target)}{goal.balanceOn === todayIso() ? '' : ` on ${formatDate(goal.balanceOn)}`}</span></div>
        <div className="pot-bar" role="progressbar" aria-label={`${goal.name} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: `${percent}%` }} /></div>
      </>}
      {goal.fromPartner.length > 0 && <ul className="pot-parts">{goal.fromPartner.map((payment) => (
        <li key={payment.id}><span>{payment.note || 'Added towards the goal'}<small>{goal.mine ? partner : 'You'} · {formatDate(payment.on)}</small></span><span><b>{money(payment.amount)}</b>{(goal.mine || goal.canAdd) && <RemoveButton id={payment.id} label={payment.note || 'this amount'} confirming={confirming} busy={busy} onAsk={onAsk} onRemove={onRemove} />}</span></li>
      ))}</ul>}
      {addableDays(goal, monthKey) && <button type="button" className="text-btn" aria-label={`Add to ${goal.name}`} onClick={onAdd}>Add towards the goal</button>}
    </article>
  )
}
