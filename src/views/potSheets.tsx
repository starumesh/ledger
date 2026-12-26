import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Field, FormError } from '../components/ui'
import { Icon } from '../components/icons'
import { formatPaise, parsePaise } from '../domain/money'
import { POT_ICONS, accountUse, kindName, unlockWarning, type Pot, type PotFigures, type PotHolding } from '../domain/pots'
import { nextOnDay } from '../domain/recurring'
import { formatDate, monthLabel, parsePositiveAmount, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import { setMoneyAside, type PotData } from '../services/potData'
import type { Account } from '../services/repository'
import * as api from '../services/repository'

const amountOf = (text: string) => parsePositiveAmount(text.replace(/[,\s₹]/g, ''))

function PotDialog({ title, about, errors, busy, submit, onSubmit, onClose, extra, children }: {
  title: string; about: string; errors: string[]; busy: boolean; submit: string; onSubmit: () => void; onClose: () => void; extra?: ReactNode; children: ReactNode
}) {
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => { if (errors.length) form.current?.scrollTo({ top: 0 }) }, [errors])
  return (
    <div className="sheet-back" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>{title}</h2><p>{about}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form ref={form} className="entry-form" onSubmit={(event: FormEvent) => { event.preventDefault(); if (!busy) onSubmit() }}>
          <FormError errors={errors} />
          {children}
          <div className="entry-sheet-actions">
            {extra}
            <Button type="button" tone="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? 'Saving…' : submit}</Button>
          </div>
        </form>
      </div>
    </div>
  )
}

/** Runs a change and reports it, or keeps the form open with what went wrong. */
function useSave(onSaved: (message: string) => void) {
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const save = async (change: () => Promise<unknown>, message: string, failure: string) => {
    setBusy(true)
    setErrors([])
    try {
      await change()
      onSaved(message)
    } catch (err) {
      setErrors([plainError(err, failure)])
      setBusy(false)
    }
  }
  return { errors, setErrors, busy, save }
}

/** Adds a pot or changes one. */
export function PotSheet({ pot, saved, accounts, onClose, onSaved }: { pot: Pot | null; saved: bigint; accounts: Account[]; onClose: () => void; onSaved: (message: string) => void }) {
  const today = todayIso()
  const [draft, setDraft] = useState({
    name: pot?.name ?? '', icon: pot?.icon ?? 'target', target: pot?.target ?? '', targetDate: pot?.targetDate ?? '',
    monthly: pot?.monthlyAmount ?? '', day: String(pot?.monthlyDay ?? '1'), account: pot?.monthlyAccountId ?? (accounts.length === 1 ? accounts[0].id : ''),
  })
  const [asking, setAsking] = useState(false)
  const { errors, setErrors, busy, save } = useSave(onSaved)
  const set = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }))

  const submit = () => {
    const name = draft.name.trim()
    const target = amountOf(draft.target)
    const monthly = draft.monthly.trim() ? amountOf(draft.monthly) : ''
    const day = Number(draft.day)
    const problems = [
      !name && 'Enter a name for the pot.',
      !target && 'Enter a target amount greater than zero.',
      draft.targetDate && draft.targetDate < today && draft.targetDate !== pot?.targetDate && 'The target date cannot be in the past.',
      monthly === null && 'Enter a valid monthly amount, or leave it empty.',
      monthly && !(Number.isInteger(day) && day >= 1 && day <= 31) && 'Choose a day from 1 to 31.',
      monthly && !draft.account && 'Choose the account the monthly amount comes from.',
    ].filter((item): item is string => Boolean(item))
    if (problems.length || !target || monthly === null) return setErrors(problems)
    // Months already waiting stay when the day changes. A pot that has not started asking yet starts afresh.
    const monthlyFrom = !monthly ? '' : !pot?.monthlyFrom || pot.monthlyFrom > today ? nextOnDay(day, today) : day === pot.monthlyDay ? pot.monthlyFrom : `${pot.monthlyFrom.slice(0, 7)}-01`
    const retargeted = !pot || parsePaise(target) !== parsePaise(pot.target)
    void save(() => api.savePot({
      id: pot?.id, name, icon: draft.icon, target, targetDate: draft.targetDate, monthlyAmount: monthly, monthlyDay: day, monthlyAccountId: draft.account || null, monthlyFrom,
      status: pot?.status === 'achieved' && parsePaise(target) <= saved ? 'achieved' : 'saving', keepSaving: !retargeted && Boolean(pot?.keepSaving),
    }), pot ? `${name} updated.` : `${name} added. Set money aside for it, or link an investment.`, 'This pot could not be saved. Check your connection and try again.')
  }

  return (
    <PotDialog title={pot ? 'Edit pot' : 'Add pot'} about={pot ? 'Change its goal or its monthly amount.' : 'A pot sets aside money you already have for one goal.'} errors={errors} busy={busy} submit={pot ? 'Save changes' : 'Add pot'} onSubmit={submit} onClose={onClose}
      extra={pot && <div className="invest-delete">{asking
        ? <button type="button" className="delete-confirm" disabled={busy} onClick={() => void save(() => api.deletePot(pot.id), `${pot.name} deleted. Everything in it is free again.`, 'This pot could not be deleted. Check your connection and try again.')}>Yes, delete</button>
        : <button type="button" className="edit-icon" aria-label="Delete pot" title="Delete" onClick={() => setAsking(true)}><Icon name="trash" size={18} /></button>}</div>}>
      <Field label="What is it for?"><input placeholder="e.g. Goa trip" value={draft.name} onChange={(event) => set({ name: event.target.value })} /></Field>
      <fieldset className="pot-icons"><legend>Icon</legend>{POT_ICONS.map((item) => (
        <label key={item.id} title={item.label}><input type="radio" name="pot-icon" checked={draft.icon === item.id} onChange={() => set({ icon: item.id })} /><Icon name={item.id} /><span className="sr-only">{item.label}</span></label>
      ))}</fieldset>
      <div className="pot-pair">
        <Field label="Target amount"><input inputMode="decimal" placeholder="e.g. 100000" value={draft.target} onChange={(event) => set({ target: event.target.value })} /></Field>
        <Field label="Target date (optional)"><input type="date" min={today} value={draft.targetDate} onChange={(event) => set({ targetDate: event.target.value })} /></Field>
      </div>
      <fieldset className="invest-figures">
        <legend>Monthly amount (optional)</legend>
        <Field label="Amount"><input inputMode="decimal" placeholder="e.g. 5000" value={draft.monthly} onChange={(event) => set({ monthly: event.target.value })} /></Field>
        <Field label="Day of the month"><input type="number" min={1} max={31} value={draft.day} onChange={(event) => set({ day: event.target.value })} /></Field>
        <Field label="From account"><select value={draft.account} onChange={(event) => set({ account: event.target.value })}>{!accounts.some((account) => account.id === draft.account) && <option value={draft.account}>{draft.account ? 'An account you no longer use' : 'Choose'}</option>}{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></Field>
        <p className="hint">It appears under To confirm on the Ledger each month. Nothing is set aside until you confirm it.</p>
      </fieldset>
      {asking && <p className="invest-delete-note" role="status">Delete {pot?.name} and its history? Its money becomes free to spend. Your entries and investments stay as they are.</p>}
    </PotDialog>
  )
}

