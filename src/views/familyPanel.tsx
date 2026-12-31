import { useEffect, useState } from 'react'
import { Banner, Button, Field } from '../components/ui'
import { withDigits } from '../domain/lastFour'
import type { FamilyInvite, FamilyStatus, Share, ShareKind } from '../domain/family'
import { currentMonthStart, monthLabel } from '../lib/format'
import { plainError } from '../services/errors'
import * as family from '../services/family'
import type { Account, CardRow, LoanRow } from '../services/repository'
import * as api from '../services/repository'
import { SectionIcon } from './settings'
import { FamilyRules } from './familyLedger'
import { EverythingChoice } from './everythingChoice'

/** Invites waiting for an answer, under the bell and in Settings. */
export function InviteList({ invites, onAnswered }: { invites: FamilyInvite[]; onAnswered: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [everything, setEverything] = useState(true)
  const answer = async (invite: FamilyInvite, accept: boolean) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await family.answerInvite(invite.id, accept, everything)
    } catch (err) {
      setError(plainError(err))
    }
    await onAnswered().catch(() => undefined)
    setBusy(false)
  }
  return (
    <div className="family-invites">
      {error && <Banner tone="error">{error}</Banner>}
      {invites.map((invite) => (
        <article key={invite.id}>
          <p><strong>{invite.name}</strong> (@{invite.username}) wants to share one ledger with you. Nothing is shared until you accept.</p>
          <EverythingChoice checked={everything} name={invite.name} onChange={setEverything} />
          <details className="family-invite-rules">
            <summary>What {invite.name} can see and do</summary>
            <FamilyRules name={invite.name} />
          </details>
          <div className="row">
            <Button disabled={busy} onClick={() => void answer(invite, true)}>Accept</Button>
            <Button tone="ghost" disabled={busy} onClick={() => void answer(invite, false)}>Decline</Button>
          </div>
        </article>
      ))}
    </div>
  )
}

type Item = { kind: ShareKind; id: string; name: string }

/** Bills are shared without being chosen. What is owed on a loan is never shared, so loans have no choice about a balance. */
const GROUPS: { kind: ShareKind; label: string; balance: string }[] = [
  { kind: 'account', label: 'Accounts', balance: 'Show the balance' },
  { kind: 'card', label: 'Cards', balance: 'Show what is owed on it' },
  { kind: 'loan', label: 'Loans', balance: '' },
  { kind: 'pot', label: 'Savings pots', balance: 'Show how much is saved' },
]

