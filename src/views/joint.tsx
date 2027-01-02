import { useEffect, useState } from 'react'
import { Banner, Button, Field, MonthNavigator } from '../components/ui'
import { Icon } from '../components/icons'
import { leaveRef } from '../components/leaving'
import { entryBy, entryTitle, noteText, type JointEntry, type JointInvite, type JointNote, type JointStatus } from '../domain/joint'
import { withDigits } from '../domain/lastFour'
import { formatDate, monthLabel, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import * as joint from '../services/joint'
import type { Account } from '../services/repository'

type Money = (value: string) => string

/** Invites to use an account together, under the bell. */
export function JointInvites({ invites, onAnswered }: { invites: JointInvite[]; onAnswered: (accepted: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const answer = async (invite: JointInvite, accept: boolean) => {
    if (busy) return
    setBusy(true)
    setError('')
    let accepted = false
    try {
      await joint.answerJointInvite(invite.id, accept)
      accepted = accept
    } catch (err) {
      setError(plainError(err))
    }
    await onAnswered(accepted).catch(() => undefined)
    setBusy(false)
  }
  return (
    <div className="family-invites">
      {error && <Banner tone="error">{error}</Banner>}
      {invites.map((invite) => (
        <article key={invite.id} aria-label={`Invite to ${invite.account}`}>
          <p className="family-invite-from"><strong>{invite.name}</strong> wants to use <strong>{invite.account}</strong> with you as a joint account <small>@{invite.username}</small></p>
          <p>Accept and you both see its balance and everything on it from the 1st of this month, and can both add to it. Each of you changes only your own entries.{!invite.linked && ` It also links you with ${invite.name} in Family, where only this account is shared until either of you chooses more.`}</p>
          <div className="row">
            <Button disabled={busy} onClick={() => void answer(invite, true)}>Accept</Button>
            <Button tone="ghost" disabled={busy} onClick={() => void answer(invite, false)}>Decline</Button>
          </div>
        </article>
      ))}
    </div>
  )
}

const FIRST_NOTES = 6

/** What the other person did on joint accounts, newest first. Tapping one opens that account. */
export function JointNotes({ notes, fresh, money, onOpen }: { notes: JointNote[]; /** The ids of those not seen before the bell was opened. */ fresh: Set<string>; money: Money; onOpen: (note: JointNote) => void }) {
  const [all, setAll] = useState(false)
  const shown = all ? notes : notes.slice(0, Math.max(FIRST_NOTES, fresh.size))
  return <>
    <ul className="joint-notes">
      {shown.map((note) => (
        <li key={note.id}>
          <button type="button" className={fresh.has(note.id) ? 'is-new' : undefined} onClick={() => onOpen(note)}>
            <span className="kind-icon"><Icon name="family" size={18} /></span>
            <span><span><strong>{note.by}</strong> {noteText(note, money)}</span><small>{fresh.has(note.id) && <b>New · </b>}{note.on ? `For ${formatDate(note.on)}` : formatDate(note.at)}</small></span>
          </button>
        </li>
      ))}
    </ul>
    {notes.length > shown.length && <button type="button" className="text-btn" onClick={() => setAll(true)}>Show {notes.length - shown.length} more</button>}
  </>
}

/** Everything on a joint account in a month, by both people. `changes` goes up when it may have changed. */
export function JointEntriesSheet({ account, start, changes, covered, money, onAdd, onClose }: { account: Account; start: string; changes: number; /** True while the entry form is open on top. */ covered: boolean; money: Money; onAdd?: () => void; onClose: () => void }) {
  const [month, setMonth] = useState(start)
  const [entries, setEntries] = useState<JointEntry[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    joint.listJointEntries(account.id, month)
      .then((next) => { if (active) { setEntries(next); setError('') } })
      .catch((err) => { if (active) { setEntries(null); setError(plainError(err, 'The entries could not be loaded.')) } })
    return () => { active = false }
  }, [account.id, month, changes])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !covered) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, covered])
  const name = withDigits(account)
  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
      <div className="sheet joint-entries" role="dialog" aria-modal="true" aria-label={`Entries on ${name}`} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>{name}</h2><p>{account.joint ? `Joint with ${account.joint.name}. Both of you see this list.` : 'This account was joint.'}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <div className="joint-body">
          <div className="joint-month"><MonthNavigator monthStart={month} onMonthChange={(next) => { setEntries(null); setMonth(next) }} />{onAdd && <Button onClick={onAdd}>Add entry</Button>}</div>
          {error && <Banner tone="error">{error}</Banner>}
          {!entries ? !error && <p role="status">Loading the entries…</p> : entries.length === 0 ? <p>Nothing on this account in {monthLabel(month)}.</p> : (
            <ul>
              {entries.map((entry) => {
                const late = entry.waiting && !entry.income && entry.on < todayIso()
                return (
                  <li key={`${entry.kind}-${entry.id}`}>
                    <div><strong>{entryTitle(entry)}</strong>{entry.note && entry.note.trim().toLowerCase() !== entry.name.trim().toLowerCase() && <span>{entry.note}</span>}
                      <span>{[entryBy(entry), formatDate(entry.on)].filter(Boolean).join(' · ')}{entry.waiting && <i className={late ? 'is-late' : undefined}> · {entry.income ? 'Expected' : late ? 'Overdue' : 'To pay'}</i>}{entry.private && entry.mine && ' · Private'}</span></div>
                    <b className={entry.income ? 'amount-pos' : undefined}>{entry.income ? '+' : ''}{money(entry.amount)}</b>
                  </li>
                )
              })}
            </ul>
          )}
          <p className="hint">You can change your own entries under Activity.</p>
        </div>
      </div>
    </div>
  )
}

