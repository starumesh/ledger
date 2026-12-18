import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { ConfigScreen, AuthScreen } from './views/authViews'
import { Ledger } from './views/ledger'
import { Analytics } from './views/analytics'
import { Settings } from './views/settings'
import { MonthNavigator } from './components/ui'
import { currentMonthStart } from './lib/format'
import { sessionAllowsApp } from './domain/authRules'
import { isSupabaseConfigured } from './services/supabaseClient'
import type { Profile } from './services/repository'
import * as api from './services/repository'

type View = 'ledger' | 'insights' | 'settings'
type AuthView = 'login' | 'register'

function readView(): View {
  const name = window.location.hash.replace('#/', '')
  if (name === 'insights' || name === 'analytics') return 'insights'
  if (name === 'settings') return 'settings'
  return 'ledger'
}

export function App() {
  if (!isSupabaseConfigured()) return <ConfigScreen />
  return <SignedApp />
}

function SignedApp() {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)
  const [authView, setAuthView] = useState<AuthView>('login')
  const [view, setView] = useState<View>(readView())
  const [profile, setProfile] = useState<Profile | null>(null)
  const [profileError, setProfileError] = useState('')
  const [month, setMonth] = useState(currentMonthStart())

  useEffect(() => {
    document.documentElement.dataset.theme = localStorage.getItem('ledger-theme') === 'dark' ? 'dark' : 'light'
    api.currentSession().then((next) => { setSession(next); setReady(true) }).catch(() => setReady(true))
    return api.watchSession((next) => {
      setSession(next)
    })
  }, [])

  useEffect(() => {
    const onHash = () => {
      const name = window.location.hash.replace('#/', '')
      if (name === 'login' || name === 'register') setAuthView(name)
      else if (name === 'forgot' || name === 'reset') {
        setAuthView('login')
        window.location.hash = '#/login'
      } else setView(readView())
    }
    window.addEventListener('hashchange', onHash)
    onHash()
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    if (!sessionAllowsApp(session ? { userId: session.user.id } : null)) {
      setProfile(null)
      return
    }
    api.getProfile().then(setProfile).catch((error: Error) => setProfileError(error.message))
  }, [session])

  if (!ready) return <p className="config">Restoring your session…</p>
  if (!sessionAllowsApp(session ? { userId: session.user.id } : null)) {
    return (
      <div className="auth-wrap">
        <AuthScreen mode={authView} onMode={(mode) => { setAuthView(mode); window.location.hash = `#/${mode}` }} />
      </div>
    )
  }
  if (!profile) return <p className="config">{profileError || 'Loading your profile…'}</p>

  const go = (next: View) => { window.location.hash = `#/${next}`; setView(next) }
  return (
    <div className="app">
      <header className="topbar">
        <a className="topbar-brand" href="#/ledger" onClick={(event) => { event.preventDefault(); go('ledger') }}>
          <span className="brand-mark" aria-hidden="true"><svg width="19" height="19" viewBox="0 0 20 20"><path d="M10 6c-2.2-1.2-4.4-1.4-7-.6v10.2c2.6-.7 4.8-.5 7 .7m0-10.3c2.2-1.2 4.4-1.4 7-.6v10.2c-2.6-.7-4.8-.5-7 .7M6.2 8v4.7h2.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg></span>
          <span>Ledger</span>
        </a>
        {view === 'ledger' && (
          <MonthNavigator monthStart={month} onMonthChange={setMonth} />
        )}
        <nav>
          <a href="#/insights" className={`insights-nav-link${view === 'insights' ? ' active' : ''}`} aria-label="Insights" title="Insights" onClick={(event) => { event.preventDefault(); go('insights') }}>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19.5h16M6.5 16V11m5 5V5m5 11v-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </a>
          <a href="#/settings" className={`settings-nav-link${view === 'settings' ? ' active' : ''}`} aria-label="Settings" title={`${profile.displayName || 'User'} settings`} onClick={(event) => { event.preventDefault(); go('settings') }}>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.4a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2Z" fill="none" stroke="currentColor" strokeWidth="1.7"/><path d="m19.4 13.5 1.1.9-1.1 1.9-1.4-.5a7.8 7.8 0 0 1-1.6.9l-.2 1.5h-2.2l-.4-1.4a7.6 7.6 0 0 1-1.8 0l-.8 1.2-1.9-1.1.5-1.4a7.8 7.8 0 0 1-.9-1.6l-1.5-.2v-2.2l1.4-.4a7.6 7.6 0 0 1 0-1.8l-1.2-.8 1.1-1.9 1.4.5a7.8 7.8 0 0 1 1.6-.9l.2-1.5h2.2l.4 1.4a7.6 7.6 0 0 1 1.8 0l.8-1.2 1.9 1.1-.5 1.4a7.8 7.8 0 0 1 .9 1.6l1.5.2v2.2l-1.4.4a7.6 7.6 0 0 1 0 1.8Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/></svg>
          </a>
          <button type="button" className="signout-btn" aria-label="Sign out" title="Sign out" onClick={() => api.signOut()}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M10 17l5-5-5-5M15 12H3M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </nav>
      </header>
      <main className="main">
        {view === 'ledger' && <Ledger month={month} currency={profile.preferredCurrency} />}
        {view === 'insights' && <Analytics profile={profile} />}
        {view === 'settings' && <Settings profile={profile} onProfile={() => api.getProfile().then(setProfile)} />}
      </main>
    </div>
  )
}