export function FamilyPanel({ status, accounts, cards, loans, onStatus, onError, onInfo }: {
  status: FamilyStatus
  accounts: Account[]
  cards: CardRow[]
  loans: LoanRow[]
  /** Reads the status again. */
  onStatus: () => Promise<void>
  onError: (message: string) => void
  onInfo: (message: string) => void
}) {
  const { partner, sent, received } = status
  const [username, setUsername] = useState('')
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [shares, setShares] = useState<Share[] | null>(null)
  const [pots, setPots] = useState<Item[]>([])
  /** What an invite is sent with. */
  const [inviteWithAll, setInviteWithAll] = useState(true)
  /** Null while it is loading, or while the database cannot share everything. */
  const [everything, setEverything] = useState<boolean | null>(null)
  /** Whether Coming up is shared on its own. Null like the one above. */
  const [plans, setPlans] = useState<boolean | null>(null)

  useEffect(() => {
    setShares(null)
    if (!partner) return
    let active = true
    Promise.all([family.listShares(), api.listPots(), family.sharesEverything(), family.sharesPlans()]).then(([nextShares, book, all, comingUp]) => {
      if (!active) return
      setEverything(all)
      setPlans(comingUp)
      setShares(nextShares)
      setPots((book?.pots ?? []).filter((pot) => pot.status !== 'closed').map((pot) => ({ kind: 'pot', id: pot.id, name: pot.name })))
    }).catch((err) => active && onError(plainError(err)))
    return () => { active = false }
  }, [partner?.username])

  const run = async (change: () => Promise<unknown>, message: string) => {
    if (busy) return
    setBusy(true)
    onError('')
    try {
      await change()
      onInfo(message)
      await onStatus()
    } catch (err) {
      onError(plainError(err))
    } finally {
      setBusy(false)
    }
  }

  /** Shown at once, and put back to what is stored if it cannot be saved. */
  const save = async (next: Share[], change: () => Promise<unknown>) => {
    setBusy(true)
    onError('')
    setShares(next)
    try {
      await change()
    } catch (err) {
      onError(plainError(err))
      await onStatus().catch(() => undefined)
    }
    await family.listShares().then(setShares).catch(() => undefined)
    setBusy(false)
  }
  const toggle = (item: Item, share: Share | undefined) => {
    if (share) return void save(shares!.filter((other) => other.id !== share.id), () => family.removeShare(share.id))
    // An account, card or loan is shared whole. A pot starts with the least: only looking, from this month on. None shows its balance yet.
    const isPot = item.kind === 'pot'
    const added = { kind: item.kind, itemId: item.id, access: isPot ? 'view' as const : 'add' as const, from: isPot ? currentMonthStart() : null, to: null, showBalance: false }
    void save([...shares!, { ...added, id: item.id }], () => family.addShare(added))
  }
  const switchAll = async (on: boolean) => {
    if (busy) return
    setBusy(true)
    onError('')
    setEverything(on)
    try {
      await family.shareEverything(on)
    } catch (err) {
      onError(plainError(err))
      await family.sharesEverything().then(setEverything).catch(() => undefined)
    }
    await family.listShares().then(setShares).catch(() => undefined)
    setBusy(false)
  }
  const switchPlans = async (on: boolean) => {
    if (busy) return
    setBusy(true)
    onError('')
    setPlans(on)
    try {
      await family.sharePlans(on)
    } catch (err) {
      onError(plainError(err))
      setPlans(!on)
    }
    setBusy(false)
  }
  const change = (next: Share) => void save(shares!.map((share) => share.id === next.id ? next : share), () => family.changeShare(next))

  const items: Item[] = [
    ...accounts.map((account): Item => ({ kind: 'account', id: account.id, name: withDigits(account) })),
    ...cards.map((card): Item => ({ kind: 'card', id: card.id, name: withDigits(card) })),
    ...loans.map((loan): Item => ({ kind: 'loan', id: loan.id, name: withDigits(loan) })),
    ...pots,
  ]
  const chosen = (shares ?? []).filter((share) => share.kind !== 'bill').length
  const summary = partner ? `Linked with ${partner.name}${everything ? ' · you share everything' : chosen ? ` · you share bills and ${chosen} ${chosen === 1 ? 'item' : 'items'}` : ''}` : received.length ? 'You have an invite' : sent ? 'Invite sent' : 'Share one ledger with one other person'

  return (
    <details className="panel settings-card settings-disclosure" id="settings-family">
      <summary><SectionIcon name="family" /><span><strong>Family</strong><small>{summary}</small></span></summary>
      <div className="settings-disclosure-content family-settings">
        {!partner && <>
          {received.length > 0 && <InviteList invites={received} onAnswered={onStatus} />}
          <p>Link with one other person who uses Ledger. You both keep your own login and ledger. Family shows what you share in one list. Once they accept, this is shared by both of you:</p>
          <FamilyRules name="The other person" />
          {sent ? (
            <div className="family-sent">
              <p>You invited <strong>{sent.username}</strong>. If this person uses Ledger, they’ll see your invite under their bell. This changes when they accept. The invite closes after 30 days.</p>
              <Button tone="ghost" disabled={busy} onClick={() => void run(() => family.cancelInvite(sent.id), 'Invite cancelled.')}>Cancel invite</Button>
            </div>
          ) : (
            <form className="row" onSubmit={(event) => { event.preventDefault(); void run(() => family.inviteFamily(username, inviteWithAll), 'If this person uses Ledger, they’ll see your invite.').then(() => setUsername('')) }}>
              <Field label="Their username"><input value={username} autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={(event) => setUsername(event.target.value)} required /></Field>
              <Button type="submit" disabled={busy || !username.trim()}>Send invite</Button>
              <EverythingChoice checked={inviteWithAll} name="The other person" onChange={setInviteWithAll} />
            </form>
          )}
        </>}
        {partner && <>
          <p>You are linked with <strong>{partner.name}</strong> (username {partner.username}). {everything ? 'They see everything except what you mark as private.' : 'They see your bills and what you switch on here. Nothing tells them that anything else exists.'} To see what they see, turn on the Family switch at the top of the Ledger, Investments or Insights screen.</p>
          {everything !== null && shares && <EverythingChoice checked={everything} disabled={busy} name={partner.name} onChange={(on) => void switchAll(on)} />}
          {!shares ? <p>Loading what you share…</p> : items.length === 0 ? <p>Add an account, card, loan or savings pot first. Then you can share it here.</p> : GROUPS.map((group) => {
            const inGroup = items.filter((item) => item.kind === group.kind)
            return inGroup.length > 0 && (
              <fieldset key={group.kind} className="family-group" disabled={busy}>
                <legend>{group.label}</legend>
                {inGroup.map((item) => {
                  const share = shares.find((other) => other.kind === item.kind && other.itemId === item.id)
                  return (
                    <div key={item.id} className="family-item">
                      <label className="family-switch"><input type="checkbox" role="switch" checked={Boolean(share)} disabled={Boolean(everything) && item.kind !== 'pot'} onChange={() => toggle(item, share)} /><span>{item.name}</span></label>
                      {share && (item.kind === 'pot'
                        ? <ShareOptions share={share} name={item.name} balance={group.balance} onChange={change} />
                        : group.balance && <div className="family-options"><BalanceOption share={share} label={group.balance} onChange={change} /></div>)}
                    </div>
                  )
                })}
              </fieldset>
            )
          })}
          {shares && plans !== null && (
            <fieldset className="family-group" disabled={busy}>
              <legend>Lists</legend>
              <div className="family-item"><label className="family-switch"><input type="checkbox" role="switch" checked={plans || Boolean(everything)} disabled={Boolean(everything)} onChange={(event) => void switchPlans(event.target.checked)} /><span>Coming up</span></label></div>
            </fieldset>
          )}
          {shares && <p className="hint">Changes save as you make them. For each entry they see its type, note, amount and dates. Selecting an account or a card shares all its entries from every month. Only you can use it to pay. Selecting a loan shares its EMI, never what you owe. To keep something to yourself, tap the lock beside it.</p>}
          <div className="family-stop">
            {stopping ? <>
              <p>Stop sharing with {partner.name}? You both stop seeing each other’s items straight away. Your own ledger stays as it is, including anything {partner.name} added to it.</p>
              <div className="row">
                <Button tone="danger" disabled={busy} onClick={() => void run(() => family.stopFamily(), `You no longer share with ${partner.name}.`).then(() => setStopping(false))}>Stop sharing</Button>
                <Button tone="ghost" disabled={busy} onClick={() => setStopping(false)}>Keep sharing</Button>
              </div>
            </> : <Button tone="ghost" onClick={() => setStopping(true)}>Stop sharing with {partner.name}</Button>}
          </div>
        </>}
      </div>
    </details>
  )
}

