import { useEffect, useState } from 'react'
import { Button, Field } from '../components/ui'
import { Icon, kindIcon } from '../components/icons'
import { isSubscription, repeatsOn, type RecurringRule } from '../domain/recurring'
import { formatDate, parsePositiveAmount, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import type { Account, CardRow } from '../services/repository'
import * as api from '../services/repository'
import { Pencil, SectionIcon, Trash } from './settings'

export const ended = (rule: RecurringRule) => rule.endDate !== null && rule.endDate < todayIso()

export function RecurringPanel({ rules: all, onRules, accounts, cards, money, onError, onInfo }: { rules: RecurringRule[]; onRules: (rules: RecurringRule[]) => void; accounts: Account[]; cards: CardRow[]; money: (value: string) => string; onError: (message: string) => void; onInfo: (message: string) => void }) {
  // Subscriptions have their own list.
  const rules = all.filter((rule) => !isSubscription(rule))
  const [holdings, setHoldings] = useState<Map<string, string>>(new Map())
  const [draft, setDraft] = useState<RecurringRule | null>(null)
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api.listInvestments().then((list) => setHoldings(new Map((list ?? []).map((item) => [item.id, item.name])))).catch(() => undefined)
  }, [])

  const run = async (change: () => Promise<void>, message: string) => {
    if (busy) return
    setBusy(true)
    onError('')
    try {
      await change()
      setDraft(null)
      setConfirm('')
      onInfo(message)
      onRules(await api.listRecurring() ?? [])
    } catch (err) {
      onError(plainError(err))
    } finally {
      setBusy(false)
    }
  }
  const save = (rule: RecurringRule) => {
    const amount = parsePositiveAmount(rule.amount)
    if (!amount) return onError('Enter an amount greater than zero.')
    if (rule.cadence === 'monthly' && !(Number.isInteger(rule.dayOfMonth) && rule.dayOfMonth! >= 1 && rule.dayOfMonth! <= 31)) return onError('Choose a day from 1 to 31.')
    void run(() => api.changeRecurring({ ...rule, amount }), 'Recurring entry updated.')
  }
  const active = rules.filter((rule) => rule.enabled && !ended(rule)).length

  return (
    <details className="panel settings-card settings-disclosure" id="settings-recurring">
      <summary><SectionIcon name="repeat" /><span><strong>Recurring entries</strong><small>{rules.length === 0 ? 'Rent, SIPs, salary and other monthly entries' : `${active} active${rules.length > active ? ` · ${rules.length - active} paused or ended` : ''}`}</small></span></summary>
      <div className="settings-disclosure-content">
        <p>To add one, make an entry on the Ledger screen and tick “Repeat every month”. Loans and subscriptions repeat by themselves. They have their own lists below, with their end dates.</p>
        <div className="settings-record-grid">
          {rules.map((rule) => {
            const name = rule.notes || rule.name
            const place = cards.find((card) => card.id === rule.cardId)?.name ?? accounts.find((account) => account.id === rule.accountId)?.name
            const editing = draft?.id === rule.id
            const set = (patch: Partial<RecurringRule>) => setDraft((current) => current && { ...current, ...patch })
            return (
              <article key={rule.id} className={`settings-record${editing ? ' is-editing' : ''}${rule.enabled ? '' : ' is-archived'}`}>
                {editing ? (
                  <form className="settings-account-editor" onSubmit={(event) => { event.preventDefault(); save(draft) }}>
                    <Field label="Amount"><input inputMode="decimal" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /></Field>
                    {rule.cadence === 'monthly' && <Field label="Day of the month"><input type="number" min={1} max={31} value={draft.dayOfMonth ?? ''} onChange={(event) => set({ dayOfMonth: event.target.value ? Number(event.target.value) : null })} /></Field>}
                    {rule.cardId
                      ? <Field label="Card"><select value={draft.cardId ?? ''} onChange={(event) => set({ cardId: event.target.value })}>{cards.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}</select></Field>
                      : <Field label="Account"><select value={draft.accountId ?? ''} onChange={(event) => set({ accountId: event.target.value || null })}>{!rule.accountId && <option value="">Choose an account</option>}{accounts.filter((account) => account.enabled || account.id === rule.accountId).map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></Field>}
                    <Field label="End date (optional)"><input type="date" value={draft.endDate ?? ''} onChange={(event) => set({ endDate: event.target.value || null })} /></Field>
                    <Field label="What’s this for? (optional)"><input value={draft.notes ?? ''} onChange={(event) => set({ notes: event.target.value })} /></Field>
                    <label className="settings-option settings-account-enabled"><input type="checkbox" checked={draft.enabled} onChange={(event) => set({ enabled: event.target.checked })} /><span>Add this every {rule.cadence === 'weekly' ? 'week' : rule.cadence === 'yearly' ? 'year' : 'month'}. Untick to pause it.</span></label>
                    <p className="hint settings-account-enabled">Nothing is added after the end date. Changes apply from today on. Entries you have confirmed stay as they are.</p>
                    <div className="settings-account-actions"><Button type="button" tone="ghost" onClick={() => setDraft(null)}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button></div>
                  </form>
                ) : <>
                  <span className="kind-icon"><Icon name={rule.kind === 'income' ? 'income' : kindIcon(rule.name)} size={18} /></span>
                  <div><strong>{name}</strong><span>{[!rule.enabled ? 'Paused' : ended(rule) ? `Ended ${formatDate(rule.endDate!)}` : repeatsOn(rule), holdings.get(rule.investmentId ?? ''), place, rule.enabled && !ended(rule) && rule.endDate && `until ${formatDate(rule.endDate)}`].filter(Boolean).join(' · ')}</span></div>
                  <b>{rule.kind === 'income' ? '+' : ''}{money(rule.amount)}</b>
                  <Pencil label={`Edit ${name}`} onClick={() => setDraft({ ...rule })} />
                  <Trash label={`Stop ${name}`} confirm={confirm === rule.id} onAsk={() => setConfirm(rule.id)} onConfirm={() => void run(() => api.removeRecurring(rule.id), `${name} will no longer repeat. Confirmed entries were kept.`)} />
                </>}
              </article>
            )
          })}
        </div>
      </div>
    </details>
  )
}