/** The part of an account's form about using it together. `invite` holds the username typed, or null while the switch is off. */
export function JointFields({ account, status, invite, onInvite, onChanged, onError }: {
  account: Account | null
  status: JointStatus
  invite: string | null
  onInvite: (username: string | null) => void
  /** Something was stopped or cancelled, which closes the form. */
  onChanged: (message: string) => Promise<void>
  onError: (message: string) => void
}) {
  const [stopping, setStopping] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = async (change: () => Promise<void>, message: string) => {
    if (busy) return
    setBusy(true)
    onError('')
    try {
      await change()
      await onChanged(message)
    } catch (err) {
      onError(plainError(err))
      setBusy(false)
    }
  }
  const sent = status.sent.find((item) => item.account === account?.id)
  const { joint: together } = account ?? {}
  if (account && together) {
    return (
      <div className="joint-fields">
        <strong>Joint with {together.name}</strong>
        {stopping ? <>
          <p>{together.mine
            ? `Stop sharing ${account.name} with ${together.name}? It stays in your ledger with the same balance. What ${together.name} added becomes one amount for each month, without details.`
            : `Stop using ${account.name}? It no longer counts in your totals. Your own entries stay in your ledger. ${together.name} keeps the account with the same balance, and sees what you added as one amount for each month.`}</p>
          <div className="row">
            <Button type="button" tone="danger" disabled={busy} onClick={() => void run(() => joint.stopJoint(account.id), `${account.name} is no longer joint.`)}>Stop sharing</Button>
            <Button type="button" tone="ghost" disabled={busy} onClick={() => setStopping(false)}>Keep it joint</Button>
          </div>
        </> : <>
          <p>You both see its balance and its entries from {monthLabel(together.since)}, and can both add to it.{together.mine ? ' Only you can change its name, number and opening balance.' : ` Only ${together.name} can change its name, number and opening balance.`}</p>
          <div className="row"><Button type="button" tone="ghost" onClick={() => setStopping(true)}>Stop sharing this account</Button></div>
        </>}
      </div>
    )
  }
  if (account && sent) {
    return (
      <div className="joint-fields">
        <strong>You invited {sent.username}</strong>
        <p>If this person uses Ledger, they’ll see your invite under their bell. The account becomes joint when they accept. The invite closes after 30 days.</p>
        <div className="row"><Button type="button" tone="ghost" disabled={busy} onClick={() => void run(() => joint.cancelJointInvite(sent.id), 'Invite cancelled.')}>Cancel invite</Button></div>
      </div>
    )
  }
  if (account && !account.enabled) return null
  return (
    <div className="joint-fields">
      <label className="family-switch"><input type="checkbox" role="switch" checked={invite !== null} onChange={(event) => onInvite(event.target.checked ? '' : null)} /><span>Joint account</span></label>
      {invite === null ? <p>Use this account together with your partner.</p> : <>
        <Field label="Their username"><input value={invite} autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={(event) => onInvite(event.target.value)} /></Field>
        <p>They get an invite with the name of this account. Once they accept, you both see its balance and its entries from the 1st of that month, and can both add to it. What was there before shows to them as one opening amount.</p>
        <p>If you two are not linked in Family yet, accepting links you there too, and shares only this account.</p>
      </>}
    </div>
  )
}