function BalanceOption({ share, label, onChange }: { share: Share; label: string; onChange: (share: Share) => void }) {
  return <label className="family-balance"><input type="checkbox" checked={share.showBalance} onChange={(event) => onChange({ ...share, showBalance: event.target.checked })} /><span>{label}</span></label>
}

/** A savings pot is shared for some months, to look at or to add to. */
function ShareOptions({ share, name, balance, onChange }: { share: Share; name: string; balance: string; onChange: (share: Share) => void }) {
  const period = !share.from ? 'all' : share.to ? 'between' : 'from'
  const setPeriod = (next: string) => {
    const from = share.from ?? currentMonthStart()
    onChange({ ...share, from: next === 'all' ? null : from, to: next === 'between' ? (from > currentMonthStart() ? from : currentMonthStart()) : null })
  }
  return (
    <div className="family-options">
      <Field label="They"><select aria-label={`What they can do with ${name}`} value={share.access} onChange={(event) => onChange({ ...share, access: event.target.value as Share['access'] })}><option value="view">Can view</option><option value="add">Can add towards the goal</option></select></Field>
      <Field label="Period"><select aria-label={`Months shared for ${name}`} value={period} onChange={(event) => setPeriod(event.target.value)}><option value="from">From a month onwards</option><option value="between">Between two months</option><option value="all">Everything</option></select></Field>
      {share.from && <MonthSelect label={share.to ? 'First month' : 'From'} name={name} value={share.from} onChange={(from) => onChange({ ...share, from, to: share.to && share.to < from ? from : share.to })} />}
      {share.from && share.to && <MonthSelect label="Last month" name={name} value={share.to} onChange={(to) => onChange({ ...share, to, from: share.from! > to ? to : share.from })} />}
      <BalanceOption share={share} label={balance} onChange={onChange} />
    </div>
  )
}

const MONTHS = Array.from({ length: 12 }, (_, index) => monthLabel(`2026-${String(index + 1).padStart(2, '0')}-01`).split(' ')[0])

function MonthSelect({ label, name, value, onChange }: { label: string; name: string; value: string; onChange: (month: string) => void }) {
  const thisYear = Number(currentMonthStart().slice(0, 4))
  const year = Number(value.slice(0, 4))
  const first = Math.min(thisYear - 10, year)
  const years = Array.from({ length: Math.max(thisYear + 5, year) - first + 1 }, (_, index) => first + index)
  return (
    <div className="field family-month" role="group" aria-label={`${label} for ${name}`}>
      <span>{label}</span>
      <div>
        <select aria-label="Month" value={value.slice(5, 7)} onChange={(event) => onChange(`${value.slice(0, 4)}-${event.target.value}-01`)}>{MONTHS.map((month, index) => <option key={month} value={String(index + 1).padStart(2, '0')}>{month}</option>)}</select>
        <select aria-label="Year" value={year} onChange={(event) => onChange(`${event.target.value}-${value.slice(5)}`)}>{years.map((item) => <option key={item} value={item}>{item}</option>)}</select>
      </div>
    </div>
  )
}