/** Sets money aside for a pot. With `month`, it is that month's amount. */
export function SetAsideSheet({ pot, data, accounts, month = '', amount: suggested = '', accountId = '', money, onClose, onSaved }: {
  pot: Pot; data: PotData; accounts: Account[]; month?: string; amount?: string; accountId?: string; money: (value: string) => string; onClose: () => void; onSaved: (message: string) => void
}) {
  const uses = accounts.map((account) => ({ account, use: accountUse(account.id, data.balances, data.book) }))
  const largest = uses.reduce<(typeof uses)[number] | undefined>((most, item) => (!most || item.use.free > most.use.free ? item : most), undefined)
  const [from, setFrom] = useState(accounts.some((account) => account.id === accountId) ? accountId : largest?.account.id ?? '')
  const [amount, setAmount] = useState(suggested)
  const { errors, setErrors, busy, save } = useSave(onSaved)
  const chosen = uses.find((item) => item.account.id === from)

  const submit = () => {
    const value = amountOf(amount)
    if (!chosen) return setErrors([accounts.length ? 'Choose an account.' : 'Add an account in Settings first.'])
    if (!value) return setErrors(['Enter an amount greater than zero.'])
    if (parsePaise(value) > chosen.use.free) return setErrors([`${chosen.account.name} has ${money(formatPaise(chosen.use.free))} free to spend. Enter that or less.`])
    void save(() => setMoneyAside(pot.id, from, value, month), `${money(value)} from ${chosen.account.name} set aside for ${pot.name}.`, 'This money could not be set aside. Check your connection and try again.')
  }

  return (
    <PotDialog title={`Set aside for ${pot.name}`} about={month ? `Your amount for ${monthLabel(month)}.` : 'The money stays in your account. It is only marked for this goal.'} errors={errors} busy={busy} submit="Set aside" onSubmit={submit} onClose={onClose}>
      <Field label="From"><select value={from} onChange={(event) => setFrom(event.target.value)}>{!accounts.length && <option value="">No accounts yet</option>}{uses.map(({ account, use }) => <option key={account.id} value={account.id}>{account.name} · {money(formatPaise(use.free))} free</option>)}</select></Field>
      <Field label="Amount"><input inputMode="decimal" placeholder="0.00" autoFocus value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
      {chosen && <p className="hint">{chosen.account.name} holds {money(formatPaise(chosen.use.balance))}{chosen.use.setAside > 0n ? `, with ${money(formatPaise(chosen.use.setAside))} already set aside` : ''}.</p>}
    </PotDialog>
  )
}

