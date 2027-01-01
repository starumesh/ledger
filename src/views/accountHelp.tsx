import { useEffect, useState } from 'react'
import { emailError, validateHelpRequest, validateNewPassword } from '../domain/authRules'
import { Banner, Button, Field, FormError, PasswordInput, onSubmit } from '../components/ui'
import { Icon } from '../components/icons'
import * as api from '../services/repository'

/** For someone who cannot sign in. The reply is always the same, so it never tells whether an account exists. */
export function AskForHelp({ username, onUsername, onSignIn }: { username: string; onUsername: (username: string) => void; onSignIn: () => void }) {
  const [concern, setConcern] = useState('')
  const [sent, setSent] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  if (sent) {
    return (
      <section className="auth-card auth-waiting" role="status">
        <span className="auth-waiting-icon"><Icon name="check" size={26} /></span>
        <h1>We’ve received your request</h1>
        <p className="lede">If the account exists, we’ll email you at the address saved on it. If you never added an email, contact the person who runs this ledger.</p>
        <div className="auth-actions"><Button onClick={onSignIn}>Back to sign in</Button></div>
      </section>
    )
  }
  return (
    <form className="auth-card" onSubmit={onSubmit(async () => {
      const found = validateHelpRequest(username, concern)
      setErrors(found)
      if (found.length) return
      await api.askForHelp(username, concern)
      setSent(true)
    }, setBusy, setError)}>
      <h1>Ask for help</h1>
      <p className="lede">Tell us what went wrong. We’ll reply to the email saved on your account.</p>
      <FormError errors={errors} />
      {error && <Banner tone="error">{error}</Banner>}
      <div className="auth-fields">
        <Field label="Username">
          <input value={username} onChange={(event) => onUsername(event.target.value)} autoComplete="username" required />
        </Field>
        <Field label="What went wrong?">
          <textarea value={concern} onChange={(event) => setConcern(event.target.value)} maxLength={1000} placeholder="For example, I forgot my password" required />
          <span className="hint">Do not write any passwords here.</span>
        </Field>
      </div>
      <div className="auth-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</Button>
        <button type="button" className="text-btn" onClick={onSignIn}>Back to sign in</button>
      </div>
    </form>
  )
}

/** Shown after signing in with a temporary password. The ledger opens only once a new one is saved. */
export function ChoosePassword({ username, temporary, onSignIn, onWaiting }: { username: string; temporary: string; onSignIn: () => void; onWaiting: () => void }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <form className="auth-card" onSubmit={onSubmit(async () => {
      const found = validateNewPassword(password, confirm)
      setErrors(found)
      if (found.length) return
      if (await api.chooseNewPassword(username, temporary, password) === 'waiting') onWaiting()
    }, setBusy, setError)}>
      <h1>Choose a new password</h1>
      <p className="lede">You signed in with a temporary password. Choose your own to open your ledger. Your other devices will be signed out.</p>
      <FormError errors={errors} />
      {error && <Banner tone="error">{error}</Banner>}
      <div className="auth-fields">
        <input type="text" value={username} autoComplete="username" readOnly hidden />
        <Field label="New password"><PasswordInput value={password} onChange={setPassword} autoComplete="new-password" /></Field>
        <Field label="Confirm new password"><PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" /></Field>
      </div>
      <div className="auth-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save and open ledger'}</Button>
        <button type="button" className="text-btn" onClick={onSignIn}>Back to sign in</button>
      </div>
    </form>
  )
}

/** Asks for the password as well, so that someone using an unlocked phone cannot have the account's help sent to them. */
function EmailForm({ username, onSaved, onCancel, cancel }: { username: string; onSaved: () => void; onCancel: () => void; cancel: string }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <form onSubmit={onSubmit(async () => {
      const wrong = emailError(email)
      setErrors(wrong ? [wrong] : [])
      if (wrong) return
      await api.saveAccountEmail(username, password, email)
      onSaved()
    }, setBusy, setError)}>
      <FormError errors={errors} />
      {error && <Banner tone="error">{error}</Banner>}
      <div className="auth-fields">
        <Field label="Email"><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" maxLength={254} required /></Field>
        <Field label="Your password"><PasswordInput value={password} onChange={setPassword} autoComplete="current-password" /></Field>
      </div>
      <div className="auth-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save email'}</Button>
        <button type="button" className="text-btn" onClick={onCancel}>{cancel}</button>
      </div>
    </form>
  )
}

export function AddEmail({ username, onDone }: { username: string; onDone: () => void }) {
  return (
    <main className="auth-prompt">
      <div className="auth-column auth-card">
        <h1>Add your email</h1>
        <p className="lede">If you ever can’t sign in, this is where we’ll send help. It isn’t used for anything else.</p>
        <EmailForm username={username} onSaved={onDone} cancel="Not now" onCancel={() => { api.putOffEmail(); onDone() }} />
      </div>
    </main>
  )
}

/** Deletes the account. It asks for the password, and says first what goes with it. */
export function DeleteAccount({ username, onDeleted }: { username: string; onDeleted: () => void }) {
  const [password, setPassword] = useState('')
  const [sure, setSure] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <form className="settings-delete" onSubmit={onSubmit(async () => {
      await api.deleteOwnAccount(username, password)
      onDeleted()
    }, setBusy, setError)}>
      <p>This deletes your account and everything in it: entries, accounts, cards, loans, investments and savings pots. Anything you share in Family disappears for the other person too. It cannot be undone, and nobody can bring it back for you. If you may need your entries later, download them under Export data first.</p>
      {error && <Banner tone="error">{error}</Banner>}
      <input type="text" value={username} autoComplete="username" readOnly hidden />
      <Field label="Your password"><PasswordInput value={password} onChange={setPassword} autoComplete="current-password" /></Field>
      <label className="settings-option"><input type="checkbox" checked={sure} onChange={(event) => setSure(event.target.checked)} /><span>Delete {username} and everything in it</span></label>
      <Button type="submit" tone="danger" disabled={busy || !sure || !password}>{busy ? 'Deleting…' : 'Delete my account'}</Button>
    </form>
  )
}

/** `optional` is for whoever runs this ledger. They need no email, so the panel shows only if one is saved. */
export function EmailPanel({ username, optional, onInfo }: { username: string; optional: boolean; onInfo: (message: string) => void }) {
  const [email, setEmail] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const load = () => api.getAccountEmail().then(setEmail).catch((error) => console.error('Loading the email failed', error))
  useEffect(() => { void load() }, [username])
  if (email === null || (optional && !email)) return null
  return (
    <div className="panel settings-card settings-email" id="settings-email">
      <div className="settings-email-line">
        <div>
          <h2>Email for account help</h2>
          <p>{email || 'No email added. Without one, we cannot email you if you can’t sign in.'}</p>
        </div>
        {!editing && <button type="button" className="text-btn" onClick={() => setEditing(true)}>{email ? 'Change email' : 'Add email'}</button>}
      </div>
      {editing && <EmailForm username={username} cancel="Cancel" onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); void load(); onInfo('Email saved.') }} />}
    </div>
  )
}
