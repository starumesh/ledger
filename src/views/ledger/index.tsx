import { useEffect, useRef, useState } from 'react'
import { plainError } from '../../services/errors'
import { usualAccount } from '../../domain/accounts'
import { emptyDraft } from '../../domain/ledger'
import type { CardPurchase } from '../../domain/cardPurchase'
import { Banner, MonthNavigator } from '../../components/ui'
import { CardDeck, type DeckCard } from '../../components/cardDeck'
import { Icon } from '../../components/icons'
import { balanceDate } from '../../domain/monthCards'
import { ownAccounts } from '../../domain/joint'
import { withDigits } from '../../domain/lastFour'
import { formatPaise } from '../../domain/money'
import { cardHealth, cardLimit } from '../../domain/cardHealth'
import { CARD_EMI, type CardEmi } from '../../domain/cardEmi'
import { billStage, withCardStatements } from '../../domain/statements'
import { plannedDraft, readyToConfirm, type Planned } from '../../domain/comingUp'
import { waitingEntries, type WaitingEntry } from '../../domain/recurring'
import { ConfirmList } from '../confirmList'
import { PaidSheet, ownSources } from '../paidSheet'
import { PartPaySheet } from '../partPaySheet'
import { dueReminders, type Reminder, type UnpaidEmi } from '../../domain/reminders'
import { EmiPaymentSheet, useNewDay, type Reminders } from '../reminders'
import { CardHealthSheet } from '../cardHealth'
import { CardBillSheet } from '../cardBillSheet'
import { LoanPaymentSheet } from '../loanPaymentSheet'
import { StatementSheet, type SavedStatement } from '../statementSheet'
import { currentMonthStart, monthLabel, todayIso, greeting } from '../../lib/format'
import { widgetShown } from '../../domain/widgets'
import * as api from '../../services/repository'
import { loadLedger, type LedgerData } from '../../services/screens'
import type { CardRow } from '../../services/repository'
import { inActivity, buildLines, stillToPay, type Line } from './lines'
import { buildDeck, CreditCardFace, LoanFace, AccountFace, type DeckItem } from './deck'
import { Activity, type Filter } from './activity'
import { EntrySheet, type EntryStart, type Notice } from './entrySheet'
import { BalanceCard, LedgerSkeleton, OpeningBalanceForm, OtherBills } from './overview'
import { ComingUp, type ComingUpStart } from './comingUp'
import { usePrivacy } from './privacy'
import { JointEntriesSheet } from '../joint'
import { listTheirPlans } from '../../services/family'
import { useStatusChanges } from './statusChanges'

/** What is on screen: one month's figures, and what is worked out from them. */
type Shown = {
  month: string
  data: LedgerData
  /** Card purchases, with what uploaded statements add to them. */
  billed: CardPurchase[]
  /** The same with card EMIs that wait to be confirmed, because the bank holds the limit for those either way. */
  held: CardPurchase[]
  lines: Line[]
  deck: DeckItem[]
  waiting: WaitingEntry[]
}

function workOut(month: string, data: LedgerData): Shown {
  const billed = withCardStatements(data.purchases, data.uploads ?? [])
  const waitingEmis = data.expenses.filter((expense) => expense.paymentMethod === 'credit_card' && expense.name === CARD_EMI && data.marks?.expenses.get(expense.id))
  return {
    month, data, billed,
    held: withCardStatements([...data.purchases, ...waitingEmis], data.uploads ?? []),
    lines: buildLines(month, data, billed),
    deck: buildDeck(month, data, billed),
    waiting: data.marks ? waitingEntries(data.expenses, data.income, data.marks, data.links, month) : [],
  }
}

/** The total kept for a card's bill in the month on screen, typed in or read from a statement. */
const cardUpload = ({ month, data }: Shown, cardId: string) => data.uploads?.filter((upload) => upload.kind === 'card').find((upload) => upload.cardId === cardId && upload.month === month)

const stageOf = (shown: Shown, item: Extract<DeckItem, { kind: 'card' }>) => billStage(cardUpload(shown, item.source.id)?.statementDate ?? item.month.billDate, todayIso())

const NEW_ENTRY = (): EntryStart => ({ draft: emptyDraft('Expense', todayIso()), editing: null })

