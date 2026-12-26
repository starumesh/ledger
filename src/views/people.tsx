import { useEffect, useRef, useState } from 'react'
import { plainError } from '../services/errors'
import { Banner, Button, Field, PasswordInput, onSubmit } from '../components/ui'
import { Icon } from '../components/icons'
import { formatDate, localDay } from '../lib/format'
import type { MadePassword, PeopleScreen, PeopleWaiting } from '../services/repository'
import * as api from '../services/repository'

/** "2 accounts to approve and 1 person needs help", or '' when nothing waits. */
export function waitingText({ accounts, help }: PeopleWaiting): string {
  return [
    accounts > 0 && `${accounts} ${accounts === 1 ? 'account' : 'accounts'} to approve`,
    help > 0 && `${help} ${help === 1 ? 'request' : 'requests'} for help`,
  ].filter(Boolean).join(' and ')
}

const day = (moment: string) => formatDate(localDay(moment))

/** For whoever runs this ledger: who may use it, and who needs help signing in. */
export function People({ username, onChanged }: { username: string; onChanged: () => Promise<void> }) {
  const [screen, setScreen] = useState<PeopleScreen | null>(null)
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [busy, setBusy] = useState(false)
  /** The account or request whose second button is showing. */
  const [confirm, setConfirm] = useState('')
  const [helping, setHelping] = useState('')
  const newest = useRef(0)

  const load = async () => {
    const turn = ++newest.current
    const next = await api.peopleScreen(search)
    if (turn === newest.current) setScreen(next)
  }
  useEffect(() => {
    const timer = window.setTimeout(() => { load().catch((err) => setError(plainError(err))) }, screen ? 250 : 0)
    return () => window.clearTimeout(timer)
  }, [search])

  const change = async (work: () => Promise<void>, done: string) => {
    if (busy) return
    setBusy(true)
    setError('')
    setInfo('')
    try {
      await work()
      setInfo(done)
    } catch (err) {
      setError(plainError(err))
    }
    setConfirm('')
    await Promise.all([load(), onChanged()]).catch((err) => setError(plainError(err)))
    setBusy(false)
  }

  return (
    <section className="settings-page people-page">
      <header className="settings-heading">
        <div>
          <h1>People</h1>
          <p>Only you can see this screen. It never shows anyone’s entries.</p>
        </div>
      </header>
      {error && <Banner tone="error">{error}</Banner>}
      {info && <Banner tone="ok">{info}</Banner>}
      {!screen ? !error && <p role="status">Loading…</p> : <>
        <section className="panel settings-card" aria-labelledby="people-waiting">
          <h2 id="people-waiting">Waiting for approval</h2>
          {screen.waiting.length === 0 ? <p>Nobody is waiting.</p> : <ul className="people-list">
            {screen.waiting.map((account) => <li key={account.id}>
              <div><strong>{account.username}</strong><span>Asked on {day(account.since)}</span></div>
              {confirm === account.id ? <>
                <span>Delete this account? It has no entries.</span>
                <Button tone="danger" disabled={busy} onClick={() => void change(() => api.declineAccount(account.id), `${account.username} was declined.`)}>Delete</Button>
                <Button tone="ghost" disabled={busy} onClick={() => setConfirm('')}>Keep</Button>
              </> : <>
                <Button disabled={busy} onClick={() => void change(() => api.setAccountApproved(account.id, true), `${account.username} can now sign in.`)}>Approve</Button>
                <Button tone="ghost" disabled={busy} onClick={() => setConfirm(account.id)}>Decline</Button>
              </>}
            </li>)}
          </ul>}
        </section>
        <section className="panel settings-card" aria-labelledby="people-help">
          <h2 id="people-help">Asked for help</h2>
          {screen.help.length === 0 ? <p>Nobody has asked for help.</p> : <ul className="people-list">
            {screen.help.map((request) => <li key={request.id}>
              <div>
                <strong>{request.username}</strong>
                <span>{day(request.since)} · {request.email ?? 'No email saved'}{request.status === 'password created' ? ' · Temporary password made' : ''}</span>
                <q>{request.concern}</q>
              </div>
              {!request.admin && <Button disabled={busy} onClick={() => setHelping(helping === request.id ? '' : request.id)}>Temporary password</Button>}
              <Button tone="ghost" disabled={busy} onClick={() => void change(() => api.closeHelpRequest(request.id), `The request from ${request.username} is closed.`)}>Close</Button>
              {helping === request.id && <TemporaryPassword admin={username} requestId={request.id} onMade={() => { load().then(onChanged).catch((err) => setError(plainError(err))) }} onClose={() => setHelping('')} />}
            </li>)}
          </ul>}
        </section>
        <section className="panel settings-card" aria-labelledby="people-accounts">
          <h2 id="people-accounts">Accounts <span className="settings-tag">{screen.total}</span></h2>
          <label className="search-box"><Icon name="search" size={18} /><input type="search" placeholder="Search usernames" aria-label="Search usernames" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
          {screen.accounts.length === 0 && <p>No username matches.</p>}
          <ul className="people-list">
            {screen.accounts.map((account) => <li key={account.id}>
              <div><strong>{account.username}</strong><span>{account.admin ? 'Runs this ledger' : account.approved ? `Since ${day(account.since)}` : 'Blocked'}</span></div>
              {account.admin ? null : !account.approved
                ? <Button tone="ghost" disabled={busy} onClick={() => void change(() => api.setAccountApproved(account.id, true), `${account.username} can sign in again.`)}>Unblock</Button>
                : confirm === account.id ? <>
                  <span>They will not be able to sign in. Their entries are kept.</span>
                  <Button tone="danger" disabled={busy} onClick={() => void change(() => api.setAccountApproved(account.id, false), `${account.username} is blocked.`)}>Block</Button>
                  <Button tone="ghost" disabled={busy} onClick={() => setConfirm('')}>Cancel</Button>
                </> : <Button tone="ghost" disabled={busy} onClick={() => setConfirm(account.id)}>Block</Button>}
            </li>)}
          </ul>
          {screen.accounts.length === 100 && <p className="hint">Only the first 100 show. Search to find the rest.</p>}
        </section>
      </>}
    </section>
  )
}

