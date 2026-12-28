import { useEffect, useRef, useState } from 'react'
import { AppError, isLinked, plainError } from '../services/errors'
import { Banner, Button, Field, onSubmit } from '../components/ui'
import { Icon, type IconName } from '../components/icons'
import { formatDate, parseNonNegativeAmount, parsePositiveAmount, parseRate, todayIso } from '../lib/format'
import type { Account, CardRow, Category, LoanRow, Person, Profile, Widgets } from '../services/repository'
import * as api from '../services/repository'
import { PERIODS, readLaunchScreen, type LaunchScreen } from '../domain/launch'
import { savedLimit } from '../domain/cardHealth'
import { savedDigits, typedDigits, withDigits } from '../domain/lastFour'
import { closesIn, closingMonth, endAfter, readMonths, shortMonth } from '../domain/loanMonths'
import { WIDGETS, widgetShown } from '../domain/widgets'
import { ExportPanel } from './exportPanel'
import type { RecurringRule } from '../domain/recurring'
import { isCardEmi, type CardEmi } from '../domain/cardEmi'
import { CardEmiForm, CardEmiTable } from './cardEmis'
import { RecurringPanel, SourceSelect, readSource } from './recurringPanel'
import type { FamilyStatus } from '../domain/family'
import { FamilyPanel } from './familyPanel'
import type { PeopleWaiting } from '../services/repository'
import { DeleteAccount, EmailPanel } from './accountHelp'
import { waitingText } from './people'

