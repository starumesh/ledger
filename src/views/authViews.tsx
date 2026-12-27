import { useEffect, useState } from 'react'
import { validateRegistration, validateUsernameLogin } from '../domain/authRules'
import { Banner, BrandMark, Button, Field, FormError, PasswordInput, onSubmit } from '../components/ui'
import { RestingNotice } from '../components/restingNotice'
import { RobotCheck, robotCheckOn } from '../components/robotCheck'
import { Icon, type IconName } from '../components/icons'
import { AskForHelp, ChoosePassword } from './accountHelp'
import * as api from '../services/repository'

/** Why it is worth writing expenses down. Each point must stay true of what the app shows. */
const BENEFITS: { icon: IconName; title: string; text: string }[] = [
  { icon: 'search', title: 'Notice what usually slips by', text: 'Small spends, subscriptions and yearly renewals are easy to ignore. Note them here and see what they add up to.' },
  { icon: 'insights', title: 'Decide with the full picture', text: 'Bills, EMIs, cards and accounts sit in one place, so you know what you will have left at month end before you spend.' },
  { icon: 'target', title: 'Build financial discipline', text: 'Look back at each month, set money aside for your goals and watch your progress. Small steps become a habit.' },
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

export type AuthView = 'login' | 'register' | 'help'

type AuthProps = {
  mode: AuthView
  onMode: (mode: AuthView) => void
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

export function AuthScreen({ waiting, deleted, ...props }: AuthProps & { waiting: boolean; deleted: boolean }) {
  return (
    <div className="auth-wrap">
      <aside className="auth-aside">
        <div className="auth-brand"><BrandMark /><span>Ledger</span></div>
        <div>
          <p className="auth-tagline">Your month, clearly accounted for.</p>
          <ul>{BENEFITS.map((item) => <li key={item.title}><Icon name={item.icon} /><p><strong>{item.title}</strong>{item.text}</p></li>)}</ul>
        </div>
      </aside>
      <main className="auth-main"><div className="auth-column"><RestingNotice />{deleted && <Banner tone="ok">Your account and everything in it has been deleted.</Banner>}{waiting ? <WaitingForApproval onSignIn={() => props.onMode('login')} /> : <AuthForm {...props} />}<DataSafety /></div></main>
    </div>
  )
}

function AuthForm({ mode, onMode, onWaiting }: AuthProps) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [email, setEmail] = useState('')
  /** Signed in with a temporary password, which is only good for choosing a new one. */
  const [choosing, setChoosing] = useState(false)
  const [formErrors, setFormErrors] = useState<string[]>([])
  const [robot, setRobot] = useState('')
  /** Goes up after each try, because the proof that someone is not a robot works only once. */
  const [tries, setTries] = useState(0)

  useEffect(() => {
    setFormErrors([])
    setError('')
  }, [mode])

  const signIn = () => { setPassword(''); setChoosing(false); onMode('login') }
  if (mode === 'help') return <AskForHelp username={username} onUsername={setUsername} onSignIn={signIn} />
  if (mode === 'login' && choosing) return <ChoosePassword username={username} temporary={password} onSignIn={signIn} onWaiting={onWaiting} />

  if (mode === 'register') {
    return (
      <form className="auth-card" onSubmit={onSubmit(async () => {
        const errors = validateRegistration({ username, password, confirmPassword: confirm, email })
        if (robotCheckOn && !robot && !errors.length) errors.push('Wait for the check that you are not a robot, then try again.')
        setFormErrors(errors)
        if (errors.length) return
        try {
          if (await api.signUp({ username, password, email, robot }) === 'waiting') onWaiting()
        } finally {
          setTries((count) => count + 1)
        }
      }, setBusy, setError)}>
        <h1>Create your ledger</h1>
        <p className="lede">Choose a username and password. A new account is approved before it can be used.</p>
        <FormError errors={formErrors} />
        {error && <Banner tone="error">{error}</Banner>}
        <div className="auth-fields">
          <Field label="Username">
            <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required />
          </Field>
          <Field label="Email">
            <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" maxLength={254} required />
            <span className="hint">Only used to help you with your account.</span>
          </Field>
          <Field label="Password">
            <PasswordInput value={password} onChange={setPassword} autoComplete="new-password" />
          </Field>
          <Field label="Confirm password">
            <PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" />
          </Field>
        </div>
        {robotCheckOn && <RobotCheck key={tries} onToken={setRobot} />}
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
      const result = await api.signInWithUsername(username, password)
      if (result === 'waiting') onWaiting()
      if (result === 'choose_password') setChoosing(true)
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
        <p className="auth-help">Can’t sign in? <button type="button" className="text-btn" onClick={() => onMode('help')}>Ask for help</button></p>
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