export function Ledger({ planning, onPlanning, paying, onPaying, onReminders, month, onMonth, name, partner, jointChanges, jointOpen, onJointOpened, currency, money }: { /** Goes up when the other person changed something on a joint account. */ jointChanges: number; /** The joint account or shared card to open, from a note under the bell. */ jointOpen: string | null; onJointOpened: () => void; /** True once Coming up was asked for in the top bar, until it opens. */ planning: boolean; onPlanning: () => void; paying: Reminder | null; onPaying: () => void; onReminders: (reminders: Reminders) => void; month: string; onMonth: (month: string) => void; name: string; /** The name of the person they share with in Family. */ partner?: string; currency: string; money: (value: string) => string }) {
  /** Null until the first month has loaded. */
  const [shown, setShown] = useState<Shown | null>(null)
  const [error, setError] = useState('')
  /** True while the figures on screen are from before a load that failed, so they may miss the latest change. */
  const [outdated, setOutdated] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [canChoose, setCanChoose] = useState(false)
  const [deleting, setDeleting] = useState(false)
  // What is open on top of the screen.
  const [entry, setEntry] = useState<(EntryStart & { key: number }) | null>(null)
  /** The repeating entry whose account or card is being asked for. */
  const [asking, setAsking] = useState<WaitingEntry | null>(null)
  /** The bill that is being paid in part. */
  const [parting, setParting] = useState<Line | null>(null)
  /** Null until it has loaded, and while it cannot be stored yet. */
  const [plans, setPlans] = useState<Planned[] | null>(null)
  /** What the other person in Family shares from their list. */
  const [theirPlans, setTheirPlans] = useState<Planned[]>([])
  /** Empty until they have loaded, and while they cannot be stored yet. */
  const [emis, setEmis] = useState<CardEmi[]>([])
  /** What the Coming up pane opened with, or null while it is closed. */
  const [comingUp, setComingUp] = useState<ComingUpStart | null>(null)
  /** The joint account or shared card whose entries are open. */
  const [entriesOf, setEntriesOf] = useState<string | null>(null)
  /** Goes up with each load, so that an open list of entries is read again too. */
  const [loads, setLoads] = useState(0)
  const [openingEditor, setOpeningEditor] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [payingEmi, setPayingEmi] = useState<{ emi: UnpaidEmi; name: string } | null>(null)
  /** The loan that is being paid extra or closed. */
  const [loanOf, setLoanOf] = useState<string | null>(null)
  /** The card whose health is open. */
  const [healthOf, setHealthOf] = useState<string | null>(null)
  /** The card whose bill is being typed in. */
  const [billOf, setBillOf] = useState<string | null>(null)
  /** The day this month's recurring entries were last added, so that it is done once a day and not on every load. */
  const recurringDay = useRef('')
  const newestLoad = useRef(0)
  const newestPlans = useRef(0)
  const newestEmis = useRef(0)
  /** The months already looked at since the last change, so that going back to one shows it at once. */
  const seen = useRef(new Map<string, LedgerData>())
  const timesOpened = useRef(0)

  /** The ledger still opens if they cannot be added. They are then tried again on the next load. */
  const addRecurring = async () => {
    const today = todayIso()
    if (recurringDay.current === today) return
    try {
      await api.addRecurringEntries()
      recurringDay.current = today
    } catch (err) {
      console.error('Adding recurring entries failed', err)
    }
  }

  const show = (data: LedgerData) => {
    const next = workOut(month, data)
    setShown(next)
    onReminders(widgetShown(data.widgets, 'reminders') ? dueReminders({ purchases: next.billed, cardPayments: data.cardPayments, cards: data.cards, emis: data.unpaidEmis, today: todayIso() }) : 'off')
  }

  /** The ledger still opens without the list. It then keeps what it last had. */
  const loadPlans = () => {
    const turn = ++newestPlans.current
    if (partner) void listTheirPlans().then((data) => { if (turn === newestPlans.current) setTheirPlans(data) }).catch((err) => console.error('Loading the shared Coming up failed', err))
    return api.listPlanned().then((data) => { if (turn === newestPlans.current) setPlans(data) }).catch((err) => console.error('Loading Coming up failed', err))
  }

  /** The ledger still opens without them. */
  const loadEmis = () => {
    const turn = ++newestEmis.current
    return api.listCardEmis().then((data) => { if (turn === newestEmis.current) setEmis(data) }).catch((err) => console.error('Loading card EMIs failed', err))
  }

  /** `revisit` is true when only the month on screen changed. After anything else, months seen before may be out of date. */
  const load = (revisit = false) => {
    const turn = ++newestLoad.current
    setError('')
    if (!revisit) seen.current.clear()
    void loadPlans()
    void loadEmis()
    return addRecurring().then(() => loadLedger(month)).then((data) => {
      // A slower, older load must not replace the month or the figures now on screen.
      if (turn !== newestLoad.current) return
      seen.current.set(month, data)
      setOutdated(false)
      setLoads((count) => count + 1)
      show(data)
    }).catch((err) => {
      if (turn !== newestLoad.current) return
      setOutdated(true)
      setError(plainError(err))
    })
  }

  useEffect(() => { void api.canChooseFrequency().then(setCanChoose) }, [])

  // A month seen before shows at once, and is then checked for changes made on another device.
  useEffect(() => {
    const before = seen.current.get(month)
    if (before) show(before)
    void load(true)
  }, [month])
  useNewDay(() => void load())
  const seenChanges = useRef(jointChanges)
  useEffect(() => {
    if (seenChanges.current === jointChanges) return
    seenChanges.current = jointChanges
    void load()
  }, [jointChanges])

  const accounts = shown?.data.accounts ?? []
  const cards = shown?.data.cards ?? []
  const { statusBusy, updateIncomeStatus, stepStatus, payPart, removePart, confirmWaiting, payFrom, changeStatus, skipWaiting, putOffPlan, deletePlan, undo } = useStatusChanges({ partner, accounts, cards, notice, setNotice, setError, load })

  const privacy = usePrivacy({ partner, loaded: shown, change: async (key, run) => { await changeStatus(key, run); if (key.startsWith('plan-')) await loadPlans() } })

  /** Each opening gets a key of its own, so that the form never keeps anything from the time before. */
  const openEntry = (start: EntryStart) => setEntry({ ...start, key: timesOpened.current += 1 })
  const addPlan = (plan: Planned) => openEntry({ draft: plannedDraft(plan), editing: null, plan })
  const edit = (line: Line) => { if (line.edit) openEntry({ draft: { ...line.draft }, editing: line.edit }) }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable))
      if (event.key === 'Escape') {
        if (document.getElementById('party-menu')) return
        setEntry(null)
        setUploading(false)
        return
      }
      if (!shown || comingUp || entry || uploading || payingEmi || loanOf || healthOf || billOf || entriesOf || asking || parting || typing || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key.toLowerCase() === 'n') {
        event.preventDefault()
        openEntry(NEW_ENTRY())
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shown, comingUp, entry, uploading, payingEmi, loanOf, healthOf, billOf, entriesOf, asking, parting])

  const closeAll = () => {
    setComingUp(null)
    setEntry(null)
    setParting(null)
    setPayingEmi(null)
    setLoanOf(null)
    setHealthOf(null)
    setBillOf(null)
    setEntriesOf(null)
    setUploading(false)
  }

  const addTo = (account: string) => openEntry({ draft: { ...emptyDraft('Expense', todayIso()), account }, editing: null })
  const addToCard = (card: CardRow) => openEntry({ draft: { ...emptyDraft('Card expense'), card: card.id, bank: card.bank }, editing: null })
  /** A card bill is paid through the entry form, filled in from the reminder. An EMI has a form of its own. */
  const payReminder = (reminder: Reminder) => {
    closeAll()
    if (reminder.kind === 'emi') return setPayingEmi({ emi: reminder.emi, name: reminder.name })
    const card = cards.find((item) => item.id === reminder.cardId)
    openEntry({ draft: { ...emptyDraft('Card bill payment', todayIso()), amount: reminder.amount, status: 'paid', card: card?.id ?? '', bank: card?.bank ?? '', account: usualAccount(accounts)?.id ?? '' }, editing: null })
  }
  // A reminder picked under the bell on another screen waits here until the cards and accounts are in.
  useEffect(() => {
    if (!paying || !shown) return
    payReminder(paying)
    onPaying()
  }, [paying, shown])
  // The same goes for Coming up, which is in the top bar because it is not about the month on screen.
  useEffect(() => {
    if (!planning || !shown || !plans) return
    closeAll()
    setComingUp('list')
    onPlanning()
  }, [planning, shown, plans])

  // A note about a joint account or a shared card opens it. It may have been closed since.
  useEffect(() => {
    if (!jointOpen || shown?.month !== month) return
    closeAll()
    if ([...accounts, ...cards].some((item) => item.id === jointOpen && item.joint)) setEntriesOf(jointOpen)
    onJointOpened()
  }, [jointOpen, shown, month])

  const lineOf = (waiting: WaitingEntry) => shown?.lines.find((item) => item.key === `${waiting.table}-${waiting.id}`)
  const editWaiting = (waiting: WaitingEntry) => {
    const line = lineOf(waiting)
    if (line) edit(line)
  }

  const removeLine = async (line: Line) => {
    const id = line.key.startsWith('card-pay-') ? line.key.slice('card-pay-'.length) : line.key.slice(line.key.indexOf('-') + 1)
    setDeleting(true)
    setNotice(null)
    try {
      if (line.upload) await api.deleteStatementUpload(line.upload)
      else if (line.key.startsWith('expense-')) await api.deleteExpense(id)
      else if (line.key.startsWith('income-')) await api.deleteIncome(id)
      else if (line.key.startsWith('receivable-')) await api.deleteReceivable(id)
      else if (line.key.startsWith('card-pay-')) await api.deleteCardPayment(id)
      else if (line.key.startsWith('transfer-')) await api.deleteTransfer(id)
      else if (line.key.startsWith('extra-')) await api.removeLoanPayment(id)
      void load()
    } catch (err) {
      setError(plainError(err, 'Could not delete the entry.'))
    } finally {
      setDeleting(false)
    }
  }

  const showActivity = (nextFilter: Filter, nextSearch: string) => {
    setFilter(nextFilter)
    setSearch(nextSearch)
    document.getElementById('activity')?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  const content = () => {
    if (!shown) return !error && <LedgerSkeleton />
    const { data, lines, deck, waiting } = shown
    const shows = (key: string) => widgetShown(data.widgets, key)
    const ready = month === currentMonthStart() ? (plans ?? []).filter((plan) => readyToConfirm(plan, todayIso())) : []
    const paise = (value: bigint) => money(formatPaise(value))
    const deckShows = { card: shows('cards'), loan: shows('emi'), account: shows('accounts') }
    const deckCards = deck.filter((item) => deckShows[item.kind]).map((item): DeckCard => {
      const name = withDigits(item.source)
      const entries = () => showActivity('all', name)
      if (item.kind === 'card') return { key: item.source.id, name, tone: 'credit', body: <CreditCardFace card={item.source} accounts={accounts} payments={data.cardPayments} figures={item.month} limit={cardLimit({ card: item.source, purchases: shown.billed, held: shown.held, payments: data.cardPayments, uploads: data.uploads ?? [], emis, monthKey: month.slice(0, 7), today: todayIso() })} money={paise} stage={stageOf(shown, item)} hasBill={cardUpload(shown, item.source.id) !== undefined} onEntries={item.source.joint || item.source.hasPast ? () => setEntriesOf(item.source.id) : entries} onHealth={() => setHealthOf(item.source.id)} onBill={data.uploads && (!item.source.joint || item.source.joint.mine) ? () => setBillOf(item.source.id) : undefined} onAdd={item.source.joint ? () => addToCard(item.source) : undefined} /> }
      if (item.kind === 'loan') return { key: item.source.id, name, tone: 'loan', body: <LoanFace loan={item.source} lender={accounts.find((account) => account.id === item.source.accountId)?.name ?? item.source.lender} figures={item.month} money={paise} onEntries={entries} onExtra={item.source.status === 'active' ? () => setLoanOf(item.source.id) : undefined} /> }
      return { key: item.source.id, name, tone: 'account', body: <AccountFace account={item.source} figures={item.month} balanceOn={balanceDate(month.slice(0, 7), todayIso())} money={paise} onEntries={item.source.joint || item.month.partnerSpent > 0n ? () => setEntriesOf(item.source.id) : entries} onAdd={item.source.joint ? () => addTo(item.source.id) : undefined} /> }
    })
    const confirming = waiting.length + ready.length > 0
    const hasDueCards = deck.some((item) => item.kind !== 'account' && item.month.due > 0n)
    const bills = lines.filter((line) => line.type !== 'Card bill due' && line.type !== 'Loan EMI' && line.recurring !== 'waiting' && stillToPay(line) > 0).sort((left, right) => (left.due || '9999').localeCompare(right.due || '9999'))
    return (
      <>
        <div className={`overview${shows('projected') && (deckCards.length > 0 || deck.length === 0) ? '' : ' is-single'}`}>
          {shows('projected') && <BalanceCard report={data.report} manualOpening={data.opening} lines={lines} month={shown.month} partner={accounts.find((account) => account.joint)?.joint?.name} outdated={outdated} shows={shows} money={money} onEditOpening={() => setOpeningEditor(true)} />}
          {deckCards.length > 0
            ? <CardDeck label="Cards, loans and accounts" cards={deckCards} />
            : deck.length === 0 && <div className="deck-empty"><span className="kind-icon"><Icon name="card" size={18} /></span><p>Your cards, loans and accounts will show here.</p><a className="text-btn" href="#/settings">Add them in Settings</a></div>}
        </div>
        <ConfirmList
          privacy={privacy} entries={waiting} plans={ready} expenses={data.expenses} planActions={{ onAdd: addPlan, onEdit: setComingUp, onPutOff: putOffPlan, onDelete: deletePlan }}
          accounts={accounts} cards={cards} investments={data.investments ?? []} busy={statusBusy} money={money} onConfirm={(item) => {
              // One without an account is asked about, unless there is only one it can be.
              if (!item.accountId && !item.cardId && ownSources(accounts, cards).length > 1) setAsking(item)
              else confirmWaiting(item)
            }} onOther={setAsking} onPart={(item) => setParting(lineOf(item) ?? null)} onEdit={editWaiting} onSkip={skipWaiting}
        />
        {shows('upcoming') && (bills.length > 0 || (!hasDueCards && !confirming)) && <OtherBills privacy={privacy} bills={bills} hasDueCards={hasDueCards} busy={statusBusy} money={money} onPaid={stepStatus} onPart={setParting} />}
        {openingEditor && <OpeningBalanceForm key={shown.month} month={shown.month} opening={data.opening} suggested={data.report.projection.opening} onError={setError} onSaved={() => { setOpeningEditor(false); void load() }} onClose={() => setOpeningEditor(false)} />}
        <Activity
          privacy={privacy} lines={lines.filter(inActivity)} month={month} filter={filter} search={search} deleting={deleting} statusBusy={statusBusy} money={money}
          onFilter={setFilter} onSearch={setSearch} onIncomeStatus={updateIncomeStatus} onStep={stepStatus} onPart={setParting} onEdit={edit} onDelete={removeLine} onHealth={setHealthOf}
        />
      </>
    )
  }
  const jointAccount = accounts.find((account) => account.id === entriesOf)
  const jointCard = cards.find((card) => card.id === entriesOf)
  const healthCard = cards.find((card) => card.id === healthOf)
  const extraLoan = shown?.data.loans.find((loan) => loan.id === loanOf)
  const billCard = shown?.deck.find((item) => item.kind === 'card' && item.source.id === billOf)
  const statementSaved = (saved: SavedStatement) => {
    setUploading(false)
    setBillOf(null)
    setNotice({ text: saved.text, undo: saved.undo })
    if (saved.month === month) void load()
    else onMonth(saved.month)
  }

  return (
    <section className="ledger-home">
      <header className="page-head">
        <div>
          <h1>{greeting()}, {name}</h1>
          <p>Here is how {monthLabel(month)} looks.</p>
        </div>
        <div className="page-head-actions">
          {month !== currentMonthStart() && <button type="button" className="text-btn" onClick={() => onMonth(currentMonthStart())}>This month</button>}
          <MonthNavigator monthStart={month} onMonthChange={onMonth} />
        </div>
      </header>
      {error && <Banner tone="error">{error} <button type="button" className="text-btn" onClick={() => void load()}>Retry</button></Banner>}
      {content()}
      <button type="button" className="add-entry add-statement" aria-label="Upload statement" title="Upload statement" disabled={!shown} onClick={() => setUploading(true)}><Icon name="statement" size={23} /></button>
      <button type="button" className="add-entry" aria-label="Add entry" title="Add entry (N)" disabled={!shown} onClick={() => openEntry(NEW_ENTRY())}><Icon name="plus" size={26} /></button>
      {notice && (
        <div className={`settings-message${comingUp ? ' is-over-pane' : ''}`} role="status">
          <Banner tone="ok">{notice.text} {notice.undo && <button type="button" className="text-btn" onClick={() => undo(notice)}>Undo</button>}</Banner>
          <button type="button" className="edit-icon" aria-label="Dismiss" onClick={() => setNotice(null)}><Icon name="close" size={18} /></button>
        </div>
      )}
      {uploading && shown && (
        <StatementSheet
          cards={ownAccounts(cards)} loans={shown.data.loans} accounts={ownAccounts(accounts)} uploads={shown.data.uploads} entered={shown.data} currency={currency} money={money}
          onClose={() => setUploading(false)}
          onSaved={statementSaved}
        />
      )}
      {billCard?.kind === 'card' && shown && (
        <CardBillSheet
          card={billCard.source} month={shown.month} stage={stageOf(shown, billCard)} dueDate={billCard.month.dueDate} saved={cardUpload(shown, billCard.source.id)}
          purchases={shown.data.purchases} cardPayments={shown.data.cardPayments} currency={currency} money={money}
          onClose={() => setBillOf(null)} onSaved={statementSaved}
        />
      )}
      {healthCard && shown && (
        <CardHealthSheet
          name={withDigits(healthCard)} month={month} money={money} onClose={() => setHealthOf(null)}
          health={cardHealth({ card: healthCard, purchases: shown.billed, held: shown.held, payments: shown.data.cardPayments, uploads: shown.data.uploads ?? [], emis, monthKey: month.slice(0, 7), today: todayIso() })}
        />
      )}
      {payingEmi && (
        <EmiPaymentSheet
          emi={payingEmi.emi} name={payingEmi.name} from={shown?.data.loans.find((loan) => loan.id === payingEmi.emi.loanId)?.accountId} accounts={accounts} currency={currency}
          onClose={() => setPayingEmi(null)}
          onSaved={(saved) => {
            setPayingEmi(null)
            setNotice(saved)
            void load()
          }}
        />
      )}
      {extraLoan && (
        <LoanPaymentSheet
          key={extraLoan.id} loan={extraLoan} accounts={accounts} currency={currency} money={money}
          onClose={() => setLoanOf(null)}
          onSaved={(saved) => {
            setLoanOf(null)
            setNotice(saved)
            void load()
          }}
        />
      )}
      {comingUp && plans && shown && (
        <ComingUp
          start={comingUp} plans={plans} theirs={theirPlans} partner={partner} privacy={privacy} categories={shown.data.categories} currency={currency} money={money} covered={entry !== null}
          onChanged={loadPlans} onAdd={addPlan} onDelete={deletePlan} onClose={() => setComingUp(null)}
        />
      )}
      {parting && (
        <PartPaySheet
          key={parting.key} line={parting} accounts={accounts} currency={currency} money={money}
          onSave={async (payment) => { await payPart(parting, payment); setParting(null) }}
          onRemove={(payment) => { setParting(null); removePart(parting, payment) }}
          onClose={() => setParting(null)}
        />
      )}
      {asking && (
        <PaidSheet
          key={asking.id} item={{ entry: asking, mine: true }} waiting sources={ownSources(accounts, cards)} money={money}
          usual={withDigits(cards.find((card) => card.id === asking.cardId) ?? accounts.find((account) => account.id === asking.accountId) ?? { name: '' }) || null}
          onSave={async (source) => { await payFrom({ entry: asking, mine: true }, source); setAsking(null) }}
          onClose={() => setAsking(null)}
        />
      )}
      {jointAccount && <JointEntriesSheet key={jointAccount.id} kind="account" item={jointAccount} start={month} changes={loads} covered={entry !== null} money={money} onAdd={jointAccount.joint && jointAccount.enabled ? () => addTo(jointAccount.id) : undefined} onClose={() => setEntriesOf(null)} />}
      {jointCard && <JointEntriesSheet key={jointCard.id} kind="card" item={jointCard} start={month} changes={loads} covered={entry !== null} money={money} onAdd={jointCard.joint && jointCard.enabled ? () => addToCard(jointCard) : undefined} onClose={() => setEntriesOf(null)} />}
      {entry && shown && (
        <EntrySheet
          key={entry.key} start={entry} data={shown.data} editedLine={entry.editing ? shown.lines.find((line) => line.edit === entry.editing) : undefined}
          canChoose={canChoose} currency={currency} money={money} partner={partner}
          onStart={() => setError('')}
          onSaved={(saved) => { setNotice(saved); setEntry(null); void load() }}
          onClose={() => {
            setEntry(null)
            // It may have been added from another device meanwhile.
            if (entry.plan) void loadPlans()
          }}
        />
      )}
    </section>
  )
}
