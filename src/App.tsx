import { useEffect, useRef, useState } from 'react'
import { plainError } from './services/errors'
import type { Session } from '@supabase/supabase-js'
import { ConfigScreen, AuthScreen, type AuthView } from './views/authViews'
import { Ledger } from './views/ledger'
import { Analytics } from './views/analytics'
import { Investments } from './views/investments'
import { ReminderBell, loadReminders, useNewDay, type Reminders } from './views/reminders'
import type { Reminder } from './domain/reminders'
import type { FamilyStatus } from './domain/family'
import { FamilyGoals } from './views/family'
import { Family } from './views/familyLedger'
import { FamilyInsights } from './views/familyInsights'
import { getFamilyStatus } from './services/family'
import type { JointNote, JointStatus } from './domain/joint'
import { getJointStatus, jointNotesSeen } from './services/joint'
import { People } from './views/people'
import { AddEmail } from './views/accountHelp'
import { Settings } from './views/settings'
import { TopSwitch } from './components/topSwitch'
import { changeScreen } from './components/screenChange'
import { BrandMark } from './components/ui'
import { Icon, type IconName } from './components/icons'
import { currentMonthStart, formatMoney } from './lib/format'
import type { Closing } from './domain/closing'
import { limitState, type LimitStatus } from './domain/categories'
import { launchPeriod, type LaunchScreen } from './domain/launch'
import { sessionAllowsApp } from './domain/authRules'
import { isSupabaseConfigured } from './services/supabaseClient'
import type { PeopleWaiting, Profile } from './services/repository'
import * as api from './services/repository'

type View = 'ledger' | 'investments' | 'insights' | 'settings' | 'people'

