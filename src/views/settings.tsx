import { useEffect, useState } from 'react'
import { Banner, Button, Field, onSubmit } from '../components/ui'
import { parseNonNegativeAmount, parsePositiveAmount } from '../lib/format'
import type { Account, CardRow, Category, LoanRow, Person, Profile, Widgets } from '../services/repository'
import * as api from '../services/repository'

const widgetLabels: { key: string; label: string }[] = [
  { key: 'expectedIncome', label: 'Expected income' },
  { key: 'expenses', label: 'Expenses paid' },
  { key: 'upcomingDues', label: 'Upcoming and overdue' },
  { key: 'outstandingDebt', label: 'Loan principal' },
  { key: 'receivables', label: 'Receivables' },
  { key: 'projected', label: 'Projected closing' },
  { key: 'available', label: 'Available cash' },
  { key: 'chart', label: 'Chart' },
  { key: 'upcoming', label: 'Due list' },
  { key: 'emi', label: 'EMI summary' },
]

export function Settings({ profile, onProfile }: { profile: Profile; onProfile: () => void }) {
  const [categories, setCategories] = useState<Category[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [cards, setCards] = useState<CardRow[]>([])
  const [loans, setLoans] = useState<LoanRow[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [confirm, setConfirm] = useState('')
  const [widgets, setWidgets] = useState<Widgets>({})
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [username, setUsername] = useState(profile.username)
  const [displayName, setDisplayName] = useState(profile.displayName)
  const [currency, setCurrency] = useState(profile.preferredCurrency)
  const [timezone, setTimezone] = useState(profile.timezone)
  const [busy, setBusy] = useState(false)
  const [categoryName, setCategoryName] = useState('')
  const [categoryKind, setCategoryKind] = useState<'expense' | 'income'>('expense')
  const [accountName, setAccountName] = useState('')
  const [accountKind, setAccountKind] = useState<Account['kind']>('bank')
  const [opening, setOpening] = useState('0')
  const [openingOn, setOpeningOn] = useState('')
  const [editingAccount, setEditingAccount] = useState('')
  const [addingAccount, setAddingAccount] = useState(false)
  const [accountEnabled, setAccountEnabled] = useState(true)

  useEffect(() => {
    Promise.all([api.listCategories(), api.listAccounts(), api.getWidgets(), api.listCards(), api.listLoans(), api.listPeople().catch(() => [] as Person[])])
      .then(([nextCategories, nextAccounts, nextWidgets, nextCards, nextLoans, nextPeople]) => {
        setCategories(nextCategories)
        setAccounts(nextAccounts)
        setWidgets(nextWidgets)
        setCards(nextCards)
        setLoans(nextLoans)
        setPeople(nextPeople)
      })
      .catch((err: Error) => setError(err.message))
  }, [profile.id])

  const visibleWidgetCount = widgetLabels.filter((item) => widgets[item.key] !== false).length
  const activeCategoryCount = categories.filter((category) => category.enabled).length
  const goToSection = (id: string) => {
    const section = document.getElementById(id)
    if (section instanceof HTMLDetailsElement) section.open = true
    section?.scrollIntoView({ block: 'start' })
  }

  return (
    <section className="settings-page">
      <header className="settings-heading">
        <div>
          <span className="settings-kicker">PERSONAL WORKSPACE</span>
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
          ['settings-directory', 'Cards, people & loans'],
          ['settings-import', 'Data'],
        ].map(([id, label]) => <button key={id} type="button" onClick={() => goToSection(id)}>{label}</button>)}
      </nav>
      {error && <Banner tone="error">{error}</Banner>}
      {info && <Banner tone="ok">{info}</Banner>}
      <form className="panel settings-card settings-profile" id="settings-profile" onSubmit={onSubmit(async () => {
        await api.updateProfile({ username, displayName, preferredCurrency: currency, timezone })
        onProfile()
        setInfo('Profile saved.')
      }, setBusy, setError)}>
        <div className="settings-profile-heading"><h2>Profile</h2><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</Button></div>
        <div className="settings-profile-fields">
          <Field label="Username"><input value={username} onChange={(event) => setUsername(event.target.value)} /></Field>
          <Field label="Display name"><input value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></Field>
          <Field label="Currency"><input value={currency} onChange={(event) => setCurrency(event.target.value)} maxLength={3} /></Field>
          <Field label="Timezone"><input value={timezone} onChange={(event) => setTimezone(event.target.value)} /></Field>
        </div>
      </form>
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
        <summary><span><strong>Dashboard widgets</strong><small>{visibleWidgetCount} of {widgetLabels.length} shown</small></span></summary>
        <div className="settings-disclosure-content">
          <div className="settings-options">
            {widgetLabels.map((item) => (
              <label key={item.key} className="settings-option">
                <input type="checkbox" checked={widgets[item.key] !== false} onChange={(event) => setWidgets({ ...widgets, [item.key]: event.target.checked })} />
                <span>{item.label}</span>
              </label>
            ))}
          </div>
          <Button onClick={() => api.saveWidgets(widgets).then(() => setInfo('Widgets saved.')).catch((err: Error) => setError(err.message))}>Save widgets</Button>
        </div>
      </details>
      <details className="panel settings-card settings-disclosure" id="settings-categories">
        <summary><span><strong>Categories</strong><small>{activeCategoryCount} active · {categories.length} total</small></span></summary>
        <div className="settings-disclosure-content">
        <div className="settings-list">
        {categories.map((category) => (
          <label key={category.id} className="settings-list-row">
            <input type="checkbox" checked={category.enabled} onChange={(event) => api.saveCategory({ id: category.id, name: category.name, kind: category.kind, enabled: event.target.checked }).then(() => setCategories(categories.map((item) => item.id === category.id ? { ...item, enabled: event.target.checked } : item)))} />
            <span className="settings-record-name">{category.name}</span><span className="settings-tag">{category.kind}</span>
          </label>
        ))}
        </div>
        <div className="row">
          <input className="settings-add-input" placeholder="New category" value={categoryName} onChange={(event) => setCategoryName(event.target.value)} />
          <select className="settings-add-select" value={categoryKind} onChange={(event) => setCategoryKind(event.target.value as 'expense' | 'income')}><option value="expense">Expense</option><option value="income">Income</option></select>
          <Button onClick={() => api.saveCategory({ name: categoryName, kind: categoryKind, enabled: true }).then(async () => { setCategoryName(''); setCategories(await api.listCategories()) }).catch((err: Error) => setError(err.message))}>Add</Button>
        </div>
        </div>
      </details>
      <details className="panel settings-card settings-disclosure" id="settings-accounts">
        <summary><span><strong>Accounts & opening balances</strong><small>{accounts.length} accounts</small></span></summary>
        <div className="settings-disclosure-content">
        <div className="settings-record-grid">
          {accounts.map((account) => <article className={`settings-record${editingAccount === account.id ? ' is-editing' : ''}${account.enabled ? '' : ' is-archived'}`} key={account.id}>
            {editingAccount === account.id ? (
              <div className="settings-account-editor">
                <Field label="Account name"><input value={accountName} onChange={(event) => setAccountName(event.target.value)} /></Field>
                <Field label="Kind"><select value={accountKind} onChange={(event) => setAccountKind(event.target.value as Account['kind'])}><option value="bank">Bank</option><option value="cash">Cash</option><option value="upi">UPI</option></select></Field>
                <Field label="Opening balance"><input inputMode="decimal" value={opening} onChange={(event) => setOpening(event.target.value)} /></Field>
                <Field label="Opening date"><input type="date" value={openingOn} onChange={(event) => setOpeningOn(event.target.value)} /></Field>
                <label className="settings-option settings-account-enabled"><input type="checkbox" checked={accountEnabled} onChange={(event) => setAccountEnabled(event.target.checked)} /><span>Available for new entries</span></label>
                <div className="settings-account-actions"><Button type="button" tone="ghost" onClick={() => setEditingAccount('')}>Cancel</Button><Button type="button" onClick={() => {
                  const amount = parseNonNegativeAmount(opening)
                  if (!accountName.trim() || !amount || !openingOn) { setError('Enter an account name, valid opening balance, and opening date.'); return }
                  api.saveAccount({ id: account.id, name: accountName, kind: accountKind, openingBalance: amount, openingOn, enabled: accountEnabled })
                    .then(async () => { setEditingAccount(''); setAccounts(await api.listAccounts()); setInfo('Account updated.') })
                    .catch((err: Error) => setError(err.message))
                }}>Save account</Button></div>
              </div>
            ) : <>
              <span className="settings-record-mark">{account.kind === 'bank' ? 'B' : account.kind === 'upi' ? 'U' : '₹'}</span>
              <div><strong>{account.name}</strong><span>{account.kind} · opening {account.openingOn}{account.enabled ? '' : ' · disabled'}</span></div>
              <b>{account.openingBalance}</b>
              <Pencil label={`Edit ${account.name}`} onClick={() => { setEditingAccount(account.id); setAccountName(account.name); setAccountKind(account.kind); setOpening(account.openingBalance); setOpeningOn(account.openingOn); setAccountEnabled(account.enabled) }} />
              <Trash label={`Delete ${account.name}`} confirm={confirm === account.id} onAsk={() => setConfirm(account.id)} onConfirm={() => api.deleteAccount(account.id).then(async () => { setConfirm(''); setAccounts(await api.listAccounts()); setInfo('Account deleted.') }).catch(async (err: Error) => {
                if (/foreign key|constraint/i.test(err.message)) {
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
            <Field label="Opening balance"><input inputMode="decimal" value={opening} onChange={(event) => setOpening(event.target.value)} /></Field>
            <Field label="Opening date"><input type="date" value={openingOn} onChange={(event) => setOpeningOn(event.target.value)} /></Field>
            <div className="settings-account-actions">
              <Button type="button" tone="ghost" onClick={() => setAddingAccount(false)}>Cancel</Button>
              <Button type="button" onClick={() => {
                const amount = parseNonNegativeAmount(opening)
                if (!accountName.trim() || !amount || !openingOn) {
                  setError('Account name, valid opening balance, and date are required.')
                  return
                }
                api.saveAccount({ name: accountName, kind: accountKind, openingBalance: amount, openingOn, enabled: true })
                  .then(async () => { setAddingAccount(false); setAccountName(''); setOpening('0'); setOpeningOn(''); setAccounts(await api.listAccounts()); setInfo('Account added.') })
                  .catch((err: Error) => setError(err.message))
              }}>Save account</Button>
            </div>
          </div>
        ) : <button type="button" className="add-circle" aria-label="Add account" onClick={() => { setEditingAccount(''); setAccountName(''); setAccountKind('bank'); setOpening('0'); setOpeningOn(''); setAddingAccount(true) }}><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.5v11M1.5 7h11" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button>}
        </div>
      </details>
      <details className="panel settings-card settings-disclosure" id="settings-directory">
        <summary><span><strong>Cards, people & loans</strong><small>{cards.length} cards · {people.length} receivables · {loans.length} loans</small></span></summary>
        <div className="settings-disclosure-content">
      <Directory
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
      <details className="panel settings-card settings-disclosure" id="settings-import">
        <summary><span><strong>Import data</strong><small>Import an older Ledger export from this browser</small></span></summary>
        <div className="settings-disclosure-content">
        <p>If this browser still has an older Ledger export under local storage, you can copy it into this account. Duplicate name, amount, and date rows are skipped. Nothing is invented when the key is empty.</p>
        <Button onClick={() => {
          const raw = window.localStorage.getItem('ledger.v1')
          if (!raw) {
            setInfo('No previous ledger data was found in this browser.')
            return
          }
          let parsed: unknown
          try { parsed = JSON.parse(raw) } catch { setError('The saved browser data could not be read.'); return }
          api.importLegacyPayload(parsed).then((result) => setInfo(result.message)).catch((err: Error) => setError(err.message))
        }}>Import from this browser</Button>
        </div>
      </details>
    </section>
  )
}

function blockedDelete(err: unknown): string {
  const message = err instanceof Error ? err.message : 'Could not save.'
  if (message.includes('expenses_card_user_fk') || (message.includes('credit_cards') && message.includes('foreign key'))) {
    return 'This card has entries, so it cannot be deleted. You can still edit it.'
  }
  if (message.includes('people')) return `People storage is missing from this Supabase project. Apply supabase/migrations/20261218150000_people.sql in the SQL editor. If it is already applied, reload the API schema cache with NOTIFY pgrst, 'reload schema', then retry.`
  if (message.includes('foreign key')) return 'This record has entries, so it cannot be deleted. You can still edit it.'
  return message
}

function Pencil({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="edit-icon" aria-label={label} onClick={onClick}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M11.2 1.8l3 3L5.2 13.8 1.8 14.2 2.2 10.8 11.2 1.8z" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
    </button>
  )
}

function Trash({ label, confirm, onAsk, onConfirm }: { label: string; confirm: boolean; onAsk: () => void; onConfirm: () => void }) {
  return confirm ? (
    <button type="button" className="edit-icon" aria-label={`Confirm ${label}`} onClick={onConfirm}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
    </button>
  ) : (
    <button type="button" className="edit-icon" aria-label={label} onClick={onAsk}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6 4.5V3.2h4V4.5M4.5 4.5l.6 8.2h5.8l.6-8.2" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
    </button>
  )
}

function Directory({ cards, loans, people, confirm, onConfirm, onError, onInfo, onCards, onLoans, onPeople }: {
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
  const [cardBill, setCardBill] = useState('1')
  const [cardDue, setCardDue] = useState('1')
  const [editCard, setEditCard] = useState('')
  const [personName, setPersonName] = useState('')
  const [editPerson, setEditPerson] = useState('')
  const [loanName, setLoanName] = useState('')
  const [lender, setLender] = useState('')
  const [principal, setPrincipal] = useState('')
  const [emi, setEmi] = useState('')
  const [editLoan, setEditLoan] = useState('')
  const [addingCard, setAddingCard] = useState(false)
  const [addingLoan, setAddingLoan] = useState(false)
  const fail = (err: unknown) => onError(blockedDelete(err))
  return (
    <div className="settings-directory">
      <h3>Cards <span>{cards.length}</span></h3>
      <div className="ledger-table">
        <table>
          <thead><tr><th>Name</th><th>Bank</th><th>Bill day</th><th>Due day</th><th className="actions-head"></th></tr></thead>
          <tbody>
            {cards.map((card) => (
              <tr key={card.id}>
                <td>{editCard === card.id ? <input className="inline-input" aria-label="Card name" value={cardName} onChange={(event) => setCardName(event.target.value)} /> : card.name}</td>
                <td>{editCard === card.id ? <input className="inline-input" aria-label="Bank" value={cardBank} onChange={(event) => setCardBank(event.target.value)} /> : (card.bank === card.name ? '—' : card.bank)}</td>
                <td>{editCard === card.id ? <input className="inline-input" aria-label="Bill day" inputMode="numeric" value={cardBill} onChange={(event) => setCardBill(event.target.value)} /> : card.billingDay}</td>
                <td>{editCard === card.id ? <input className="inline-input" aria-label="Due day" inputMode="numeric" value={cardDue} onChange={(event) => setCardDue(event.target.value)} /> : card.dueDay}</td>
                <td>
                  <div className="row-actions">
                    {editCard === card.id
                      ? <button type="button" className="edit-icon" aria-label="Save card" onClick={() => api.saveCard({ id: card.id, name: cardName, bank: cardBank, creditLimit: card.creditLimit, billingDay: Number(cardBill), dueDay: Number(cardDue), enabled: card.enabled }).then(async () => { setEditCard(''); onCards(await api.listCards()); onInfo('Card updated.') }).catch(fail)}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button>
                      : <Pencil label="Edit card" onClick={() => { setEditCard(card.id); setCardName(card.name); setCardBank(card.bank === card.name ? '' : card.bank); setCardBill(String(card.billingDay)); setCardDue(String(card.dueDay)) }} />}
                    <Trash label="Delete card" confirm={confirm === card.id} onAsk={() => onConfirm(card.id)} onConfirm={() => api.deleteCard(card.id).then(async () => { onConfirm(''); onCards(await api.listCards()); onInfo('Card deleted.') }).catch(fail)} />
                  </div>
                </td>
              </tr>
            ))}
            {addingCard && (
              <tr>
                <td><input className="inline-input" aria-label="Card name" value={cardName} onChange={(event) => setCardName(event.target.value)} /></td>
                <td><input className="inline-input" aria-label="Bank" value={cardBank} onChange={(event) => setCardBank(event.target.value)} /></td>
                <td><input className="inline-input" aria-label="Bill day" inputMode="numeric" value={cardBill} onChange={(event) => setCardBill(event.target.value)} /></td>
                <td><input className="inline-input" aria-label="Due day" inputMode="numeric" value={cardDue} onChange={(event) => setCardDue(event.target.value)} /></td>
                <td>
                  <div className="row-actions">
                    <button type="button" className="edit-icon" aria-label="Save card" onClick={() => api.saveCard({ name: cardName, bank: cardBank, creditLimit: '0.00', billingDay: Number(cardBill), dueDay: Number(cardDue), enabled: true }).then(async () => { setAddingCard(false); setCardName(''); setCardBank(''); setCardBill('1'); setCardDue('1'); onCards(await api.listCards()); onInfo('Card added.') }).catch(fail)}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button>
                    <button type="button" className="edit-icon" aria-label="Cancel" onClick={() => setAddingCard(false)}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button>
                  </div>
                </td>
              </tr>
            )}
            <tr><td colSpan={5}><button type="button" className="add-circle" aria-label="Add card" onClick={() => { setAddingCard(true); setEditCard(''); setCardName(''); setCardBank(''); setCardBill('1'); setCardDue('1') }}><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.5v11M1.5 7h11" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button></td></tr>
          </tbody>
        </table>
      </div>
      <h3>People <span>{people.length}</span></h3>
      <div className="ledger-table">
        <table>
          <thead><tr><th>Name</th><th className="actions-head"></th></tr></thead>
          <tbody>
            {people.map((person) => (
              <tr key={person.id}>
                <td>{editPerson === person.id ? <input className="inline-input" aria-label="Person name" value={personName} onChange={(event) => setPersonName(event.target.value)} /> : person.name}</td>
                <td>
                  <div className="row-actions">
                    {editPerson === person.id
                      ? <button type="button" className="edit-icon" aria-label="Save person" onClick={() => api.savePerson({ id: person.id, name: personName }).then(async () => { setEditPerson(''); onPeople(await api.listPeople()); onInfo('Person updated.') }).catch(fail)}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button>
                      : <Pencil label="Edit person" onClick={() => { setEditPerson(person.id); setPersonName(person.name) }} />}
                    <Trash label="Delete person" confirm={confirm === person.id} onAsk={() => onConfirm(person.id)} onConfirm={() => api.deletePerson(person.id).then(async () => { onConfirm(''); onPeople(await api.listPeople()); onInfo('Person deleted.') }).catch(fail)} />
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
          <thead><tr><th>Name</th><th>Lender</th><th>EMI</th><th className="actions-head"></th></tr></thead>
          <tbody>
            {loans.map((loan) => (
              <tr key={loan.id}>
                <td>{editLoan === loan.id ? <input className="inline-input" aria-label="Loan name" value={loanName} onChange={(event) => setLoanName(event.target.value)} /> : loan.name}</td>
                <td>{editLoan === loan.id ? <input className="inline-input" aria-label="Lender" value={lender} onChange={(event) => setLender(event.target.value)} /> : loan.lender}</td>
                <td>{editLoan === loan.id ? <input className="inline-input" aria-label="EMI" value={emi} onChange={(event) => setEmi(event.target.value)} /> : loan.emiAmount}</td>
                <td>
                  <div className="row-actions">
                    {editLoan === loan.id
                      ? <button type="button" className="edit-icon" aria-label="Save loan" onClick={() => api.updateLoan({ id: loan.id, name: loanName, lender, emi }).then(async () => { setEditLoan(''); onLoans(await api.listLoans()); onInfo('Loan updated.') }).catch(fail)}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button>
                      : <Pencil label="Edit loan" onClick={() => { setEditLoan(loan.id); setLoanName(loan.name); setLender(loan.lender); setEmi(loan.emiAmount) }} />}
                    <Trash label="Delete loan" confirm={confirm === loan.id} onAsk={() => onConfirm(loan.id)} onConfirm={() => api.deleteLoan(loan.id).then(async () => { onConfirm(''); onLoans(await api.listLoans()); onInfo('Loan deleted.') }).catch(fail)} />
                  </div>
                </td>
              </tr>
            ))}
            {addingLoan && (
              <tr><td colSpan={4}>
                <div className="settings-loan-form">
                  <Field label="Loan name"><input value={loanName} onChange={(event) => setLoanName(event.target.value)} /></Field>
                  <Field label="Lender (optional)"><input value={lender} onChange={(event) => setLender(event.target.value)} /></Field>
                  <Field label="Original amount"><input inputMode="decimal" placeholder="e.g. 1200000" value={principal} onChange={(event) => setPrincipal(event.target.value)} /></Field>
                  <Field label="Monthly EMI"><input inputMode="decimal" placeholder="e.g. 25000" value={emi} onChange={(event) => setEmi(event.target.value)} /></Field>
                  <p className="hint">This creates a 12 month, 0% schedule. You can update the loan terms after adding it.</p>
                  <div className="row-actions">
                    <Button type="button" tone="ghost" onClick={() => setAddingLoan(false)}>Cancel</Button>
                    <Button type="button" onClick={() => {
                      const originalAmount = parsePositiveAmount(principal)
                      const monthlyEmi = parsePositiveAmount(emi)
                      if (!loanName.trim()) { onError('Enter a loan name.'); return }
                      if (!originalAmount) { onError('Enter a valid original amount greater than zero.'); return }
                      if (!monthlyEmi) { onError('Enter a valid monthly EMI greater than zero.'); return }
                      const today = new Date().toISOString().slice(0, 10)
                      const due = `${today.slice(0, 8)}01`
                      api.createLoan({ name: loanName, lender: lender || loanName, loanAccount: '', loanType: 'other', originalAmount, rate: '0', startDate: due, tenure: 12, emi: monthlyEmi, firstDue: due })
                        .then(async () => { setAddingLoan(false); setLoanName(''); setLender(''); setPrincipal(''); setEmi(''); onLoans(await api.listLoans()); onInfo('Loan added.') })
                        .catch(fail)
                    }}>Save loan</Button>
                  </div>
                </div>
              </td></tr>
            )}
            <tr><td colSpan={4}><button type="button" className="add-circle" aria-label="Add loan" onClick={() => { setAddingLoan(true); setEditLoan(''); setLoanName(''); setLender(''); setPrincipal(''); setEmi('') }}><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.5v11M1.5 7h11" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button></td></tr>
          </tbody>
        </table>
      </div>
    </div>
  )
}