/** Takes money out of a pot, or moves it to another one. */
export function TakeOutSheet({ pot, figures, others, accountName, money, onClose, onSaved }: {
  pot: Pot; figures: PotFigures; others: Pot[]; accountName: (id: string) => string; money: (value: string) => string; onClose: () => void; onSaved: (message: string) => void
}) {
  const [from, setFrom] = useState(figures.accounts[0]?.accountId ?? '')
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const { errors, setErrors, busy, save } = useSave(onSaved)
  const held = figures.accounts.find((item) => item.accountId === from)?.amount ?? 0n
  const other = others.find((item) => item.id === to)

  const submit = () => {
    const value = amountOf(amount)
    if (!value) return setErrors(['Enter an amount greater than zero.'])
    if (parsePaise(value) > held) return setErrors([`${pot.name} has ${money(formatPaise(held))} from ${accountName(from)}. Enter that or less.`])
    void save(() => api.takeFromPot(pot.id, from, value, { toPotId: to || undefined }), other ? `${money(value)} moved from ${pot.name} to ${other.name}.` : `${money(value)} taken out of ${pot.name}. It is free to spend in ${accountName(from)}.`, 'This money could not be taken out. Check your connection and try again.')
  }

  return (
    <PotDialog title={`Take out of ${pot.name}`} about="Free the money, or move it to another pot." errors={errors} busy={busy} submit={other ? 'Move' : 'Take out'} onSubmit={submit} onClose={onClose}>
      <Field label="Set aside from"><select value={from} onChange={(event) => setFrom(event.target.value)}>{figures.accounts.map((item) => <option key={item.accountId} value={item.accountId}>{accountName(item.accountId)} · {money(formatPaise(item.amount))}</option>)}</select></Field>
      <Field label="Amount"><input inputMode="decimal" placeholder="0.00" autoFocus value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
      <Field label="Where it goes"><select value={to} onChange={(event) => setTo(event.target.value)}><option value="">Free to spend again</option>{others.map((item) => <option key={item.id} value={item.id}>To {item.name}</option>)}</select></Field>
      <p className="hint">The money is in {accountName(from)} either way.</p>
    </PotDialog>
  )
}

/** Chooses the investments that count towards a pot. */
export function LinkSheet({ pot, data, holdings, money, onClose, onSaved }: { pot: Pot; data: PotData; holdings: PotHolding[]; money: (value: string) => string; onClose: () => void; onSaved: (message: string) => void }) {
  const linked = holdings.filter((holding) => data.book.links.get(holding.investment.id) === pot.id).map((holding) => holding.investment.id)
  const [picked, setPicked] = useState(linked)
  const { errors, busy, save } = useSave(onSaved)
  const listed = holdings.filter((holding) => holding.investment.enabled || linked.includes(holding.investment.id))
  const added = picked.filter((id) => !linked.includes(id))
  const removed = linked.filter((id) => !picked.includes(id))

  return (
    <PotDialog title={`Investments for ${pot.name}`} about="Each one counts at its latest value, and to one pot at a time." errors={errors} busy={busy} submit="Save"
      onSubmit={() => void save(async () => { await api.linkInvestmentsToPot(added, pot.id); await api.linkInvestmentsToPot(removed, null) }, `Investments for ${pot.name} updated.`, 'These investments could not all be saved. Check your connection and try again.')} onClose={onClose}>
      {!listed.length ? <p>You have no investments yet. Add one on this screen first, then link it here.</p> : <ul className="invest-picks pot-picks">{listed.map(({ investment, value }) => {
        const elsewhere = data.book.pots.find((item) => item.id !== pot.id && item.id === data.book.links.get(investment.id))
        const chosen = picked.includes(investment.id)
        const warning = unlockWarning(investment, pot.targetDate)
        return (
          <li key={investment.id}><label>
            <input type="checkbox" checked={chosen} onChange={(event) => setPicked(event.target.checked ? [...picked, investment.id] : picked.filter((id) => id !== investment.id))} />
            <span>{investment.name}<small>{kindName(investment)}{investment.enabled ? '' : ' · closed'}{elsewhere ? chosen ? ` · moves here from ${elsewhere.name}` : ` · in ${elsewhere.name}` : ''}</small>
              {warning && <small className="pot-warning">{warning === 'too-late' ? `Unlocks on ${formatDate(investment.maturesOn)}, after your target date of ${formatDate(pot.targetDate)}.` : 'Has no maturity date, so check that it unlocks before your target date.'}</small>}</span>
            <b>{money(formatPaise(value))}</b>
          </label></li>
        )
      })}</ul>}
    </PotDialog>
  )
}