/** Asks for the admin's own password first, so that an unlocked phone is not enough to get into someone's account. */
function TemporaryPassword({ admin, requestId, onMade, onClose }: { admin: string; requestId: string; onMade: () => void; onClose: () => void }) {
  const [password, setPassword] = useState('')
  const [made, setMade] = useState<MadePassword | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (made) {
    const letter = `Hello ${made.username},\n\nHere is a temporary password for your ledger: ${made.password}\n\nSign in with it within 24 hours, and you will be asked to choose a new one. If you did not ask for this, you can ignore it. Your own password still works.`
    return (
      <div className="people-password" role="status">
        <p>Temporary password for {made.username}: <code>{made.password}</code></p>
        <p>{made.email
          ? <>Send it only to {made.email}. It works for 24 hours, and it is not shown again.</>
          : <>No email is saved for this account, so make sure it is really them, for example by phone. It works for 24 hours, and it is not shown again.</>}</p>
        <div className="row">
          {made.email && <a className="btn primary" href={`mailto:${encodeURIComponent(made.email)}?subject=${encodeURIComponent('Your ledger')}&body=${encodeURIComponent(letter)}`}>Write the email</a>}
          <Button tone="ghost" onClick={onClose}>Done</Button>
        </div>
      </div>
    )
  }
  return (
    <form className="people-password" onSubmit={onSubmit(async () => {
      setMade(await api.makeTemporaryPassword(admin, password, requestId))
      setPassword('')
      onMade()
    }, setBusy, setError)}>
      <p>Enter your own password to make one. Theirs keeps working until they choose a new one.</p>
      {error && <Banner tone="error">{error}</Banner>}
      <input type="text" value={admin} autoComplete="username" readOnly hidden />
      <Field label="Your password"><PasswordInput value={password} onChange={setPassword} autoComplete="current-password" /></Field>
      <div className="row">
        <Button type="submit" disabled={busy}>{busy ? 'Making…' : 'Make password'}</Button>
        <Button type="button" tone="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </form>
  )
}
