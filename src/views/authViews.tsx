import { useEffect, useState } from 'react'
import { validateRegistration, validateUsernameLogin } from '../domain/authRules'
import { Banner, Button, Field, FormError, onSubmit } from '../components/ui'
import * as api from '../services/repository'

export function AuthScreen({ mode, onMode }: { mode: 'login' | 'register'; onMode: (mode: 'login' | 'register') => void }) {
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
      <form className="panel auth-card" onSubmit={onSubmit(async () => {
        const errors = validateRegistration({ username, password, confirmPassword: confirm })
        setFormErrors(errors)
        if (errors.length) return
        await api.signUp({ username, password })
      }, setBusy, setError)}>
        <h1>Create your ledger</h1>
        <p className="lede">Choose a username and password. You can sign in with them as soon as the account is created.</p>
        <FormError errors={formErrors} />
        {error && <Banner tone="error">{error}</Banner>}
        <div className="auth-fields">
          <Field label="Username">
            <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required />
          </Field>
          <Field label="Password">
            <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" required />
          </Field>
          <Field label="Confirm password">
            <input type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} autoComplete="new-password" required />
          </Field>
        </div>
        <div className="auth-actions">
          <Button type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</Button>
          <button type="button" className="text-btn" onClick={() => onMode('login')}>I have an account</button>
        </div>
      </form>
    )
  }

  return (
    <form className="panel auth-card" onSubmit={onSubmit(async () => {
      const errors = validateUsernameLogin(username, password)
      setFormErrors(errors)
      if (errors.length) return
      await api.signInWithUsername(username, password)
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
          <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
        </Field>
      </div>
      <div className="auth-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
        <button type="button" className="text-btn" onClick={() => onMode('register')}>Create account</button>
      </div>
    </form>
  )
}

export function ConfigScreen() {
  return (
    <main className="config panel">
      <h1>Supabase configuration required</h1>
      <p>Ledger will not show sample balances. Connect a project, then sign in to see your own books.</p>
      <ol>
        <li>Create a Supabase project in Mumbai, region <code>ap-south-1</code>.</li>
        <li>Run the SQL files in <code>supabase/migrations</code> in order.</li>
        <li>Turn off Confirm email in Authentication → Providers → Email. Account creation confirms the internal user on the server.</li>
        <li>Deploy the <code>username-signup</code> and <code>username-login</code> functions. Do not put the service role key in the browser.</li>
        <li>Copy <code>.env.example</code> to <code>.env.local</code> and set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code>.</li>
        <li>Restart <code>npm run dev</code>.</li>
      </ol>
      <p>Details are in <code>docs/SUPABASE_SETUP.md</code>.</p>
    </main>
  )
}
