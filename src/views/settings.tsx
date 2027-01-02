import { Fragment, useEffect, useRef, useState } from 'react'
import { AppError, isLinked, plainError } from '../services/errors'
import { Banner, Button, Field, onSubmit } from '../components/ui'
import { Icon, type IconName } from '../components/icons'
import { formatDate, parseNonNegativeAmount, parsePositiveAmount, parseRate, todayIso } from '../lib/format'
import type { Account, CardRow, CategorySetting, LoanRow, Person, Profile, Widgets } from '../services/repository'
import * as api from '../services/repository'
import { PERIODS, readLaunchScreen, type LaunchScreen } from '../domain/launch'
import { savedLimit } from '../domain/cardHealth'
import { accountType } from '../domain/accounts'
import { ownAccounts, type JointStatus } from '../domain/joint'
import { JointCardFields, cardInviteProblem, type CardInvite } from './joint'
import { inviteCard } from '../services/joint'
import { savedDigits } from '../domain/lastFour'
import { AccountEditor, DigitsInput, SHORT_DIGITS } from './accountEditor'
import { closesIn, closingMonth, endAfter, lenderOf, readMonths, shortMonth } from '../domain/loanMonths'
import { WIDGETS, widgetShown } from '../domain/widgets'
import { ExportPanel } from './exportPanel'
import { ImportPanel } from './importPanel'
import type { RecurringRule } from '../domain/recurring'
import { isCardEmi, type CardEmi } from '../domain/cardEmi'
import { CardEmiForm, CardEmiTable } from './cardEmis'
import { RecurringPanel, SourceSelect, readSource } from './recurringPanel'
import type { FamilyStatus } from '../domain/family'
import { CategorySettings } from './categorySettings'
import { TagSettings } from './tagSettings'
import type { Tag } from '../domain/tags'
import { FamilyPanel } from './familyPanel'
import type { PeopleWaiting } from '../services/repository'
import { DeleteAccount, EmailPanel } from './accountHelp'
import { waitingText } from './people'