export function Settings({ profile, launch, family, people: toAnswer, onFamily, money, onProfile, onLaunch, onDeleted }: { profile: Profile; launch: LaunchScreen; family: FamilyStatus | null; /** Null for everyone who does not run this ledger. */ people: PeopleWaiting | null; onDeleted: () => void; onFamily: () => Promise<void>; money: (value: string) => string; onProfile: () => Promise<void>; onLaunch: (screen: LaunchScreen) => void }) {
  const [categories, setCategories] = useState<Category[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [cards, setCards] = useState<CardRow[]>([])
  const [loans, setLoans] = useState<LoanRow[]>([])
  const [people, setPeople] = useState<Person[]>([])
  /** Null while loading, or while recurring entries cannot be stored yet. */
  const [rules, setRules] = useState<RecurringRule[] | null>(null)
  const [confirm, setConfirm] = useState('')
  const [widgets, setWidgets] = useState<Widgets | null>(null)
  const latestWidgets = useRef<Widgets>({})
  const [error, setError] = useState('')
  /** Stays on the screen, unlike other errors, because nothing below it is complete. */
  const [loadError, setLoadError] = useState('')
  const [info, setInfo] = useState('')
  const [username, setUsername] = useState(profile.username)
  const [displayName, setDisplayName] = useState(profile.displayName)
  const [currency, setCurrency] = useState(profile.preferredCurrency)
  const [timezone, setTimezone] = useState(profile.timezone)
  const [launchScreen, setLaunchScreen] = useState(launch)
  const [busy, setBusy] = useState(false)
  const [categoryName, setCategoryName] = useState('')
  const [categoryKind, setCategoryKind] = useState<'expense' | 'income'>('expense')
  const [accountName, setAccountName] = useState('')
  const [accountDigits, setAccountDigits] = useState('')
  /** False while the last 4 digits cannot be stored yet. Their fields are then left out. */
  const [storesDigits, setStoresDigits] = useState(false)
  const [accountKind, setAccountKind] = useState<Account['kind']>('bank')
  const [opening, setOpening] = useState('0')
  const [openingOn, setOpeningOn] = useState('')
  const [editingAccount, setEditingAccount] = useState('')
  const [addingAccount, setAddingAccount] = useState(false)
  const [accountEnabled, setAccountEnabled] = useState(true)

  useEffect(() => {
    let active = true
    Promise.all([api.listCategories(), api.listAccounts(), api.getWidgets(), api.listCards(), api.listLoans(), api.listPeople().catch(() => [] as Person[])])
      .then(([nextCategories, nextAccounts, nextWidgets, nextCards, nextLoans, nextPeople]) => {
        if (!active) return
        setCategories(nextCategories)
        setAccounts(nextAccounts)
        latestWidgets.current = nextWidgets
        setWidgets(nextWidgets)
        setCards(nextCards)
        setLoans(nextLoans)
        setPeople(nextPeople)
      })
      .catch((err) => active && setLoadError(plainError(err)))
    return () => { active = false }
  }, [profile.id])

  useEffect(() => {
    if (!info) return
    // What went wrong before has since worked.
    setError('')
    const timer = window.setTimeout(() => setInfo(''), 6000)
    return () => window.clearTimeout(timer)
  }, [info])

  useEffect(() => {
    if (!error) return
    const timer = window.setTimeout(() => setError(''), 10_000)
    return () => window.clearTimeout(timer)
  }, [error])

  const showProfile = () => {
    setUsername(profile.username)
    setDisplayName(profile.displayName)
    setCurrency(profile.preferredCurrency)
    setTimezone(profile.timezone)
    setLaunchScreen(launch)
  }
  useEffect(showProfile, [profile.username, profile.displayName, profile.preferredCurrency, profile.timezone, launch])
  const profileChanged = username !== profile.username || displayName !== profile.displayName || currency !== profile.preferredCurrency || timezone !== profile.timezone || launchScreen !== launch

  /** Switches move at once and save on their own. A failed save puts back what is stored. */
  const toggleWidget = (key: string, shown: boolean) => {
    const next = { ...latestWidgets.current, [key]: shown }
    latestWidgets.current = next
    setWidgets(next)
    setError('')
    api.saveWidgets(next).catch(async (err) => {
      setError(plainError(err))
      const stored = await api.getWidgets()
      latestWidgets.current = stored
      setWidgets(stored)
    }).catch(() => undefined)
  }
  const toggleCategory = (category: Category, enabled: boolean) => {
    const show = (enabled: boolean) => setCategories((current) => current.map((item) => item.id === category.id ? { ...item, enabled } : item))
    show(enabled)
    setError('')
    api.saveCategory({ id: category.id, name: category.name, kind: category.kind, enabled }).catch((err) => { show(!enabled); setError(plainError(err)) })
  }

  const visibleWidgetCount = WIDGETS.filter((item) => widgetShown(widgets ?? {}, item.key)).length
  const activeCategoryCount = categories.filter((category) => category.enabled).length
  const goToSection = (id: string) => {
    const section = document.getElementById(id)
    if (section instanceof HTMLDetailsElement) section.open = true
    section?.scrollIntoView({ block: 'start' })
  }

  /** False while what a loan is paid from cannot be stored yet. */
  const [storesSource, setStoresSource] = useState(false)
  useEffect(() => { void api.canStoreLastFour().then(setStoresDigits); void api.canStoreLoanSource().then(setStoresSource) }, [])
  /** What to store for an account. Cash has no number. */
  const digitsToSave = () => !storesDigits ? undefined : accountKind === 'cash' ? null : savedDigits(accountDigits)
  const digitsShort = () => storesDigits && digitsToSave() === undefined
  useEffect(() => { api.listRecurring().then(setRules).catch((err) => setError(plainError(err))) }, [profile.id])
  useEffect(() => { if (rules && window.location.hash.endsWith('/recurring')) goToSection('settings-recurring') }, [rules !== null])
  useEffect(() => { if (family && window.location.hash.endsWith('/family')) goToSection('settings-family') }, [family !== null, rules !== null])

  return (
    <section className="settings-page">
      <header className="settings-heading">
        <div>
          <h1>Settings</h1>
          <p>Profile, preferences, and saved financial details.</p>
        </div>
        <div className="settings-avatar" aria-hidden="true">{(profile.displayName || profile.username).slice(0, 1).toUpperCase()}</div>
      </header>
      <nav className="settings-nav" aria-label="Settings sections">
        {[
          ['settings-profile', 'Profile'],
          ['settings-preferences', 'Preferences'],
          ['settings-widgets', 'Dashboard'],
          ['settings-categories', 'Categories'],
          ['settings-accounts', 'Accounts'],
          ...(rules ? [['settings-recurring', 'Recurring entries']] : []),
          ...(family ? [['settings-family', 'Family']] : []),
          ['settings-directory', 'Cards, people / vendors & loans'],
          ['settings-export', 'Export'],
          ['settings-import', 'Import'],
          ...(toAnswer ? [] : [['settings-delete', 'Delete account']]),
        ].map(([id, label]) => <button key={id} type="button" onClick={() => goToSection(id)}>{label}</button>)}
      </nav>
      {loadError && <Banner tone="error">{loadError}</Banner>}
      {(error || info) && <div className="settings-message">
        <div>{error && <Banner tone="error">{error}</Banner>}{info && <Banner tone="ok">{info}</Banner>}</div>
        <button type="button" className="edit-icon" aria-label="Dismiss message" onClick={() => { setError(''); setInfo('') }}><Icon name="close" size={18} /></button>
      </div>}
      <form className="panel settings-card settings-profile" id="settings-profile" onSubmit={onSubmit(async () => {
        await api.updateProfile({ username, displayName, preferredCurrency: currency, timezone })
        if (launchScreen !== launch) {
          latestWidgets.current = { ...latestWidgets.current, launchScreen }
          await api.saveLaunchScreen(launchScreen)
        }
        await onProfile()
        onLaunch(launchScreen)
        setInfo('Profile saved.')
      }, setBusy, setError)}>
        <div className="settings-profile-heading"><h2>Profile</h2></div>
        <div className="settings-profile-fields">
          <Field label="Username"><input value={username} onChange={(event) => setUsername(event.target.value)} /></Field>
          <Field label="Display name"><input value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></Field>
          <Field label="Currency"><input value={currency} onChange={(event) => setCurrency(event.target.value)} maxLength={3} /></Field>
          <Field label="Timezone"><input value={timezone} onChange={(event) => setTimezone(event.target.value)} /></Field>
          <Field label="Open the app on">
            <select value={launchScreen} onChange={(event) => setLaunchScreen(readLaunchScreen(event.target.value))}>
              <option value="ledger">Ledger: current month</option>
              {PERIODS.map((item) => <option key={item.mode} value={`insights:${item.mode}`}>Insights: {item.label}</option>)}
            </select>
          </Field>
        </div>
        <div className="settings-profile-actions">
          <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</Button>
          {profileChanged && !busy && <><Button type="button" tone="ghost" onClick={showProfile}>Cancel</Button><span>You have unsaved changes.</span></>}
        </div>
      </form>
      {toAnswer && <div className="panel settings-card settings-email">
        <div className="settings-email-line">
          <div><h2>People</h2><p>{waitingText(toAnswer) || 'Nobody is waiting for you. Approve, block or help people here.'}</p></div>
          <a className="text-btn" href="#/people">Open People</a>
        </div>
      </div>}
      <EmailPanel username={profile.username} onInfo={setInfo} />
      <div className="panel settings-card settings-preferences" id="settings-preferences">
        <div className="settings-preference-title"><h2>Preferences</h2><span>Financial year · April–March</span></div>
        <Field label="Appearance">
          <select defaultValue={localStorage.getItem('ledger-theme') === 'dark' ? 'dark' : 'light'} onChange={(event) => {
            localStorage.setItem('ledger-theme', event.target.value)
            document.documentElement.dataset.theme = event.target.value
          }}>
            <option value="light">Light mode</option>
            <option value="dark">Dark mode</option>
          </select>
        </Field>
      </div>
      <details className="panel settings-card settings-disclosure" id="settings-widgets">
        <summary><SectionIcon name="grid" /><span><strong>Dashboard widgets</strong><small>{visibleWidgetCount} of {WIDGETS.length} shown</small></span></summary>
        <div className="settings-disclosure-content">
          {(['Reminders', 'Ledger', 'Insights'] as const).map((place) => (
            <fieldset key={place} className="settings-widgets" disabled={widgets === null}>
              <legend>{place === 'Reminders' ? place : `${place} screen`}</legend>
              <div className="settings-options">
                {WIDGETS.filter((item) => item.place === place).map((item) => (
                  <label key={item.key} className="settings-option">
                    <input type="checkbox" checked={widgetShown(widgets ?? {}, item.key)} onChange={(event) => toggleWidget(item.key, event.target.checked)} />
                    <span>{item.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <p className="hint">Changes save as you make them.</p>
        </div>
      </details>
      <details className="panel settings-card settings-disclosure" id="settings-categories">
        <summary><SectionIcon name="tag" /><span><strong>Categories</strong><small>{activeCategoryCount} active · {categories.length} total</small></span></summary>
        <div className="settings-disclosure-content">
        <div className="settings-list">
        {categories.map((category) => (
          <label key={category.id} className="settings-list-row">
            <input type="checkbox" checked={category.enabled} onChange={(event) => toggleCategory(category, event.target.checked)} />
            <span className="settings-record-name">{category.name}</span><span className="settings-tag">{category.kind}</span>
          </label>
        ))}
        </div>
        <div className="row">
          <input className="settings-add-input" placeholder="New category" value={categoryName} onChange={(event) => setCategoryName(event.target.value)} />
          <select className="settings-add-select" value={categoryKind} onChange={(event) => setCategoryKind(event.target.value as 'expense' | 'income')}><option value="expense">Expense</option><option value="income">Income</option></select>
          <Button onClick={() => api.saveCategory({ name: categoryName, kind: categoryKind, enabled: true }).then(async () => { setCategoryName(''); setCategories(await api.listCategories()) }).catch((err) => setError(plainError(err)))}>Add</Button>
        </div>
        </div>
      </details>
      <details className="panel settings-card settings-disclosure" id="settings-accounts">
        <summary><SectionIcon name="bank" /><span><strong>Accounts & opening balances</strong><small>{count(accounts.length, 'account', 'accounts')}</small></span></summary>
        <div className="settings-disclosure-content">
        <div className="settings-record-grid">
          {accounts.map((account) => <article className={`settings-record${editingAccount === account.id ? ' is-editing' : ''}${account.enabled ? '' : ' is-archived'}`} key={account.id}>
            {editingAccount === account.id ? (
              <div className="settings-account-editor">
                <Field label="Account name"><input value={accountName} onChange={(event) => setAccountName(event.target.value)} /></Field>
                <Field label="Kind"><select value={accountKind} onChange={(event) => setAccountKind(event.target.value as Account['kind'])}><option value="bank">Bank</option><option value="cash">Cash</option><option value="upi">UPI</option></select></Field>
                {storesDigits && accountKind !== 'cash' && <Field label="Last 4 digits (optional)"><DigitsInput value={accountDigits} onChange={setAccountDigits} /></Field>}
                <Field label="Opening balance"><input inputMode="decimal" value={opening} onChange={(event) => setOpening(event.target.value)} /></Field>
                <Field label="Opening date (optional)"><input type="date" value={openingOn} onChange={(event) => setOpeningOn(event.target.value)} /></Field>
                {!openingOn && <p className="hint">Left blank, it stays {formatDate(account.openingOn)}.</p>}
                <label className="settings-option settings-account-enabled"><input type="checkbox" checked={accountEnabled} onChange={(event) => setAccountEnabled(event.target.checked)} /><span>Available for new entries</span></label>
                <div className="settings-account-actions"><Button type="button" tone="ghost" onClick={() => setEditingAccount('')}>Cancel</Button><Button type="button" onClick={() => {
                  const amount = parseNonNegativeAmount(opening)
                  if (!accountName.trim() || !amount) { setError('Enter an account name and a valid opening balance.'); return }
                  if (digitsShort()) { setError(SHORT_DIGITS); return }
                  api.saveAccount({ id: account.id, name: accountName, kind: accountKind, openingBalance: amount, openingOn: openingOn || account.openingOn, enabled: accountEnabled, lastFour: digitsToSave() })
                    .then(async () => { setEditingAccount(''); setAccounts(await api.listAccounts()); setInfo('Account updated.') })
                    .catch((err) => setError(plainError(err)))
                }}>Save account</Button></div>
              </div>
            ) : <>
              <span className="kind-icon"><Icon name={account.kind === 'bank' ? 'bank' : account.kind === 'upi' ? 'phone' : 'receipt'} size={18} /></span>
              <div><strong>{account.name}</strong><span>{account.kind === 'upi' ? 'UPI' : account.kind === 'bank' ? 'Bank' : 'Cash'}{account.lastFour ? ` ••${account.lastFour}` : ''} · opening balance on {formatDate(account.openingOn)}{account.enabled ? '' : ' · disabled'}</span></div>
              <b>{money(account.openingBalance)}</b>
              <Pencil label={`Edit ${account.name}`} onClick={() => { setEditingAccount(account.id); setAccountName(account.name); setAccountDigits(account.lastFour ?? ''); setAccountKind(account.kind); setOpening(account.openingBalance); setOpeningOn(account.openingOn); setAccountEnabled(account.enabled) }} />
              <Trash label={`Delete ${account.name}`} confirm={confirm === account.id} onAsk={() => setConfirm(account.id)} onConfirm={() => api.deleteAccount(account.id).then(async () => { setConfirm(''); setAccounts(await api.listAccounts()); setInfo('Account deleted.') }).catch(async (err) => {
                if (isLinked(err)) {
                  try {
                    await api.saveAccount({ id: account.id, name: account.name, kind: account.kind, openingBalance: account.openingBalance, openingOn: account.openingOn, enabled: false })
                    setConfirm('')
                    setAccounts(await api.listAccounts())
                    setInfo('This account has transaction history, so it was disabled instead of deleted. Edit it to enable it again.')
                  } catch (archiveError) { setError(blockedDelete(archiveError)) }
                } else setError(blockedDelete(err))
              })} />
            </>}
          </article>)}
        </div>
        {addingAccount ? (
          <div className="settings-account-editor settings-account-add">
            <Field label="Account name"><input value={accountName} onChange={(event) => setAccountName(event.target.value)} /></Field>
            <Field label="Kind"><select value={accountKind} onChange={(event) => setAccountKind(event.target.value as Account['kind'])}><option value="bank">Bank</option><option value="cash">Cash</option><option value="upi">UPI</option></select></Field>
            {storesDigits && accountKind !== 'cash' && <Field label="Last 4 digits (optional)"><DigitsInput value={accountDigits} onChange={setAccountDigits} /></Field>}
            <Field label="Opening balance"><input inputMode="decimal" value={opening} onChange={(event) => setOpening(event.target.value)} /></Field>
            <Field label="Opening date (optional)"><input type="date" value={openingOn} onChange={(event) => setOpeningOn(event.target.value)} /></Field>
            {!openingOn && <p className="hint">Left blank, the opening balance is what the account holds today. Entries dated before then do not change it.</p>}
            <div className="settings-account-actions">
              <Button type="button" tone="ghost" onClick={() => setAddingAccount(false)}>Cancel</Button>
              <Button type="button" onClick={() => {
                const amount = parseNonNegativeAmount(opening)
                if (!accountName.trim() || !amount) {
                  setError('Enter an account name and a valid opening balance.')
                  return
                }
                if (digitsShort()) { setError(SHORT_DIGITS); return }
                api.saveAccount({ name: accountName, kind: accountKind, openingBalance: amount, openingOn: openingOn || todayIso(), enabled: true, lastFour: digitsToSave() })
                  .then(async () => { setAddingAccount(false); setAccountName(''); setOpening('0'); setOpeningOn(''); setAccounts(await api.listAccounts()); setInfo('Account added.') })
                  .catch((err) => setError(plainError(err)))
              }}>Save account</Button>
            </div>
          </div>
        ) : <button type="button" className="add-row" onClick={() => { setEditingAccount(''); setAccountName(''); setAccountDigits(''); setAccountKind('bank'); setOpening('0'); setOpeningOn(''); setAddingAccount(true) }}><Icon name="plus" size={18} />Add account</button>}
        </div>
      </details>
      {rules && <RecurringPanel rules={rules} onChanged={async () => setRules(await api.listRecurring())} accounts={accounts} cards={cards} money={money} onError={setError} onInfo={setInfo} />}
      {family && <FamilyPanel status={family} accounts={accounts} cards={cards} loans={loans} rules={rules ?? []} onStatus={onFamily} onError={setError} onInfo={setInfo} />}
      <details className="panel settings-card settings-disclosure" id="settings-directory">
        <summary><SectionIcon name="card" /><span><strong>Cards, people / vendors & loans</strong><small>{count(cards.length, 'card', 'cards')} · {count(people.length, 'person / vendor', 'people / vendors')} · {count(loans.length, 'loan', 'loans')}</small></span></summary>
        <div className="settings-disclosure-content">
      <Directory
        money={money}
        storesDigits={storesDigits}
        storesSource={storesSource}
        accounts={accounts}
        emis={(rules ?? []).filter(isCardEmi)}
        onEmis={async (message) => { setInfo(message); setRules(await api.listRecurring()) }}
        cards={cards}
        loans={loans}
        people={people}
        confirm={confirm}
        onConfirm={setConfirm}
        onError={setError}
        onInfo={setInfo}
        onCards={setCards}
        onLoans={setLoans}
        onPeople={setPeople}
      />
        </div>
      </details>
      <details className="panel settings-card settings-disclosure" id="settings-export">
        <summary><SectionIcon name="download" /><span><strong>Export data</strong><small>Download your entries for Excel or Google Sheets</small></span></summary>
        <div className="settings-disclosure-content">
          <ExportPanel onError={setError} onInfo={setInfo} />
        </div>
      </details>
      <details className="panel settings-card settings-disclosure" id="settings-import">
        <summary><SectionIcon name="upload" /><span><strong>Import data</strong><small>Copy entries from an older version of Ledger in this browser</small></span></summary>
        <div className="settings-disclosure-content">
        <p>If this browser still has entries from an older version of Ledger, you can copy them into this account. Entries with the same name, amount and date are skipped.</p>
        <Button onClick={() => {
          const raw = window.localStorage.getItem('ledger.v1')
          if (!raw) {
            setInfo('No previous ledger data was found in this browser.')
            return
          }
          let parsed: unknown
          try { parsed = JSON.parse(raw) } catch { setError('The saved browser data could not be read.'); return }
          api.importLegacyPayload(parsed).then((result) => setInfo(result.message)).catch((err) => setError(plainError(err)))
        }}>Import from this browser</Button>
        </div>
      </details>
      {!toAnswer && <details className="panel settings-card settings-disclosure" id="settings-delete">
        <summary><SectionIcon name="trash" /><span><strong>Delete account</strong><small>Delete your account and everything in it</small></span></summary>
        <div className="settings-disclosure-content"><DeleteAccount username={profile.username} onDeleted={onDeleted} /></div>
      </details>}
    </section>
  )
}

function count(total: number, one: string, many: string): string {
  return `${total} ${total === 1 ? one : many}`
}

function blockedDelete(err: unknown): string {
  if (err instanceof AppError && err.code === '23503') return 'This record has entries, so it cannot be deleted. You can still edit it.'
  return plainError(err)
}

export function SectionIcon({ name }: { name: IconName }) {
  return <span className="kind-icon"><Icon name={name} size={18} /></span>
}

export function Pencil({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="edit-icon" aria-label={label} onClick={onClick}>
      <Icon name="edit" size={18} />
    </button>
  )
}

export function Trash({ label, confirm, onAsk, onConfirm }: { label: string; confirm: boolean; onAsk: () => void; onConfirm: () => void }) {
  return confirm ? (
    <button type="button" className="delete-confirm" aria-label={`Confirm ${label}`} onClick={onConfirm}>
      Delete
    </button>
  ) : (
    <button type="button" className="edit-icon" aria-label={label} onClick={onAsk}>
      <Icon name="trash" size={18} />
    </button>
  )
}

const SHORT_DIGITS = 'Enter all of the last 4 digits, or leave them blank.'

function DigitsInput({ value, onChange, inline = false }: { value: string; onChange: (digits: string) => void; inline?: boolean }) {
  return <input className={inline ? 'inline-input' : undefined} aria-label={inline ? 'Last 4 digits' : undefined} inputMode="numeric" autoComplete="off" placeholder={inline ? 'Optional' : 'e.g. 4321'} value={value} onChange={(event) => onChange(typedDigits(event.target.value))} />
}

function Directory({ money, storesDigits, storesSource, accounts, emis, onEmis, cards, loans, people, confirm, onConfirm, onError, onInfo, onCards, onLoans, onPeople }: {
  money: (value: string) => string
  storesDigits: boolean
  storesSource: boolean
  accounts: Account[]
  emis: CardEmi[]
  /** After a card EMI is added, changed or deleted. */
  onEmis: (message: string) => Promise<void>
  cards: CardRow[]
  loans: LoanRow[]
  people: Person[]
  confirm: string
  onConfirm: (key: string) => void
  onError: (message: string) => void
  onInfo: (message: string) => void
  onCards: (cards: CardRow[]) => void
  onLoans: (loans: LoanRow[]) => void
  onPeople: (people: Person[]) => void
}) {
  const [cardName, setCardName] = useState('')
  const [cardBank, setCardBank] = useState('')
  const [cardDigits, setCardDigits] = useState('')
  const [loanDigits, setLoanDigits] = useState('')
  const [cardBill, setCardBill] = useState('1')
  const [cardDue, setCardDue] = useState('1')
  const [cardLimit, setCardLimit] = useState('')
  const [editCard, setEditCard] = useState('')
  const [personName, setPersonName] = useState('')
  const [editPerson, setEditPerson] = useState('')
  const [loanName, setLoanName] = useState('')
  const [lender, setLender] = useState('')
  const [principal, setPrincipal] = useState('')
  const [emi, setEmi] = useState('')
  const [rate, setRate] = useState('')
  const [editLoan, setEditLoan] = useState('')
  const [monthsLeft, setMonthsLeft] = useState('')
  const [addingCard, setAddingCard] = useState(false)
  const [addingLoan, setAddingLoan] = useState(false)
  /** What the loan is paid from, such as "account:<id>". A card makes it a card EMI. */
  const [paidFrom, setPaidFrom] = useState('')
  const source = readSource(paidFrom)
  const sources = [...accounts.filter((account) => account.enabled).map((account) => `account:${account.id}`), ...cards.filter((card) => card.enabled).map((card) => `card:${card.id}`)]
  const fail = (err: unknown) => onError(blockedDelete(err))
  /** The limit can be left blank. It is then saved as zero, which stands for not entered. */
  const saveCard = (card?: CardRow) => {
    const creditLimit = parseNonNegativeAmount(cardLimit.replace(/[,\s]/g, ''))
    if (!creditLimit) { onError('Enter a valid credit limit, or leave it blank.'); return }
    const lastFour = storesDigits ? savedDigits(cardDigits) : undefined
    if (storesDigits && lastFour === undefined) { onError(SHORT_DIGITS); return }
    onError('')
    api.saveCard({ id: card?.id, name: cardName, bank: cardBank, creditLimit, billingDay: Number(cardBill), dueDay: Number(cardDue), enabled: card?.enabled ?? true, lastFour })
      .then(async () => { if (card) setEditCard(''); else setAddingCard(false); onCards(await api.listCards()); onInfo(card ? 'Card updated.' : 'Card added.') })
      .catch(fail)
  }
  const saveLoan = (loan?: LoanRow) => {
    const amount = parsePositiveAmount(principal.replace(/[,\s]/g, ''))
    const monthlyEmi = parsePositiveAmount(emi.replace(/[,\s]/g, ''))
    const yearlyRate = parseRate(rate)
    // EMIs of a new loan are due on the 1st, from this month.
    const firstDue = `${todayIso().slice(0, 8)}01`
    if (!loanName.trim()) { onError('Enter a loan name.'); return }
    if (!loan && !amount) { onError('Enter a valid outstanding amount greater than zero.'); return }
    if (!monthlyEmi) { onError('Enter a valid monthly EMI greater than zero.'); return }
    if (!yearlyRate) { onError('Enter an interest rate from 0 to 100, or leave it blank.'); return }
    const months = readMonths(monthsLeft)
    if (months === undefined) { onError('Enter the months left as a whole number from 1 to 600, or leave it blank.'); return }
    const lastFour = storesDigits ? savedDigits(loanDigits) : undefined
    if (storesDigits && lastFour === undefined) { onError(SHORT_DIGITS); return }
    const accountId = storesSource ? source.accountId : undefined
    onError('')
    const save = async () => {
      if (!loan) return api.addLoan({ name: loanName, lender, amount: amount ?? '', emi: monthlyEmi, rate: yearlyRate, firstDue, endDate: months === null ? '' : endAfter([firstDue], months), lastFour, accountId })
      // Months left as they were keep the end date, so that saving another change does not move it.
      const endDate = loan.status !== 'active' || months === loan.emisRemaining ? loan.endDate : months === null ? '' : await api.loanEndAfter(loan.id, months)
      await api.changeLoan({ id: loan.id, name: loanName, lender, emi: monthlyEmi, rate: yearlyRate, endDate, lastFour, accountId })
    }
    save()
      .then(async () => { if (loan) setEditLoan(''); else setAddingLoan(false); onLoans(await api.listLoans()); onInfo(loan ? 'Loan updated.' : 'Loan added.') })
      .catch(fail)
  }
  const removeLoan = (loan: LoanRow) => {
    onError('')
    api.deleteLoan(loan.id)
      .then(async () => { onConfirm(''); onLoans(await api.listLoans()); onInfo('Loan deleted. EMIs you already paid stay in your ledger.') })
      .catch(fail)
  }
  return (
    <div className="settings-directory">
      <h3>Cards <span>{cards.length}</span></h3>
      <div className="ledger-table">
        <table>
          <thead><tr><th>Name</th>{storesDigits && <th>Last 4</th>}<th>Bank</th><th>Bill day</th><th>Due day</th><th>Limit</th><th className="actions-head"></th></tr></thead>
          <tbody>
            {cards.map((card) => (
              <tr key={card.id}>
                <td>{editCard === card.id ? <input className="inline-input" aria-label="Card name" value={cardName} onChange={(event) => setCardName(event.target.value)} /> : card.name}</td>
                {storesDigits && <td>{editCard === card.id ? <DigitsInput inline value={cardDigits} onChange={setCardDigits} /> : card.lastFour ?? '—'}</td>}
                <td>{editCard === card.id ? <input className="inline-input" aria-label="Bank" value={cardBank} onChange={(event) => setCardBank(event.target.value)} /> : (card.bank === card.name ? '—' : card.bank)}</td>
                <td>{editCard === card.id ? <input className="inline-input" aria-label="Bill day" inputMode="numeric" value={cardBill} onChange={(event) => setCardBill(event.target.value)} /> : card.billingDay}</td>
                <td>{editCard === card.id ? <input className="inline-input" aria-label="Due day" inputMode="numeric" value={cardDue} onChange={(event) => setCardDue(event.target.value)} /> : card.dueDay}</td>
                <td>{editCard === card.id ? <input className="inline-input" aria-label="Credit limit" inputMode="decimal" placeholder="Optional" value={cardLimit} onChange={(event) => setCardLimit(event.target.value)} /> : savedLimit(card.creditLimit) === null ? '—' : money(card.creditLimit)}</td>
                <td>
                  <div className="row-actions">
                    {editCard === card.id
                      ? <button type="button" className="edit-icon" aria-label="Save card" onClick={() => saveCard(card)}><Icon name="check" size={18} /></button>
                      : <Pencil label="Edit card" onClick={() => { setEditCard(card.id); setCardName(card.name); setCardDigits(card.lastFour ?? ''); setCardBank(card.bank === card.name ? '' : card.bank); setCardBill(String(card.billingDay)); setCardDue(String(card.dueDay)); setCardLimit(savedLimit(card.creditLimit) === null ? '' : card.creditLimit) }} />}
                    <Trash label="Delete card" confirm={confirm === card.id} onAsk={() => onConfirm(card.id)} onConfirm={() => api.deleteCard(card.id).then(async () => { onConfirm(''); onCards(await api.listCards()); onInfo('Card deleted.') }).catch(fail)} />
                  </div>
                </td>
              </tr>
            ))}
            {addingCard && (
              <tr>
                <td><input className="inline-input" aria-label="Card name" value={cardName} onChange={(event) => setCardName(event.target.value)} /></td>
                {storesDigits && <td><DigitsInput inline value={cardDigits} onChange={setCardDigits} /></td>}
                <td><input className="inline-input" aria-label="Bank" value={cardBank} onChange={(event) => setCardBank(event.target.value)} /></td>
                <td><input className="inline-input" aria-label="Bill day" inputMode="numeric" value={cardBill} onChange={(event) => setCardBill(event.target.value)} /></td>
                <td><input className="inline-input" aria-label="Due day" inputMode="numeric" value={cardDue} onChange={(event) => setCardDue(event.target.value)} /></td>
                <td><input className="inline-input" aria-label="Credit limit" inputMode="decimal" placeholder="Optional" value={cardLimit} onChange={(event) => setCardLimit(event.target.value)} /></td>
                <td>
                  <div className="row-actions">
                    <button type="button" className="edit-icon" aria-label="Save card" onClick={() => saveCard()}><Icon name="check" size={18} /></button>
                    <button type="button" className="edit-icon" aria-label="Cancel" onClick={() => setAddingCard(false)}><Icon name="close" size={18} /></button>
                  </div>
                </td>
              </tr>
            )}
            <tr><td colSpan={storesDigits ? 7 : 6}><button type="button" className="add-row" onClick={() => { setAddingCard(true); setEditCard(''); setCardName(''); setCardDigits(''); setCardBank(''); setCardBill('1'); setCardDue('1'); setCardLimit('') }}><Icon name="plus" size={18} />Add card</button></td></tr>
          </tbody>
        </table>
      </div>
      <h3>People / Vendors <span>{people.length}</span></h3>
      <div className="ledger-table">
        <table>
          <thead><tr><th>Name</th><th className="actions-head"></th></tr></thead>
          <tbody>
            {people.map((person) => (
              <tr key={person.id}>
                <td>{editPerson === person.id ? <input className="inline-input" aria-label="Person or vendor name" value={personName} onChange={(event) => setPersonName(event.target.value)} /> : person.name}</td>
                <td>
                  <div className="row-actions">
                    {editPerson === person.id
                      ? <button type="button" className="edit-icon" aria-label="Save person or vendor" onClick={() => api.savePerson({ id: person.id, name: personName }).then(async () => { setEditPerson(''); onPeople(await api.listPeople()); onInfo('Person / vendor updated.') }).catch(fail)}><Icon name="check" size={18} /></button>
                      : <Pencil label="Edit person or vendor" onClick={() => { setEditPerson(person.id); setPersonName(person.name) }} />}
                    <Trash label="Delete person or vendor" confirm={confirm === person.id} onAsk={() => onConfirm(person.id)} onConfirm={() => api.deletePerson(person.id).then(async () => { onConfirm(''); onPeople(await api.listPeople()); onInfo('Person / vendor deleted.') }).catch(fail)} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Loans <span>{loans.length}</span></h3>
      <div className="ledger-table">
        <table>
          <thead><tr><th>Name</th>{storesDigits && <th>Last 4</th>}<th>Lender</th>{storesSource && <th>Paid from</th>}<th>EMI</th><th>Interest</th><th>Months left</th><th className="actions-head"></th></tr></thead>
          <tbody>
            {loans.map((loan) => (
              <tr key={loan.id}>
                <td>{editLoan === loan.id ? <input className="inline-input" aria-label="Loan name" value={loanName} onChange={(event) => setLoanName(event.target.value)} /> : loan.name}</td>
                {storesDigits && <td>{editLoan === loan.id ? <DigitsInput inline value={loanDigits} onChange={setLoanDigits} /> : loan.lastFour ?? '—'}</td>}
                <td>{editLoan === loan.id ? <input className="inline-input" aria-label="Lender" value={lender} onChange={(event) => setLender(event.target.value)} /> : loan.lender}</td>
                {storesSource && <td>{editLoan === loan.id ? <span className="inline-source"><SourceSelect label="Paid from" value={paidFrom} accounts={accounts} cards={[]} onChange={setPaidFrom} /></span> : withDigits(accounts.find((account) => account.id === loan.accountId) ?? { name: '—' })}</td>}
                <td>{editLoan === loan.id ? <input className="inline-input" aria-label="EMI" value={emi} onChange={(event) => setEmi(event.target.value)} /> : money(loan.emiAmount)}</td>
                <td>{editLoan === loan.id && loan.status === 'active' ? <input className="inline-input" aria-label="Interest rate, % a year" inputMode="decimal" placeholder="% a year" value={rate} onChange={(event) => setRate(event.target.value)} /> : Number(loan.annualInterestRate) > 0 ? `${Number(loan.annualInterestRate)}%` : '—'}</td>
                <td>{editLoan === loan.id && loan.status === 'active' ? <><input className="inline-input" inputMode="numeric" aria-label="Months left" value={monthsLeft} onChange={(event) => setMonthsLeft(event.target.value)} /><small className="loan-closes" role="status">{closesIn(monthsLeft, loan.emisRemaining, closingMonth(loan))}</small></> : loan.status === 'active' ? <>{loan.emisRemaining}<small className="loan-closes">Closes {shortMonth(closingMonth(loan))}</small></> : '—'}</td>
                <td>
                  <div className="row-actions">
                    {editLoan === loan.id
                      ? <button type="button" className="edit-icon" aria-label="Save loan" onClick={() => saveLoan(loan)}><Icon name="check" size={18} /></button>
                      : <Pencil label="Edit loan" onClick={() => { setEditLoan(loan.id); setPaidFrom(loan.accountId ? `account:${loan.accountId}` : ''); setLoanName(loan.name); setLoanDigits(loan.lastFour ?? ''); setLender(loan.lender); setEmi(loan.emiAmount); setRate(Number(loan.annualInterestRate) > 0 ? String(Number(loan.annualInterestRate)) : ''); setMonthsLeft(loan.status === 'active' ? String(loan.emisRemaining) : '') }} />}
                    <Trash label="Delete loan" confirm={confirm === loan.id} onAsk={() => onConfirm(loan.id)} onConfirm={() => removeLoan(loan)} />
                  </div>
                </td>
              </tr>
            ))}
            {addingLoan && (
              <tr><td colSpan={6 + Number(storesDigits) + Number(storesSource)}>
                <div className="settings-loan-form">
                  {storesSource && sources.length > 0 && <Field label="Paid from"><SourceSelect value={paidFrom} accounts={accounts} cards={cards} onChange={setPaidFrom} /></Field>}
                  {storesSource && sources.length > 0 && !paidFrom ? <>
                    <p className="hint">An account makes it an ordinary loan. A credit card makes it a card EMI, billed on that card each month.</p>
                    <div className="row-actions"><Button type="button" tone="ghost" onClick={() => setAddingLoan(false)}>Cancel</Button></div>
                  </> : source.cardId ? <CardEmiForm cardId={source.cardId} cards={cards} onChanged={onEmis} onError={onError} onClose={() => setAddingLoan(false)} /> : <>
                  <Field label="Loan name"><input value={loanName} onChange={(event) => setLoanName(event.target.value)} /></Field>
                  <Field label="Lender (optional)"><input value={lender} onChange={(event) => setLender(event.target.value)} /></Field>
                  {storesDigits && <Field label="Last 4 digits (optional)"><DigitsInput value={loanDigits} onChange={setLoanDigits} /></Field>}
                  <Field label="Outstanding amount"><input inputMode="decimal" placeholder="e.g. 1200000" value={principal} onChange={(event) => setPrincipal(event.target.value)} /></Field>
                  <Field label="Monthly EMI"><input inputMode="decimal" placeholder="e.g. 25000" value={emi} onChange={(event) => setEmi(event.target.value)} /></Field>
                  <Field label="Interest rate, % a year (optional)"><input inputMode="decimal" placeholder="e.g. 9.5" value={rate} onChange={(event) => setRate(event.target.value)} /></Field>
                  <Field label="Months left (optional)"><input inputMode="numeric" placeholder="e.g. 48" value={monthsLeft} onChange={(event) => setMonthsLeft(event.target.value)} />{readMonths(monthsLeft) && <small className="loan-closes" role="status">{closesIn(monthsLeft, 1, `${todayIso().slice(0, 7)}-01`)}</small>}</Field>
                  <p className="hint">The outstanding amount is what you still owe today. Months left counts this month’s EMI. Leave it blank to work it out from the amount and EMI. You can change it later, for example after a prepayment.</p>
                  <div className="row-actions">
                    <Button type="button" tone="ghost" onClick={() => setAddingLoan(false)}>Cancel</Button>
                    <Button type="button" onClick={() => saveLoan()}>Save loan</Button>
                  </div>
                  </>}
                </div>
              </td></tr>
            )}
            <tr><td colSpan={6 + Number(storesDigits) + Number(storesSource)}><button type="button" className="add-row" onClick={() => { setAddingLoan(true); setPaidFrom(sources.length === 1 ? sources[0] : ''); setEditLoan(''); setMonthsLeft(''); setLoanName(''); setLoanDigits(''); setLender(''); setPrincipal(''); setEmi(''); setRate('') }}><Icon name="plus" size={18} />Add loan</button></td></tr>
          </tbody>
        </table>
      </div>
      <CardEmiTable emis={emis} cards={cards} money={money} confirm={confirm} onConfirm={onConfirm} onChanged={onEmis} onError={onError} />
    </div>
  )
}