/** The People screen is not here, because only whoever runs this ledger has it. The bell and Settings lead to it. */
const VIEWS: { id: View; label: string; icon: IconName }[] = [
  { id: 'ledger', label: 'Ledger', icon: 'receipt' },
  { id: 'investments', label: 'Investments', icon: 'growth' },
  { id: 'insights', label: 'Insights', icon: 'insights' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
]

/** Left to right, as in the top bar. People is reached from Settings. */
const SCREEN_ORDER: View[] = [...VIEWS.map((item) => item.id), 'people']

/** The screen named in the address. Anything after it names a part of that screen, as in #/settings/recurring. */
const screenName = () => window.location.hash.replace('#/', '').split('/')[0]

function readView(): View {
  const name = screenName()
  if (name === 'insights' || name === 'analytics') return 'insights'
  if (name === 'investments') return 'investments'
  if (name === 'settings' || name === 'people') return name
  return 'ledger'
}

/** True when the address names one of the screens, as a link or a reload does. */
function namesView(): boolean {
  return ['ledger', 'investments', 'insights', 'analytics', 'settings', 'people'].includes(screenName())
}

export function App() {
  if (!isSupabaseConfigured()) return <ConfigScreen />
  return <SignedApp />
}

function SignedApp() {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)
  const [authView, setAuthView] = useState<AuthView>('login')
  /** Shown in place of the sign-in form after someone whose account is not approved tries to get in. */
  const [waiting, setWaiting] = useState(false)
  const [view, setView] = useState<View>(readView())
  /** The screen being gone to. The address changes and the tap both ask for it, and only the first one slides. */
  const heading = useRef(view)
  const showView = useRef((next: View) => {
    if (heading.current === next) return
    const forward = SCREEN_ORDER.indexOf(next) > SCREEN_ORDER.indexOf(heading.current)
    heading.current = next
    changeScreen(() => setView(next), forward)
  }).current
  const [profile, setProfile] = useState<Profile | null>(null)
  const [profileError, setProfileError] = useState('')
  /** Someone without a contact email is asked for one before the ledger opens. They can put it off. Whoever runs this ledger is not asked. */
  const [needsEmail, setNeedsEmail] = useState(false)
  const [launch, setLaunch] = useState<LaunchScreen>('ledger')
  // Opening the app or signing in goes to the launch screen. A link or a reload keeps its own screen.
  const launching = useRef(!namesView())
  const signedIn = useRef(false)
  // Kept here so that a look at another screen neither blanks these nor works them out again.
  /** Shown when the app opens, then blank after a change until someone taps Calculate. */
  const [wealth, setWealth] = useState<Closing>('launch')
  const [netWorth, setNetWorth] = useState<Closing>('launch')
  const [month, setMonth] = useState(currentMonthStart())
  const [reminders, setReminders] = useState<Reminders | null>(null)
  /** The categories that are close to this month's limit or over it. */
  const [limits, setLimits] = useState<LimitStatus[]>([])
  const [openCategory, setOpenCategory] = useState<string | null>(null)
  /** The reminder whose payment is being recorded. The Ledger has the forms for it. */
  const [paying, setPaying] = useState<Reminder | null>(null)
  /** Whether Coming up can be stored yet. Its button is left out until then. */
  const [canPlan, setCanPlan] = useState(false)
  /** Set by the icon of Ledger in the top bar. The Ledger has the pane, and opens it. */
  const [planning, setPlanning] = useState(false)
  /** Null until it is known, and while sharing cannot be stored yet. */
  const [family, setFamily] = useState<FamilyStatus | null>(null)
  /** Null until it is known, and while joint accounts cannot be stored yet. */
  const [joint, setJoint] = useState<JointStatus | null>(null)
  /** Goes up when the other person changed something on a joint account, so that the Ledger is read again. */
  const [jointChanges, setJointChanges] = useState(0)
  const latestNote = useRef<string | null>(null)
  /** The joint account that a note under the bell was about. The Ledger opens it. */
  const [jointOpen, setJointOpen] = useState<string | null>(null)
  const [people, setPeople] = useState<PeopleWaiting | null>(null)
  const [deleted, setDeleted] = useState(false)
  const [shown, setShown] = useState<'mine' | 'family'>('mine')
  const [amountsHidden, setAmountsHidden] = useState(() => localStorage.getItem('ledger-hide-amounts') === 'yes')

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
      if (name === 'login' || name === 'register' || name === 'help') setAuthView(name)
      else if (name === 'forgot' || name === 'reset') {
        setAuthView('login')
        window.location.hash = '#/login'
      } else showView(readView())
    }
    window.addEventListener('hashchange', onHash)
    onHash()
    return () => window.removeEventListener('hashchange', onHash)
  }, [showView])

  useEffect(() => {
    if (!sessionAllowsApp(session ? { userId: session.user.id } : null)) {
      if (signedIn.current) launching.current = true
      signedIn.current = false
      setWealth('launch')
      setNetWorth('launch')
      setProfile(null)
      setReminders(null)
      setLimits([])
      setOpenCategory(null)
      setPaying(null)
      setCanPlan(false)
      setPlanning(false)
      setFamily(null)
      setJoint(null)
      latestNote.current = null
      setJointOpen(null)
      setPeople(null)
      setShown('mine')
      return
    }
    signedIn.current = true
    setDeleted(false)
    let active = true
    setProfileError('')
    const open = async () => {
      // Also catches someone who was signed in when their approval was taken away.
      if (!await api.accountApproved()) {
        if (!active) return
        setWaiting(true)
        await api.signOut()
        return
      }
      const [nextProfile, nextLaunch, [nextPeople, email]] = await Promise.all([
        api.getProfile(),
        api.getLaunchScreen().catch((): LaunchScreen => 'ledger'),
        Promise.all([api.peopleWaiting(), api.emailPutOff() ? null : api.getAccountEmail()]).catch(() => [null, null] as const),
      ])
      if (!active) return
      setWaiting(false)
      setLaunch(nextLaunch)
      setPeople(nextPeople)
      setNeedsEmail(!nextPeople && email === '')
      if (launching.current) {
        launching.current = false
        const next: View = launchPeriod(nextLaunch) ? 'insights' : 'ledger'
        window.history.replaceState(null, '', `#/${next}`)
        setMonth(currentMonthStart())
        heading.current = next
        setView(next)
      }
      setProfile(nextProfile)
    }
    open().catch((error) => active && setProfileError(plainError(error)))
    return () => { active = false }
  }, [session])

  // Settings is only for one's own ledger. A link to it from Family, such as the one to choose what to share, leaves Family.
  useEffect(() => { if (view === 'settings') setShown('mine') }, [view])

  // The Ledger reports what is due each time it loads. The other screens have it looked up here.
  const checkReminders = () => {
    if (!profile || view === 'ledger') return
    let active = true
    loadReminders().then((next) => active && setReminders(next)).catch((error) => console.error('Loading reminders failed', error))
    return () => { active = false }
  }
  useEffect(checkReminders, [profile?.id, view])

  const checkLimits = () => {
    if (!profile) return
    let active = true
    api.limitStatus(currentMonthStart()).then((next) => active && setLimits(next.filter((item) => limitState(item.spent, item.limit) !== 'ok'))).catch((error) => console.error('Loading the limits failed', error))
    return () => { active = false }
  }
  // Reminders are looked up again after each change in the Ledger, which can also have brought a category over its limit.
  useEffect(checkLimits, [profile?.id, reminders])
  useNewDay(checkReminders)

  useEffect(() => {
    if (!profile) return
    let active = true
    api.listPlanned().then((plans) => active && setCanPlan(plans !== null)).catch((error) => console.error('Checking Coming up failed', error))
    return () => { active = false }
  }, [profile?.id])

  const userId = useRef('')
  userId.current = profile?.id ?? ''
  const checkFamily = async () => {
    const asked = userId.current
    if (!asked) return
    const next = await getFamilyStatus()
    // Someone else may have signed in while this was on its way.
    if (asked === userId.current) setFamily(next)
  }
  const checkJoint = async () => {
    const asked = userId.current
    if (!asked) return
    const next = await getJointStatus()
    if (asked !== userId.current) return
    setJoint(next)
    const newest = next?.notes.map((note) => note.at).sort().at(-1) ?? ''
    if (latestNote.current !== null && latestNote.current !== newest) setJointChanges((count) => count + 1)
    latestNote.current = newest
  }
  /** Accepting a joint account shows it in one's own Ledger. */
  const jointAnswered = async (accepted: boolean) => {
    await Promise.all([checkJoint(), checkFamily()])
    if (!accepted) return
    setShown('mine')
    setJointChanges((count) => count + 1)
    go('ledger')
  }
  const checkJointQuietly = () => { checkJoint().catch((error) => console.error('Checking joint accounts failed', error)) }
  const jointSeen = (ids: string[]) => {
    setJoint((current) => current && { ...current, notes: current.notes.map((note) => ids.includes(note.id) ? { ...note, seen: true } : note) })
    jointNotesSeen(ids).catch((error) => console.error('Marking notes as seen failed', error))
  }
  const openJoint = (note: JointNote) => {
    setShown('mine')
    setMonth(note.on ? `${note.on.slice(0, 7)}-01` : currentMonthStart())
    setJointOpen(note.account)
    go('ledger')
  }
  /** Accepting an invite under the bell opens the ledger of both. */
  const answered = async (accepted: boolean) => {
    await checkFamily()
    if (!accepted) return
    setShown('family')
    go('ledger')
  }
  const checkPeople = async () => {
    const asked = userId.current
    if (!asked) return
    const next = await api.peopleWaiting()
    if (asked === userId.current) setPeople(next)
  }
  // An invite, or the other person leaving, is noticed on the next screen or when the app comes back into view.
  // So are new accounts and requests for help, for whoever runs this ledger.
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== 'visible') return
      checkFamily().catch((error) => console.error('Checking sharing failed', error))
      checkPeople().catch((error) => console.error('Checking who is waiting failed', error))
      checkJointQuietly()
    }
    check()
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [profile?.id, view])

  // What the other person adds to a joint account shows under the bell within a minute while the app is open.
  const linked = Boolean(family?.partner) && joint !== null
  useEffect(() => {
    if (!profile || !linked) return
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') checkJointQuietly() }, 60_000)
    return () => window.clearInterval(timer)
  }, [profile?.id, linked])

  // Choosing a new password on another device signs this one out. That is noticed at the same moments.
  useEffect(() => {
    if (!profile) return
    const check = () => { if (document.visibilityState === 'visible') api.checkStillSignedIn().catch((error) => console.error('Checking the sign-in failed', error)) }
    check()
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [profile?.id, view])

  if (!ready) return <p className="config">Restoring your session…</p>
  if (!sessionAllowsApp(session ? { userId: session.user.id } : null)) {
    return (
      <AuthScreen deleted={deleted} waiting={waiting} onWaiting={() => setWaiting(true)} mode={authView} onMode={(mode) => { setWaiting(false); setDeleted(false); setAuthView(mode); window.location.hash = `#/${mode}` }} />
    )
  }
  if (!profile) return <p className="config">{profileError || 'Loading your profile…'}</p>

  if (needsEmail) return <AddEmail username={profile.username} onDone={() => setNeedsEmail(false)} />

  const go = (next: View) => { window.location.hash = `#/${next}`; showView(next) }
  const money = (value: string) => amountsHidden ? '₹ ••••••' : formatMoney(value || '0', profile.preferredCurrency)
  const toggleAmounts = () => {
    localStorage.setItem('ledger-hide-amounts', amountsHidden ? 'no' : 'yes')
    setAmountsHidden(!amountsHidden)
  }
  const name = profile.displayName || profile.username
  /** The other person, while Family is what the screens show. */
  const partner = shown === 'family' ? family?.partner : null
  const endFamily = () => { setShown('mine'); checkFamily().catch(() => undefined) }
  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <a className="topbar-brand" href="#/ledger" aria-label="Ledger" onClick={(event) => { event.preventDefault(); go('ledger') }}>
            <BrandMark />
            <span>Ledger</span>
          </a>
          <nav className="main-nav" aria-label="Main">
            {VIEWS.filter((item) => !partner || item.id !== 'settings').map((item) => {
              const current = view === item.id
              const link = (icon: boolean) => (
                <a key={item.id} href={`#/${item.id}`} className={[current && 'active', item.id === 'settings' && 'phone-only'].filter(Boolean).join(' ')} aria-current={current ? 'page' : undefined} onClick={(event) => { event.preventDefault(); go(item.id) }}>
                  {icon && <Icon name={item.icon} />}
                  <span>{item.label}</span>
                </a>
              )
              if (item.id !== 'ledger' || !canPlan) return link(true)
              // One item with two parts: the word goes to the Ledger, and its icon opens Coming up from any month and any screen.
              return (
                <div key={item.id} className={`nav-pair${current ? ' active' : ''}`}>
                  <button type="button" className="coming-open" aria-label="Coming up" title="Coming up: expenses expected later" onClick={() => { setPlanning(true); go('ledger') }}><Icon name="calendar" /></button>
                  {link(false)}
                </div>
              )
            })}
          </nav>
          <div className="topbar-tools">
            <ReminderBell reminders={reminders} limits={limits} joint={joint} onJointAnswered={jointAnswered} onJointSeen={jointSeen} onJointOpen={openJoint} onLimit={(id) => { setShown('mine'); setOpenCategory(id); go('insights') }} invites={family?.partner ? [] : family?.received ?? []} onAnswered={answered} people={people} money={money} onPay={(reminder) => { setShown('mine'); setPaying(reminder); go('ledger') }} />
            <TopSwitch icon={amountsHidden ? 'eyeOff' : 'eye'} label="Hide amounts" title={amountsHidden ? 'Show amounts' : 'Hide amounts'} on={amountsHidden} onChange={toggleAmounts} />
            {family?.partner && view !== 'settings' && view !== 'people' && <TopSwitch icon="family" label="Family" title={shown === 'family' ? 'Show only mine' : 'Show Family'} on={shown === 'family'} onChange={(on) => changeScreen(() => setShown(on ? 'family' : 'mine'), on)} />}
            {/* On phones Settings is a tab in the bar at the bottom instead. */}
            {!partner && <a className="tool-btn desktop-only" href="#/settings" aria-label="Settings" title="Settings" aria-current={view === 'settings' ? 'page' : undefined} onClick={(event) => { event.preventDefault(); go('settings') }}><Icon name="settings" /></a>}
            <button type="button" className="tool-btn" aria-label="Sign out" title={`Sign out ${name}`} onClick={() => api.signOut()}><Icon name="signout" /></button>
          </div>
        </div>
      </header>
      <main className="main">
        {partner ? <>
          {view === 'ledger' && <Family key={partner.username} planning={planning} onPlanning={() => setPlanning(false)} partner={partner} month={month} onMonth={setMonth} currency={profile.preferredCurrency} money={money} onEnded={endFamily} />}
          {view === 'investments' && <FamilyGoals key={partner.username} partner={partner} currency={profile.preferredCurrency} money={money} onEnded={endFamily} />}
          {view === 'insights' && <FamilyInsights key={partner.username} partner={partner} period={launchPeriod(launch) ?? 'financial'} money={money} onEnded={endFamily} />}
        </> : <>
          {view === 'ledger' && <Ledger planning={planning} onPlanning={() => setPlanning(false)} paying={paying} onPaying={() => setPaying(null)} onReminders={setReminders} month={month} onMonth={setMonth} name={name} partner={family?.partner?.name} jointChanges={jointChanges} jointOpen={jointOpen} onJointOpened={() => setJointOpen(null)} currency={profile.preferredCurrency} money={money} />}
          {view === 'investments' && <Investments money={money} amountsHidden={amountsHidden} wealth={wealth} onWealth={setWealth} netWorth={netWorth} onNetWorth={setNetWorth} />}
          {view === 'insights' && <Analytics name={name} category={openCategory} onCategory={() => setOpenCategory(null)} onLimits={() => void checkLimits()} period={launchPeriod(launch) ?? 'financial'} money={money} amountsHidden={amountsHidden} />}
        </>}
        {/* The key starts it afresh for another person, so that nobody sees what was read for someone else. */}
        {view === 'settings' && <Settings key={profile.id} profile={profile} launch={launch} family={family} joint={joint} onJoint={checkJoint} people={people} onDeleted={() => { setDeleted(true); void api.forgetSession() }} onFamily={checkFamily} money={money} onProfile={() => api.getProfile().then(setProfile)} onLaunch={setLaunch} />}
        {view === 'people' && (people ? <People username={profile.username} onChanged={checkPeople} /> : <p role="status">This screen is only for the person who runs this ledger.</p>)}
      </main>
    </div>
  )
}
