import { useEffect, useState } from 'react'
import { Banner, Button, Field } from '../components/ui'
import { withDigits } from '../domain/lastFour'
import type { FamilyInvite, FamilyStatus, Share, ShareKind } from '../domain/family'
import { plainError } from '../services/errors'
import * as family from '../services/family'
import type { Account, CardRow, LoanRow } from '../services/repository'
import * as api from '../services/repository'
import { SectionIcon } from './settings'
import { FamilyRules } from './familyLedger'
import { EverythingChoice } from './everythingChoice'

/** Invites waiting for an answer, under the bell and in Settings. Accepting shares nothing back. */
export function InviteList({ invites, onAnswered }: { invites: FamilyInvite[]; onAnswered: (accepted: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const answer = async (invite: FamilyInvite, accept: boolean) => {
    if (busy) return
    setBusy(true)
    setError('')
    let accepted = false
    try {
      await family.answerInvite(invite.id, accept)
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
        <article key={invite.id}>
          <p className="family-invite-from"><strong>{invite.name}</strong> wants to share their ledger with you <small>@{invite.username}</small></p>
          <p>Accept to see what {invite.name} shares. Nothing of yours is shared unless you choose to share back.</p>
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
  { kind: 'account', label: 'Accounts', balance: 'Show balance' },
  { kind: 'card', label: 'Cards', balance: 'Show owed' },
  { kind: 'loan', label: 'Loans', balance: '' },
  { kind: 'pot', label: 'Savings pots', balance: 'Show amount' },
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
  const [inviteWithAll, setInviteWithAll] = useState(true)
  /** Null while it is loading, or while the database cannot share everything. */
  const [everything, setEverything] = useState<boolean | null>(null)
  /** Whether Coming up is shared on its own. Null like the one above. */
  const [plans, setPlans] = useState<boolean | null>(null)
  /** Whether bills are shared on their own. Null like the ones above. */
  const [bills, setBills] = useState<boolean | null>(null)

  useEffect(() => {
    setShares(null)
    if (!partner) return
    let active = true
    Promise.all([family.listShares(), api.listPots(), family.sharesEverything(), family.sharesPlans(), family.sharesBills()]).then(([nextShares, book, all, comingUp, ownBills]) => {
      if (!active) return
      setEverything(all)
      setPlans(comingUp)
      setBills(ownBills)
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
    // Shared whole. The balance shows only once it is ticked.
    const added = { kind: item.kind, itemId: item.id, access: 'add' as const, from: null, to: null, showBalance: false }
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
  const switchList = async (on: boolean, show: (on: boolean) => void, store: (on: boolean) => Promise<void>) => {
    if (busy) return
    setBusy(true)
    onError('')
    show(on)
    try {
      await store(on)
    } catch (err) {
      onError(plainError(err))
      show(!on)
    }
    setBusy(false)
  }
  const change = (next: Share) => void save(shares!.map((share) => share.id === next.id ? next : share), () => family.changeShare(next))

  const items: Item[] = [
    ...accounts.filter((account) => !account.joint).map((account): Item => ({ kind: 'account', id: account.id, name: withDigits(account) })),
    ...cards.filter((card) => !card.joint && !card.wasJoint).map((card): Item => ({ kind: 'card', id: card.id, name: withDigits(card) })),
    ...loans.map((loan): Item => ({ kind: 'loan', id: loan.id, name: withDigits(loan) })),
    ...pots,
  ]
  const together = accounts.filter((account) => account.joint).map((account) => account.name)
  const sharedCards = cards.filter((card) => card.joint).map((card) => card.name)
  // A database that always shares bills has no choice about them.
  const chosen = (shares ?? []).filter((share) => share.kind !== 'bill').length + (plans ? 1 : 0) + (bills !== false ? 1 : 0)
  const sharing = !shares ? '' : everything ? ', sharing everything' : chosen ? `, sharing ${chosen} ${chosen === 1 ? 'item' : 'items'}` : ', sharing nothing'
  const summary = partner ? `Linked with ${partner.name}${sharing}` : received.length ? 'You have an invite' : sent ? 'Invite sent' : 'Share your ledger with one other person'

  return (
    <details className="panel settings-card settings-disclosure" id="settings-family">
      <summary><SectionIcon name="family" /><span><strong>Family</strong><small>{summary}</small></span></summary>
      <div className="settings-disclosure-content family-settings">
        {!partner && <>
          {received.length > 0 ? <InviteList invites={received} onAnswered={onStatus} /> : sent ? (
            <div className="family-sent">
              <p>You invited <strong>{sent.username}</strong>. If this person uses Ledger, they’ll see your invite under their bell. This changes when they accept. The invite closes after 30 days.</p>
              <Button tone="ghost" disabled={busy} onClick={() => void run(() => family.cancelInvite(sent.id), 'Invite cancelled.')}>Cancel invite</Button>
            </div>
          ) : <>
            <p>Share your ledger with one other person. They can choose to share theirs back.</p>
            <form className="row" onSubmit={(event) => { event.preventDefault(); void run(() => family.inviteFamily(username, inviteWithAll), 'If this person uses Ledger, they’ll see your invite.').then(() => setUsername('')) }}>
              <Field label="Their username"><input value={username} autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={(event) => setUsername(event.target.value)} required /></Field>
              <Button type="submit" disabled={busy || !username.trim()}>Send invite</Button>
              <EverythingChoice checked={inviteWithAll} name="The other person" onChange={setInviteWithAll} />
            </form>
          </>}
          <details className="family-how">
            <summary>How sharing works</summary>
            <FamilyRules name={received[0]?.name ?? 'The other person'} />
          </details>
        </>}
        {partner && <>
          <p>You are linked with <strong>{partner.name}</strong> (username {partner.username}). {everything ? 'They see everything except what you mark as private and any savings pot switched off here.' : 'They see only what you switch on here. Nothing tells them that anything else exists.'} To see what they see, turn on the Family switch at the top of the Ledger, Investments or Insights screen.</p>
          {everything !== null && shares && <EverythingChoice linked checked={everything} disabled={busy} name={partner.name} onChange={(on) => void switchAll(on)} />}
          {together.length > 0 && <p className="hint">{together.join(', ')} {together.length === 1 ? 'is a joint account, so it always shows' : 'are joint accounts, so they always show'} to both of you, with the balance and every entry. You can stop that under Accounts.</p>}
          {sharedCards.length > 0 && <p className="hint">{sharedCards.join(', ')} {sharedCards.length === 1 ? 'is a shared credit card, so it always shows' : 'are shared credit cards, so they always show'} to both of you, with the bill and every entry. You can stop that under Credit cards.</p>}
          <div className="family-groups">
          {!shares ? <p>Loading what you share…</p> : items.length === 0 ? <p>Add an account, card, loan or savings pot first. Then you can share it here.</p> : GROUPS.map((group) => {
            const inGroup = items.filter((item) => item.kind === group.kind)
            // Sharing everything leaves nothing to choose about a loan, and only the balance of an account or card.
            return inGroup.length > 0 && !(everything && group.kind === 'loan') && (
              <fieldset key={group.kind} className="family-group" disabled={busy} aria-label={group.label}>
                <div className="family-item family-head" aria-hidden="true"><span className="family-name">{group.label}</span>{group.balance && <span className="family-balance">{group.balance}</span>}{!(everything && group.kind !== 'pot') && <span className="family-switch">Share</span>}</div>
                {inGroup.map((item) => {
                  const share = shares.find((other) => other.kind === item.kind && other.itemId === item.id)
                  return <ShareRow key={item.id} name={item.name} shared={Boolean(share)} always={Boolean(everything) && item.kind !== 'pot'} figure={group.balance} figureShown={share?.showBalance} onToggle={() => toggle(item, share)} onFigure={(showBalance) => change({ ...share!, showBalance })} />
                })}
              </fieldset>
            )
          })}
          {shares && plans !== null && !everything && (
            <fieldset className="family-group" disabled={busy} aria-label="Lists">
              <div className="family-item family-head" aria-hidden="true"><span className="family-name">Lists</span><span className="family-switch">Share</span></div>
              {bills !== null && <ShareRow name="Bills" shared={bills} onToggle={() => void switchList(!bills, setBills, family.shareBills)} />}
              <ShareRow name="Coming up" shared={plans} onToggle={() => void switchList(!plans, setPlans, family.sharePlans)} />
            </fieldset>
          )}
          </div>
          {shares && <p className="hint">{everything ? 'Your loans and Coming up are shared too, but never what you owe on a loan. They can note what they put towards a pot.' : 'Bills are expenses that repeat or are still to pay, from the month you linked. An account or card is shared with all its entries, and a loan with its EMI, never what you owe. They can note what they put towards a pot.'} Only you can pay from your accounts and cards. To keep an entry to yourself, tap the lock beside it.</p>}
          <div className="family-stop">
            {stopping ? <>
              <p>Stop sharing with {partner.name}? You both stop seeing each other’s items straight away. Your own ledger stays as it is, including anything {partner.name} added to it.{together.length > 0 && ` Joint accounts end too. Each stays with the person who made it, with the same balance.`}{sharedCards.length > 0 && ' Shared credit cards end too. Each stays with the person who made it, with the same amount owed.'}</p>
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

/** One line for each thing that can be shared. `always` is for what "Share everything" already shares, which has no switch. */
function ShareRow({ name, shared, always, figure, figureShown, onToggle, onFigure }: { name: string; shared: boolean; always?: boolean; /** What the tick shows, such as "Show balance". Empty where there is no figure. */ figure?: string; figureShown?: boolean; onToggle: () => void; onFigure?: (shown: boolean) => void }) {
  return (
    <div className="family-item">
      <span className="family-name">{name}</span>
      {shared && figure && <label className="family-balance"><input type="checkbox" aria-label={`${figure}: ${name}`} checked={figureShown} onChange={(event) => onFigure?.(event.target.checked)} /></label>}
      {!always && <label className="family-switch"><input type="checkbox" role="switch" aria-label={name} checked={shared} onChange={onToggle} /></label>}
    </div>
  )
}
