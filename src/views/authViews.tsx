import { useEffect, useState } from 'react'
import { validateRegistration, validateUsernameLogin } from '../domain/authRules'
import { Banner, BrandMark, Button, Field, FormError, onSubmit } from '../components/ui'
import { Icon, type IconName } from '../components/icons'
import * as api from '../services/repository'

const HIGHLIGHTS: { icon: IconName; text: string }[] = [
  { icon: 'calendar', text: 'See every bill and EMI before it is due' },
  { icon: 'card', text: 'Keep cards, loans and accounts in one place' },
  { icon: 'insights', text: 'Know what you will have left at month end' },
]

/** Each point must stay true of the app. tests/dataSafety.test.ts checks the ones that code can check. */
const SAFETY: { icon: IconName; title: string; text: string }[] = [
  { icon: 'lock', title: 'Private unless you share', text: 'No other Ledger account can see your entries, unless you choose to share some with one person. You can stop at any time.' },
  { icon: 'bank', title: 'No bank login needed', text: 'Ledger never asks for one, and it cannot move your money.' },
  { icon: 'receipt', title: 'Statement files stay with you', text: 'PDFs and their passwords are read on your device. Only the details you confirm are saved.' },
  { icon: 'shield', title: 'Encrypted connection', text: 'Your password and entries are encrypted on their way to and from Ledger.' },
]

function DataSafety() {
  return (
    <section className="auth-safety" aria-labelledby="auth-safety-title">
      <h2 id="auth-safety-title">How your data is protected</h2>
      <ul>{SAFETY.map((item) => <li key={item.title}><Icon name={item.icon} size={20} /><p><strong>{item.title}</strong>{item.text}</p></li>)}</ul>
    </section>
  )
}

type AuthProps = {
  mode: 'login' | 'register'
  onMode: (mode: 'login' | 'register') => void
  /** The account just used, or just created, still waits for approval. */
  onWaiting: () => void
}

function WaitingForApproval({ onSignIn }: { onSignIn: () => void }) {
  return (
    <section className="auth-card auth-waiting" role="status">
      <span className="auth-waiting-icon"><Icon name="check" size={26} /></span>
      <h1>Your account has been sent for approval</h1>
      <p className="lede">Once it is approved, sign in with your username and password to open your ledger.</p>
      <div className="auth-actions"><Button onClick={onSignIn}>Back to sign in</Button></div>
    </section>
  )
}

export function AuthScreen({ waiting, ...props }: AuthProps & { waiting: boolean }) {
  return (
    <div className="auth-wrap">
      <aside className="auth-aside">
        <div className="auth-brand"><BrandMark /><span>Ledger</span></div>
        <div>
          <p className="auth-tagline">Your month, clearly accounted for.</p>
          <ul>{HIGHLIGHTS.map((item) => <li key={item.text}><Icon name={item.icon} />{item.text}</li>)}</ul>
        </div>
      </aside>
      <main className="auth-main"><div className="auth-column">{waiting ? <WaitingForApproval onSignIn={() => props.onMode('login')} /> : <AuthForm {...props} />}<DataSafety /></div></main>
    </div>
  )
}

function PasswordInput({ value, onChange, autoComplete }: { value: string; onChange: (value: string) => void; autoComplete: string }) {
  const [shown, setShown] = useState(false)
  return (
    <span className="password-input">
      <input type={shown ? 'text' : 'password'} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={autoComplete} required />
      <button type="button" aria-pressed={shown} aria-label="Show password" onClick={() => setShown(!shown)}><Icon name={shown ? 'eyeOff' : 'eye'} /></button>
    </span>
  )
}

function AuthForm({ mode, onMode, onWaiting }: AuthProps) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [formErrors, setFormErrors] = useState<string[]>([])

  useEffect(() => {
    setFormErrors([])
    setError('')
  }, [mode])

  if (mode === 'register') {
    return (
      <form className="auth-card" onSubmit={onSubmit(async () => {
        const errors = validateRegistration({ username, password, confirmPassword: confirm })
        setFormErrors(errors)
        if (errors.length) return
        if (await api.signUp({ username, password }) === 'waiting') onWaiting()
      }, setBusy, setError)}>
        <h1>Create your ledger</h1>
        <p className="lede">Choose a username and password. A new account is approved before it can be used.</p>
        <FormError errors={formErrors} />
        {error && <Banner tone="error">{error}</Banner>}
        <div className="auth-fields">
          <Field label="Username">
            <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required />
          </Field>
          <Field label="Password">
            <PasswordInput value={password} onChange={setPassword} autoComplete="new-password" />
          </Field>
          <Field label="Confirm password">
            <PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" />
          </Field>
        </div>
        <div className="auth-actions">
          <Button type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</Button>
          <button type="button" className="text-btn" onClick={() => onMode('login')}>I already have an account</button>
        </div>
      </form>
    )
  }

  return (
    <form className="auth-card" onSubmit={onSubmit(async () => {
      const errors = validateUsernameLogin(username, password)
      setFormErrors(errors)
      if (errors.length) return
      if (await api.signInWithUsername(username, password) === 'waiting') onWaiting()
    }, setBusy, setError)}>
      <h1>Sign in</h1>
      <p className="lede">Use the username and password you chose for this ledger.</p>
      <FormError errors={formErrors} />
      {error && <Banner tone="error">{error}</Banner>}
      <div className="auth-fields">
        <Field label="Username">
          <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required />
        </Field>
        <Field label="Password">
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
        </Field>
      </div>
      <div className="auth-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
        <button type="button" className="text-btn" onClick={() => onMode('register')}>Create an account</button>
      </div>
    </form>
  )
}

export function ConfigScreen() {
  useEffect(() => { console.error('The app has no service address or key. See the setup guide in docs.') }, [])
  return (
    <main className="config panel">
      <h1>Ledger is not available right now</h1>
      <p>Please try again later.</p>
    </main>
  )
}