export function Settings({ profile, launch, family, joint, people: toAnswer, onFamily, onJoint, money, onProfile, onLaunch, onDeleted }: { profile: Profile; launch: LaunchScreen; family: FamilyStatus | null; /** Null while joint accounts cannot be stored yet. */ joint: JointStatus | null; onJoint: () => Promise<void>; /** Null for everyone who does not run this ledger. */ people: PeopleWaiting | null; onDeleted: () => void; onFamily: () => Promise<void>; money: (value: string) => string; onProfile: () => Promise<void>; onLaunch: (screen: LaunchScreen) => void }) {
  const [categories, setCategories] = useState<CategorySetting[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [cards, setCards] = useState<CardRow[]>([])
  const [loans, setLoans] = useState<LoanRow[]>([])
  const [people, setPeople] = useState<Person[]>([])
  /** Null while loading, or while recurring entries cannot be stored yet. */
  const [rules, setRules] = useState<RecurringRule[] | null>(null)
  /** Null while loading, or while tags cannot be stored yet. */
  const [tags, setTags] = useState<Tag[] | null>(null)
  const [confirm, setConfirm] = useState('')
  const [widgets, setWidgets] = useState<Widgets | null>(null)
  const latestWidgets = useRef<Widgets>({})
  const [error, setError] = useState('')
  /** Stays on the screen, unlike other errors, because nothing below it is complete. */
  const [loadError, setLoadError] = useState('')
  const [info, setInfo] = useState('')
  const [displayName, setDisplayName] = useState(profile.displayName)
  const [currency, setCurrency] = useState(profile.preferredCurrency)
  const [timezone, setTimezone] = useState(profile.timezone)
  const [launchScreen, setLaunchScreen] = useState(launch)
  const [busy, setBusy] = useState(false)
  /** False while the last 4 digits cannot be stored yet. Their fields are then left out. */
  const [storesDigits, setStoresDigits] = useState(false)
  /** The same for overdrafts, pockets and wallets. */
  const [storesTypes, setStoresTypes] = useState(false)
  const [editingAccount, setEditingAccount] = useState('')
  const [addingAccount, setAddingAccount] = useState(false)

  useEffect(() => {
    let active = true
    // Something may have been added while this was on its way. The list read after that is newer, so it stays.
    const unlessNewer = <T,>(loaded: T[]) => (current: T[]) => current.length ? current : loaded
    Promise.all([api.listCategorySettings(), api.listAccounts(), api.getWidgets(), api.listCards(), api.listLoans(), api.listPeople().catch(() => [] as Person[])])
      .then(([nextCategories, nextAccounts, nextWidgets, nextCards, nextLoans, nextPeople]) => {
        if (!active) return
        setCategories(unlessNewer(nextCategories))
        setAccounts(unlessNewer(nextAccounts))
        latestWidgets.current = nextWidgets
        setWidgets(nextWidgets)
        setCards(unlessNewer(nextCards))
        setLoans(unlessNewer(nextLoans))
        setPeople(unlessNewer(nextPeople))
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

  /** False while backups cannot be made yet. */
  const [backups, setBackups] = useState(false)
  useEffect(() => { void api.canBackUp().then(setBackups) }, [])
  /** Shows what an import has added to the lists on this page. */
  const reload = async () => {
    const [nextCategories, nextAccounts, nextCards, nextLoans, nextPeople, nextRules] = await Promise.all([api.listCategories(), api.listAccounts(), api.listCards(), api.listLoans(), api.listPeople(), api.listRecurring()])
    setCategories(nextCategories)
    setAccounts(nextAccounts)
    setCards(nextCards)
    setLoans(nextLoans)
    setPeople(nextPeople)
    setRules(nextRules)
  }

  const showProfile = () => {
    setDisplayName(profile.displayName)
    setCurrency(profile.preferredCurrency)
    setTimezone(profile.timezone)
    setLaunchScreen(launch)
  }
  useEffect(showProfile, [profile.id, profile.displayName, profile.preferredCurrency, profile.timezone, launch])
  const profileChanged = displayName !== profile.displayName || currency !== profile.preferredCurrency || timezone !== profile.timezone || launchScreen !== launch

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

  const visibleWidgetCount = WIDGETS.filter((item) => widgetShown(widgets ?? {}, item.key)).length
  const ownCategories = categories.filter((category) => !category.mergedInto)
  const activeCategoryCount = ownCategories.filter((category) => category.enabled).length
  const goToSection = (id: string) => {
    const section = document.getElementById(id)
    if (section instanceof HTMLDetailsElement) section.open = true
    section?.scrollIntoView({ block: 'start' })
  }

  /** False while what a loan is paid from cannot be stored yet. */
  const [storesSource, setStoresSource] = useState(false)
  useEffect(() => { void api.canStoreLastFour().then(setStoresDigits); void api.canStoreAccountTypes().then(setStoresTypes); void api.canStoreLoanSource().then(setStoresSource) }, [])
  useEffect(() => { api.listRecurring().then(setRules).catch((err) => setError(plainError(err))) }, [profile.id])
  useEffect(() => { api.listTags().then(setTags).catch((err) => setError(plainError(err))) }, [profile.id])
  useEffect(() => { if (rules && window.location.hash.endsWith('/recurring')) goToSection('settings-recurring') }, [rules !== null])
  useEffect(() => { if (family && window.location.hash.endsWith('/family')) goToSection('settings-family') }, [family !== null, rules !== null])

  const accountSaved = async (message: string, problem?: string) => {
    setEditingAccount('')
    setAddingAccount(false)
    setAccounts(await api.listAccounts())
    await onJoint()
    setError(problem ?? '')
    setInfo(problem ? '' : message)
  }
  /** Stopping Family also ends joint accounts and shared cards. */
  const familyChanged = async () => {
    await onFamily()
    await onJoint()
    setAccounts(await api.listAccounts())
    setCards(await api.listCards())
  }
  const invited = (account: Account) => joint?.sent.some((item) => item.account === account.id)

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
          ['settings-directory', 'Credit cards, people / vendors & loans'],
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
        await api.updateProfile({ displayName, preferredCurrency: currency, timezone })
        if (launchScreen !== launch) {
          latestWidgets.current = { ...latestWidgets.current, launchScreen }
          await api.saveLaunchScreen(launchScreen)
        }
        await onProfile()
        onLaunch(launchScreen)
        setInfo('Profile saved.')
      }, setBusy, setError)}>
        <div className="settings-profile-heading"><h2>Profile</h2><span>Username: <strong>{profile.username}</strong></span></div>
        <div className="settings-profile-fields">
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
      <EmailPanel username={profile.username} optional={toAnswer !== null} onInfo={setInfo} />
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
        <summary><SectionIcon name="tag" /><span><strong>Categories</strong><small>{activeCategoryCount} active · {ownCategories.length} total</small></span></summary>
        <div className="settings-disclosure-content">
        <CategorySettings categories={categories} onCategories={setCategories} onError={setError} onInfo={setInfo} />
        </div>
      </details>
      <details className="panel settings-card settings-disclosure" id="settings-accounts">
        <summary><SectionIcon name="bank" /><span><strong>Accounts & opening balances</strong><small>{count(accounts.length, 'account', 'accounts')}</small></span></summary>
        <div className="settings-disclosure-content">
        <div className="settings-record-grid">
          {accounts.map((account) => <article className={`settings-record${editingAccount === account.id ? ' is-editing' : ''}${account.enabled ? '' : ' is-archived'}`} key={account.id}>
            {editingAccount === account.id ? (
              <AccountEditor account={account} storesDigits={storesDigits} storesTypes={storesTypes} onCancel={() => setEditingAccount('')} onError={setError} joint={joint} onSaved={(message = 'Account updated.', problem) => accountSaved(message, problem)} />
            ) : <>
              <span className="kind-icon"><Icon name={accountType(account.kind).icon} size={18} /></span>
              <div><strong>{account.name}</strong><span>{accountType(account.kind).label}{account.lastFour ? ` ••${account.lastFour}` : ''} · opening balance on {formatDate(account.openingOn)}{account.enabled ? '' : account.wasJoint ? ' · was joint, closed' : ' · disabled'}{account.joint ? ` · joint with ${account.joint.name}` : invited(account) ? ' · invite sent' : ''}</span></div>
              <b>{money(account.openingBalance)}</b>
              <Pencil label={`Edit ${account.name}`} onClick={() => { setAddingAccount(false); setEditingAccount(account.id) }} />
              {!account.joint && <Trash label={`Delete ${account.name}`} confirm={confirm === account.id} onAsk={() => setConfirm(account.id)} onConfirm={() => api.deleteAccount(account.id).then(async () => { setConfirm(''); setAccounts(await api.listAccounts()); setInfo('Account deleted.') }).catch(async (err) => {
                if (isLinked(err)) {
                  try {
                    await api.saveAccount({ id: account.id, name: account.name, kind: account.kind, openingBalance: account.openingBalance, openingOn: account.openingOn, enabled: false })
                    setConfirm('')
                    setAccounts(await api.listAccounts())
                    setInfo('This account has transaction history, so it was disabled instead of deleted. Edit it to enable it again.')
                  } catch (archiveError) { setError(blockedDelete(archiveError)) }
                } else setError(blockedDelete(err))
              })} />}
            </>}
          </article>)}
        </div>
        {addingAccount ? (
          <AccountEditor account={null} storesDigits={storesDigits} storesTypes={storesTypes} onCancel={() => setAddingAccount(false)} onError={setError} joint={joint} onSaved={(message = 'Account added.', problem) => accountSaved(message, problem)} />
        ) : <button type="button" className="add-row" onClick={() => { setEditingAccount(''); setAddingAccount(true) }}><Icon name="plus" size={18} />Add account</button>}
        </div>
      </details>
      {rules && <RecurringPanel rules={rules} partner={family?.partner?.name} onChanged={async () => setRules(await api.listRecurring())} accounts={accounts} cards={cards} money={money} onError={setError} onInfo={setInfo} />}
      {family && <FamilyPanel status={family} accounts={accounts} cards={cards} loans={loans} onStatus={familyChanged} onError={setError} onInfo={setInfo} />}
      <details className="panel settings-card settings-disclosure" id="settings-directory">
        <summary><SectionIcon name="card" /><span><strong>Credit cards, people / vendors & loans</strong><small>{count(cards.length, 'credit card', 'credit cards')} · {count(people.length, 'person / vendor', 'people / vendors')} · {count(loans.length, 'loan', 'loans')}</small></span></summary>
        <div className="settings-disclosure-content">
      <Directory
        money={money}
        storesDigits={storesDigits}
        storesSource={storesSource}
        accounts={ownAccounts(accounts)}
        allAccounts={accounts}
        joint={joint?.cardsSent ? joint : null}
        onJoint={onJoint}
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
      {tags && <details className="panel settings-card settings-disclosure" id="settings-tags">
        <summary><SectionIcon name="person" /><span><strong>Tags</strong><small>{tags.length === 0 ? 'Who an expense was for' : count(tags.length, 'tag', 'tags')}</small></span></summary>
        <div className="settings-disclosure-content">
          <TagSettings tags={tags} confirm={confirm} onConfirm={setConfirm} onTags={setTags} onError={setError} onInfo={setInfo} />
        </div>
      </details>}
      <details className="panel settings-card settings-disclosure" id="settings-export">
        <summary><SectionIcon name="download" /><span><strong>Export data</strong><small>{backups ? 'Download a spreadsheet, or a full backup' : 'Download your data for Excel or Google Sheets'}</small></span></summary>
        <div className="settings-disclosure-content">
          <ExportPanel backups={backups} onError={setError} onInfo={setInfo} />
        </div>
      </details>
      <details className="panel settings-card settings-disclosure" id="settings-import">
        <summary><SectionIcon name="upload" /><span><strong>Import data</strong><small>{backups ? 'Add what is in a backup, or in an older version of Ledger' : 'Copy entries from an older version of Ledger in this browser'}</small></span></summary>
        <div className="settings-disclosure-content">
          <ImportPanel backups={backups} onImported={reload} onError={setError} onInfo={setInfo} />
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

function Directory({ money, storesDigits, storesSource, accounts, allAccounts, joint, onJoint, emis, onEmis, cards, loans, people, confirm, onConfirm, onError, onInfo, onCards, onLoans, onPeople }: {
  money: (value: string) => string
  storesDigits: boolean
  storesSource: boolean
  /** One's own. */
  accounts: Account[]
  allAccounts: Account[]
  /** Null while cards cannot be shared yet. */
  joint: JointStatus | null
  onJoint: () => Promise<void>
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
  /** Null while the card being added or changed is not to be shared. */
  const [cardInvite, setCardInvite] = useState<CardInvite | null>(null)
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
  /** Null until something is picked. The account or card chosen as the lender, such as "account:<id>". A card makes the loan a card EMI. */
  const [pickedLender, setPickedLender] = useState<string | null>(null)
  const sources = [...accounts.filter((account) => account.enabled).map((account) => `account:${account.id}`), ...cards.filter((card) => card.enabled).map((card) => `card:${card.id}`)]
  // The only one there is needs no picking.
  const lenderSource = pickedLender ?? (sources.length === 1 ? sources[0] : '')
  const source = readSource(lenderSource)
  const fail = (err: unknown) => onError(blockedDelete(err))
  const cardChanged = async (message: string) => {
    setEditCard('')
    setAddingCard(false)
    setCardInvite(null)
    onCards(await api.listCards())
    if (joint) await onJoint()
    onInfo(message)
  }
  const sharing = (card: CardRow | null) => joint && (
    <tr className="card-sharing"><td colSpan={storesDigits ? 7 : 6}><JointCardFields card={card} accounts={allAccounts} status={joint} invite={cardInvite} onInvite={setCardInvite} onChanged={cardChanged} onError={onError} /></td></tr>
  )
  /** Only the one who made a shared card can change it. */
  const changes = (card: CardRow) => editCard === card.id && (!card.joint || card.joint.mine)
  /** The limit can be left blank. It is then saved as zero, which stands for not entered. */
  const saveCard = (card?: CardRow) => {
    const creditLimit = parseNonNegativeAmount(cardLimit.replace(/[,\s]/g, ''))
    if (!creditLimit) { onError('Enter a valid credit limit, or leave it blank.'); return }
    const lastFour = storesDigits ? savedDigits(cardDigits) : undefined
    if (storesDigits && lastFour === undefined) { onError(SHORT_DIGITS); return }
    if (cardInvite && cardInviteProblem(cardInvite)) { onError(cardInviteProblem(cardInvite)); return }
    onError('')
    const saved = api.saveCard({ id: card?.id, name: cardName, bank: cardBank, creditLimit, billingDay: Number(cardBill), dueDay: Number(cardDue), enabled: card?.enabled ?? true, lastFour })
    saved
      .then(async (id) => {
        let problem = ''
        if (cardInvite) await inviteCard(id, cardInvite.username, cardInvite.payer).catch((err) => { problem = `The card is saved, but the invite was not sent. ${plainError(err)}` })
        await cardChanged(problem ? '' : cardInvite ? 'Card saved. If this person uses Ledger, they’ll see your invite.' : card ? 'Credit card updated.' : 'Credit card added.')
        if (problem) onError(problem)
      })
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
    if (storesSource ? !source.accountId : !lender.trim()) { onError(storesSource ? 'Choose the lender.' : 'Enter the lender.'); return }
    const accountId = storesSource ? source.accountId : undefined
    // The name is kept with the loan too, for when the account is deleted.
    const lenderName = accounts.find((account) => account.id === accountId)?.name ?? lender
    onError('')
    const save = async () => {
      if (!loan) return api.addLoan({ name: loanName, lender: lenderName, amount: amount ?? '', emi: monthlyEmi, rate: yearlyRate, firstDue, endDate: months === null ? '' : endAfter([firstDue], months), lastFour, accountId })
      // Months left as they were keep the end date, so that saving another change does not move it.
      const endDate = loan.status !== 'active' || months === loan.emisRemaining ? loan.endDate : months === null ? '' : await api.loanEndAfter(loan.id, months)
      await api.changeLoan({ id: loan.id, name: loanName, lender: lenderName, emi: monthlyEmi, rate: yearlyRate, endDate, lastFour, accountId })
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
      <h3>Credit cards <span>{cards.length}</span></h3>
      <p className="hint">A debit card spends from its bank account, so add that under Accounts instead.</p>
      <div className="ledger-table">
        <table>
          <thead><tr><th>Name</th>{storesDigits && <th>Last 4</th>}<th>Bank</th><th>Bill day</th><th>Due day</th><th>Limit</th><th className="actions-head"></th></tr></thead>
          <tbody>
            {cards.map((card) => (
              <Fragment key={card.id}>
              <tr>
                <td>{changes(card) ? <input className="inline-input" aria-label="Card name" value={cardName} onChange={(event) => setCardName(event.target.value)} /> : <>{card.name}{card.joint ? <small className="card-shared">Shared with {card.joint.name}</small> : joint?.cardsSent?.some((item) => item.card === card.id) ? <small className="card-shared">Invite sent</small> : card.wasJoint && <small className="card-shared">Was shared, closed</small>}</>}</td>
                {storesDigits && <td>{changes(card) ? <DigitsInput inline value={cardDigits} onChange={setCardDigits} /> : card.lastFour ?? '—'}</td>}
                <td>{changes(card) ? <input className="inline-input" aria-label="Bank" value={cardBank} onChange={(event) => setCardBank(event.target.value)} /> : (card.bank === card.name ? '—' : card.bank)}</td>
                <td>{changes(card) ? <input className="inline-input" aria-label="Bill day" inputMode="numeric" value={cardBill} onChange={(event) => setCardBill(event.target.value)} /> : card.billingDay}</td>
                <td>{changes(card) ? <input className="inline-input" aria-label="Due day" inputMode="numeric" value={cardDue} onChange={(event) => setCardDue(event.target.value)} /> : card.dueDay}</td>
                <td>{changes(card) ? <input className="inline-input" aria-label="Credit limit" inputMode="decimal" placeholder="Optional" value={cardLimit} onChange={(event) => setCardLimit(event.target.value)} /> : savedLimit(card.creditLimit) === null ? '—' : money(card.creditLimit)}</td>
                <td>
                  <div className="row-actions">
                    {changes(card)
                      ? <button type="button" className="edit-icon" aria-label="Save card" onClick={() => saveCard(card)}><Icon name="check" size={18} /></button>
                      : editCard === card.id ? <button type="button" className="edit-icon" aria-label="Close" onClick={() => setEditCard('')}><Icon name="close" size={18} /></button>
                      : <Pencil label="Edit card" onClick={() => { setEditCard(card.id); setAddingCard(false); setCardInvite(null); setCardName(card.name); setCardDigits(card.lastFour ?? ''); setCardBank(card.bank === card.name ? '' : card.bank); setCardBill(String(card.billingDay)); setCardDue(String(card.dueDay)); setCardLimit(savedLimit(card.creditLimit) === null ? '' : card.creditLimit) }} />}
                    {!card.joint && <Trash label="Delete card" confirm={confirm === card.id} onAsk={() => onConfirm(card.id)} onConfirm={() => api.deleteCard(card.id).then(async () => { onConfirm(''); onCards(await api.listCards()); onInfo('Credit card deleted.') }).catch(fail)} />}
                  </div>
                </td>
              </tr>
              {editCard === card.id && sharing(card)}
              </Fragment>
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
                    <button type="button" className="edit-icon" aria-label="Cancel" onClick={() => { setAddingCard(false); setCardInvite(null) }}><Icon name="close" size={18} /></button>
                  </div>
                </td>
              </tr>
            )}
            {addingCard && sharing(null)}
            <tr><td colSpan={storesDigits ? 7 : 6}><button type="button" className="add-row" onClick={() => { setAddingCard(true); setCardInvite(null); setEditCard(''); setCardName(''); setCardDigits(''); setCardBank(''); setCardBill('1'); setCardDue('1'); setCardLimit('') }}><Icon name="plus" size={18} />Add credit card</button></td></tr>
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
          <thead><tr><th>Name</th>{storesDigits && <th>Last 4</th>}<th>Lender</th><th>EMI</th><th>Interest</th><th>Months left</th><th className="actions-head"></th></tr></thead>
          <tbody>
            {loans.map((loan) => (
              <tr key={loan.id}>
                <td>{editLoan === loan.id ? <input className="inline-input" aria-label="Loan name" value={loanName} onChange={(event) => setLoanName(event.target.value)} /> : loan.name}</td>
                {storesDigits && <td>{editLoan === loan.id ? <DigitsInput inline value={loanDigits} onChange={setLoanDigits} /> : loan.lastFour ?? '—'}</td>}
                <td>{editLoan !== loan.id ? lenderOf(loan, accounts)
                  : storesSource ? <span className="inline-source"><SourceSelect label="Lender" empty={loan.lender === loan.name ? 'Choose' : `Choose (was ${loan.lender})`} value={lenderSource} accounts={accounts} cards={[]} onChange={setPickedLender} /></span>
                  : <input className="inline-input" aria-label="Lender" value={lender} onChange={(event) => setLender(event.target.value)} />}</td>
                <td>{editLoan === loan.id ? <input className="inline-input" aria-label="EMI" value={emi} onChange={(event) => setEmi(event.target.value)} /> : money(loan.emiAmount)}</td>
                <td>{editLoan === loan.id && loan.status === 'active' ? <input className="inline-input" aria-label="Interest rate, % a year" inputMode="decimal" placeholder="% a year" value={rate} onChange={(event) => setRate(event.target.value)} /> : Number(loan.annualInterestRate) > 0 ? `${Number(loan.annualInterestRate)}%` : '—'}</td>
                <td>{editLoan === loan.id && loan.status === 'active' ? <><input className="inline-input" inputMode="numeric" aria-label="Months left" value={monthsLeft} onChange={(event) => setMonthsLeft(event.target.value)} /><small className="loan-closes" role="status">{closesIn(monthsLeft, loan.emisRemaining, closingMonth(loan))}</small></> : loan.status === 'active' ? <>{loan.emisRemaining}<small className="loan-closes">Closes {shortMonth(closingMonth(loan))}</small></> : '—'}</td>
                <td>
                  <div className="row-actions">
                    {editLoan === loan.id
                      ? <button type="button" className="edit-icon" aria-label="Save loan" onClick={() => saveLoan(loan)}><Icon name="check" size={18} /></button>
                      : <Pencil label="Edit loan" onClick={() => { setEditLoan(loan.id); setPickedLender(loan.accountId ? `account:${loan.accountId}` : ''); setLoanName(loan.name); setLoanDigits(loan.lastFour ?? ''); setLender(loan.lender); setEmi(loan.emiAmount); setRate(Number(loan.annualInterestRate) > 0 ? String(Number(loan.annualInterestRate)) : ''); setMonthsLeft(loan.status === 'active' ? String(loan.emisRemaining) : '') }} />}
                    <Trash label="Delete loan" confirm={confirm === loan.id} onAsk={() => onConfirm(loan.id)} onConfirm={() => removeLoan(loan)} />
                  </div>
                </td>
              </tr>
            ))}
            {addingLoan && (
              <tr><td colSpan={6 + Number(storesDigits)}>
                <div className="settings-loan-form">
                  {storesSource && <Field label="Lender"><SourceSelect value={lenderSource} accounts={accounts} cards={cards} onChange={setPickedLender} /></Field>}
                  {storesSource && !lenderSource ? <>
                    <p className="hint">{sources.length ? 'Choose where the loan is. An account makes it an ordinary loan. A credit card makes it a card EMI, billed on that card each month.' : 'Add the account or credit card this loan is with first. It is then listed here.'}</p>
                    <div className="row-actions"><Button type="button" tone="ghost" onClick={() => setAddingLoan(false)}>Cancel</Button></div>
                  </> : source.cardId ? <CardEmiForm cardId={source.cardId} cards={cards} onChanged={onEmis} onError={onError} onClose={() => setAddingLoan(false)} /> : <>
                  <Field label="Loan name"><input value={loanName} onChange={(event) => setLoanName(event.target.value)} /></Field>
                  {!storesSource && <Field label="Lender"><input value={lender} onChange={(event) => setLender(event.target.value)} /></Field>}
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
            <tr><td colSpan={6 + Number(storesDigits)}><button type="button" className="add-row" onClick={() => { setAddingLoan(true); setPickedLender(null); setEditLoan(''); setMonthsLeft(''); setLoanName(''); setLoanDigits(''); setLender(''); setPrincipal(''); setEmi(''); setRate('') }}><Icon name="plus" size={18} />Add loan</button></td></tr>
          </tbody>
        </table>
      </div>
      <CardEmiTable emis={emis} cards={cards} money={money} confirm={confirm} onConfirm={onConfirm} onChanged={onEmis} onError={onError} />
    </div>
  )
}
