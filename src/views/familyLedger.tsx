import { useEffect, useRef, useState } from 'react'
import { Banner, Button, MonthNavigator } from '../components/ui'
import { CardDeck, type DeckCard } from '../components/cardDeck'
import { Counting } from '../components/counting'
import { Icon } from '../components/icons'
import { accountType } from '../domain/accounts'
import { withoutDigits } from '../domain/lastFour'
import { withCardStatements } from '../domain/statements'
import type { FamilyPerson } from '../domain/family'
import { helpedWith, ofMonth, ownedName, theirWaiting, sharedCardMonth, spentBy, toneOf, type FamilyMonth, type SharedAccount, type SharedCard, type SharedLoan } from '../domain/familyLedger'
import { plannedDraft, readyToConfirm, type Planned } from '../domain/comingUp'
import { emptyDraft } from '../domain/ledger'
import { formatPaise, parsePaise } from '../domain/money'
import { waitingEntries, type WaitingEntry } from '../domain/recurring'
import { currentMonthStart, dueHint, formatDate, monthLabel, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import * as family from '../services/family'
import * as api from '../services/repository'
import { loadLedger, type LedgerData } from '../services/screens'
import { ConfirmList, type InFamily } from './confirmList'
import { PaidSheet, ownSources, type Payable } from './paidSheet'
import { PartPaySheet } from './partPaySheet'
import { EverythingChoice } from './everythingChoice'
import { Activity, type Filter } from './ledger/activity'
import { EntrySheet, type EntryStart, type Notice } from './ledger/entrySheet'
import { familyLines } from './ledger/familyLines'
import { buildLines, pendingDues, stillToPay, type Line } from './ledger/lines'
import { ComingUp, type ComingUpStart } from './ledger/comingUp'
import { usePrivacy } from './ledger/privacy'
import { LedgerSkeleton, OtherBills } from './ledger/overview'
import { useStatusChanges } from './ledger/statusChanges'

type Money = (value: string) => string

/** Who the person chose not to share back with, so that they are not asked again. */
const NO_SHARE_BACK = 'ledger-no-share-back'

/** What Family shares, said before anyone agrees to it. */
export function FamilyRules({ name }: { name: string }) {
  return (
    <ul className="family-rules">
      <li>With “Share everything” on, {name} sees all your entries from every month, your accounts, cards and loans, your Coming up list, and your savings pots with what each holds. You can switch off any pot in Settings.</li>
      <li>{name} can note what they put towards a savings pot you share. It moves no money.</li>
      <li>With it off, {name} sees only what is switched on in Settings, such as an account, or your bills from the month you linked. A bill is an expense that repeats, or one you add before it is paid.</li>
      <li>You can mark anything as private. {name} then does not see it.</li>
      <li>Either of you can pay or confirm what the other has waiting, but only from your own accounts and cards. It then moves to the ledger of whoever paid.</li>
      <li>A joint account always shows to both of you, with its balance, and what either of you spends from it counts under “Spent together”.</li>
      <li>A shared credit card always shows to both of you too, once, with its one bill. Each purchase counts for whoever added it, and paying the bill is not counted again.</li>
      <li>What you owe on a loan is never shown. The balance of an account or card shows only if you turn that on.</li>
    </ul>
  )
}

/** The Ledger screen of Family: the entries of both people in one list, with a color for who entered each. */
export function Family({ planning, onPlanning, partner, month, onMonth, currency, money, onEnded }: { /** True once Coming up was asked for in the top bar, until it opens. */ planning: boolean; onPlanning: () => void; partner: FamilyPerson; month: string; onMonth: (month: string) => void; currency: string; money: Money; onEnded: () => void }) {
  const [shown, setShown] = useState<{ month: string; shared: FamilyMonth; own: LedgerData } | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [agreeing, setAgreeing] = useState(false)
  /** True while the person only sees what the other one shares, until they answer whether to share back. */
  const [oneWay, setOneWay] = useState(false)
  const [everything, setEverything] = useState(true)
  /** What is being paid or confirmed, while the person says from which account. */
  const [asking, setAsking] = useState<{ item: Payable; waiting: boolean; usual: string | null } | null>(null)
  /** The bill that is being paid in part. */
  const [parting, setParting] = useState<Line | null>(null)
  /** Both lists of Coming up. Null until they have loaded, and while they cannot be stored yet. */
  const [plans, setPlans] = useState<{ own: Planned[]; theirs: Planned[] } | null>(null)
  const [comingUp, setComingUp] = useState<ComingUpStart | null>(null)
  const [canChoose, setCanChoose] = useState(false)
  const [entry, setEntry] = useState<(EntryStart & { key: number; line?: Line }) | null>(null)
  const newest = useRef(0)
  const timesOpened = useRef(0)
  const monthKey = month.slice(0, 7)

  const load = async () => {
    const turn = ++newest.current
    try {
      const [shared, own] = await Promise.all([family.loadFamilyLedger(month), loadLedger(month)])
      if (turn !== newest.current) return
      if (!shared) return onEnded()
      // The last 4 digits of a number never show in Family, one's own neither.
      setShown({ month, shared, own: { ...own, accounts: withoutDigits(own.accounts), cards: withoutDigits(own.cards), loans: withoutDigits(own.loans) } })
      setError('')
    } catch (err) {
      if (turn !== newest.current) return
      // Nothing old stays on screen, because it may no longer be shared.
      setShown(null)
      setError(plainError(err, 'What you share could not be loaded.'))
    }
  }
  useEffect(() => { void api.canChooseFrequency().then(setCanChoose) }, [])
  useEffect(() => {
    setShown(null)
    void load()
    const check = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', check)
    return () => { newest.current += 1; document.removeEventListener('visibilitychange', check) }
  }, [month])

  const accounts = shown?.own.accounts ?? []
  const cards = shown?.own.cards ?? []
  const { statusBusy, updateIncomeStatus, stepStatus, payPart, removePart, confirmWaiting, payFrom, changeStatus, skipWaiting, putOffPlan, deletePlan, undo } = useStatusChanges({ partner: partner.name, accounts, cards, notice, setNotice, setError, load })

  const loadPlans = async () => {
    try {
      const [own, theirs] = await Promise.all([api.listPlanned(), family.listTheirPlans()])
      setPlans(own && { own, theirs })
    } catch (err) {
      console.error('Loading Coming up failed', err)
    }
  }
  // Read again with the ledger, because what is added there leaves the list.
  useEffect(() => { if (shown?.shared.ledger) void loadPlans() }, [shown])
  useEffect(() => {
    if (!planning || !shown?.shared.ledger || !plans) return
    setEntry(null)
    setAsking(null)
    setParting(null)
    setComingUp('list')
    onPlanning()
  }, [planning, shown, plans])
  const privacy = usePrivacy({ partner: partner.name, loaded: shown, change: changeStatus })
  const addPlan = (plan: Planned) => openEntry({ draft: plannedDraft(plan), editing: null, plan })

  const openEntry = (start: EntryStart, line?: Line) => setEntry({ ...start, line, key: timesOpened.current += 1 })
  const newEntry = () => openEntry({ draft: emptyDraft('Expense', todayIso()), editing: null })
  const ready = Boolean(shown?.shared.ledger)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.key === 'Escape') return document.getElementById('party-menu') ? undefined : setEntry(null)
      if (!ready || entry || comingUp || asking || parting || event.metaKey || event.ctrlKey || event.altKey || (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable))) return
      if (event.key.toLowerCase() === 'n') { event.preventDefault(); newEntry() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ready, entry, comingUp, asking, parting])

  const both = Boolean(shown?.shared.ledger)
  useEffect(() => {
    if (!both || localStorage.getItem(NO_SHARE_BACK) === partner.username) return
    family.sharesNothing().then(setOneWay).catch((err) => console.error('Checking what is shared failed', err))
  }, [both, partner.username])
  const shareBack = async () => {
    if (agreeing) return
    setAgreeing(true)
    try {
      await family.shareEverything(true)
      setOneWay(false)
      await load()
    } catch (err) {
      setError(plainError(err))
    }
    setAgreeing(false)
  }
  const agree = async () => {
    if (agreeing) return
    setAgreeing(true)
    try {
      await family.agreeFamily(everything)
      await load()
    } catch (err) {
      setError(plainError(err))
    }
    setAgreeing(false)
  }

  const removeLine = async (line: Line) => {
    setDeleting(true)
    setNotice(null)
    let failure = ''
    try {
      const id = line.family!.id
      if (line.family!.helped) await family.removeFamilyPayment(id)
      else if (line.family!.changeable) await family.removeFamilyEntry(id)
      else if (line.key.startsWith('expense-')) await api.deleteExpense(id)
      else if (line.key.startsWith('income-')) await api.deleteIncome(id)
      else if (line.key.startsWith('receivable-')) await api.deleteReceivable(id)
      else if (line.key.startsWith('card-pay-')) await api.deleteCardPayment(id)
      else if (line.key.startsWith('transfer-')) await api.deleteTransfer(id)
    } catch (err) {
      failure = plainError(err, 'Could not delete the entry.')
    }
    await load()
    if (failure) setError(failure)
    setDeleting(false)
  }

  const edit = (line: Line) => {
    if (line.edit) openEntry({ draft: { ...line.draft }, editing: line.edit }, line)
  }

  const showEntries = (name: string) => {
    setFilter('all')
    setSearch(name)
    document.getElementById('activity')?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  const content = () => {
    if (!shown) return !error && <LedgerSkeleton />
    const { shared, own } = shown
    const { first } = shared
    const ledger = shared.ledger && ofMonth(shared.ledger, shown.month)
    if (!ledger) {
      return shared.agreed ? (
        <div className="panel empty">
          <span className="kind-icon"><Icon name="family" /></span>
          <h3>Waiting for {partner.name}</h3>
          <p>You have agreed to one shared ledger. It shows here once {partner.name} opens Family and agrees too. Nothing new is shared until then.</p>
        </div>
      ) : (
        <div className="panel family-agree">
          <h2>One ledger for both of you</h2>
          <p>Family now shows your entries and {partner.name}’s in one list. Before it does, please read what is shared.</p>
          <FamilyRules name={partner.name} />
          <EverythingChoice checked={everything} name={partner.name} onChange={setEverything} />
          <p>Accounts and cards you already share are then shared whole. You can change this in <a className="text-btn" href="#/settings/family">Settings</a>.</p>
          <div className="row"><Button disabled={agreeing} onClick={() => void agree()}>Agree and share</Button></div>
        </div>
      )
    }

    const paise = (value: bigint) => money(formatPaise(value))
    const mine = buildLines(shown.month, own, withCardStatements(own.purchases, own.uploads ?? []))
    const lines = familyLines(ledger, mine, { partner: partner.name, first, monthKey, cards: own.cards })
    const mySpend = spentBy(ledger, true)
    const theirSpend = spentBy(ledger, false)
    const sharedWaiting = new Set(ledger.entries.filter((item) => item.mine && item.waiting && !item.private).map((item) => item.id))
    const myWaiting = own.marks ? waitingEntries(own.expenses, own.income, own.marks, own.links, shown.month).filter((item) => sharedWaiting.has(item.id)) : []
    const waiting = [...myWaiting, ...theirWaiting(ledger)].sort((left, right) => left.date.localeCompare(right.date) || left.type.localeCompare(right.type))
    const byId = new Map(lines.flatMap((line) => line.family ? [[line.family.id, line] as const] : []))
    const about = new Map(waiting.flatMap((item): [string, InFamily][] => {
      const line = byId.get(item.id)
      if (!line?.by || !line.tone) return []
      const theirs = !myWaiting.includes(item)
      return [[item.id, { tone: line.tone, by: line.by, theirs, place: line.who }]]
    }))
    const isNow = month === currentMonthStart()
    const ready = isNow && plans ? [...plans.own.filter((plan) => !plan.isPrivate), ...plans.theirs].filter((plan) => readyToConfirm(plan, todayIso())) : []
    for (const plan of ready) about.set(plan.id, { tone: toneOf(!plan.theirs, first), by: plan.theirs ? partner.name : 'You', theirs: Boolean(plan.theirs), place: '' })
    // What waits under To confirm is not listed again.
    const bills = lines.filter((line) => line.type !== 'Card bill due' && (line.recurring !== 'waiting' || (line.by !== 'You' && !about.has(line.family?.id ?? ''))) && stillToPay(line) > 0).sort((left, right) => (left.due || '9999').localeCompare(right.due || '9999'))

    const owner = (item: SharedAccount | SharedCard | SharedLoan) => <><i className={`tone-dot tone-${toneOf(item.mine, first)}`} aria-hidden="true" />{item.mine ? 'Yours' : `${partner.name}’s`}</>
    /** Only for one's own and joint ones. Nobody adds to any other account or card of the other person. */
    const add = (item: SharedAccount | SharedCard, isAccount: boolean) => {
      const same = (own: { id: string; name: string }) => item.own ? own.id === item.own : own.name === item.name
      if (isAccount) return openEntry({ draft: { ...emptyDraft('Expense', todayIso()), account: accounts.find(same)?.id ?? '' }, editing: null })
      const card = cards.find(same)
      openEntry({ draft: { ...emptyDraft('Card expense'), card: card?.id ?? '', bank: card?.bank ?? '' }, editing: null })
    }
    const deck: DeckCard[] = [
      ...ledger.cards.map((card): DeckCard & { due: bigint } => {
        const figures = sharedCardMonth(card, monthKey, todayIso())
        return { key: card.share, name: ownedName(card, partner.name), tone: 'credit', due: figures.due, body: <>
          <header><Icon name="card" /><div><strong>{card.name}</strong><span>{card.joint ? <i className="joint-tag">Shared</i> : <>{owner(card)} ·</>} Credit card</span></div><button type="button" onClick={() => showEntries(ownedName(card, partner.name))}>Entries</button></header>
          <div className="deck-main"><span>Due this month</span><b><Counting paise={figures.due} show={paise} /></b><em className={figures.due > 0n && figures.dueDate < todayIso() ? 'is-late' : ''}>{figures.due > 0n ? dueHint(figures.dueDate) : figures.billed > 0n ? 'Bill paid' : 'No bill due this month'}</em>
            {card.open && (card.mine || card.joint) && <button type="button" className="deck-bill" aria-label={`Add entry to ${card.name}`} onClick={() => add(card, false)}>Add entry</button>}</div>
          <dl>
            <div><dt>Bill date</dt><dd>{formatDate(figures.billDate)}</dd></div>
            <div><dt>Due date</dt><dd>{formatDate(figures.dueDate)}</dd></div>
            {card.owed !== null && <div><dt>Outstanding</dt><dd>{money(card.owed)}</dd></div>}
          </dl>
        </> }
      }).sort((left, right) => left.due === right.due ? 0 : left.due > right.due ? -1 : 1),
      ...ledger.loans.map((loan): DeckCard => {
        const emi = ledger.entries.find((item) => item.kind === 'emi' && item.item === loan.share)
        const left = emi ? parsePaise(emi.amount) - parsePaise(emi.paid) - helpedWith(emi, ledger.helped) : 0n
        const due = left > 0n ? left : 0n
        return { key: loan.share, name: ownedName(loan, partner.name), tone: 'loan', body: <>
          <header><Icon name="bank" /><div><strong>{loan.name}</strong><span>{owner(loan)} · Loan</span></div><button type="button" onClick={() => showEntries(ownedName(loan, partner.name))}>Entries</button></header>
          <div className="deck-main"><span>EMI due this month</span><b><Counting paise={due} show={paise} /></b><em className={due > 0n && emi?.due && emi.due < todayIso() ? 'is-late' : ''}>{!emi ? 'No EMI this month' : due > 0n ? dueHint(emi.due!) : 'EMI paid'}</em></div>
          <dl><div><dt>Due date</dt><dd>{emi?.due ? formatDate(emi.due) : '—'}</dd></div><div><dt>EMI</dt><dd>{emi ? money(emi.amount) : '—'}</dd></div></dl>
        </> }
      }),
      ...ledger.accounts.map((account): DeckCard => {
        const type = accountType(account.kind)
        return { key: account.share, name: ownedName(account, partner.name), tone: 'account', body: <>
          <header><Icon name={type.icon} /><div><strong>{account.name}</strong><span>{account.joint ? <i className="joint-tag">Joint</i> : <>{owner(account)} ·</>} {type.label}</span></div><button type="button" onClick={() => showEntries(ownedName(account, partner.name))}>Entries</button></header>
          <div className="deck-main">
            <span>{account.balance === null ? 'Balance' : ledger.balanceOn === todayIso() ? 'Balance today' : `Balance on ${formatDate(ledger.balanceOn)}`}</span>
            <b>{account.balance === null ? 'Not shown' : <Counting paise={parsePaise(account.balance)} show={paise} />}</b>
            {account.open && (account.mine || account.joint) && <button type="button" className="deck-bill" aria-label={`Add entry to ${account.name}`} onClick={() => add(account, true)}>Add entry</button>}
          </div>
          <dl><div><dt>Spent</dt><dd>{money(account.spent)}</dd></div><div><dt>Received</dt><dd>{money(account.received)}</dd></div></dl>
        </> }
      }),
    ]

    return (
      <>
        <div className="overview">
          <article className="balance">
            <span className="balance-label">Spent together</span>
            <div className="balance-figure" role="status"><strong><Counting paise={mySpend + theirSpend} show={paise} /></strong></div>
            <p>Paid in {monthLabel(month)} on what you both share, counted by whose money it was.</p>
            <dl className="balance-parts is-family">
              <div><dt>You</dt><dd><Counting paise={mySpend} show={paise} /></dd></div>
              <div><dt>{partner.name}</dt><dd><Counting paise={theirSpend} show={paise} /></dd></div>
              <div><dt>Still to pay</dt><dd>{money(pendingDues(lines.filter((line) => line.recurring !== 'waiting' || !line.due || line.due >= month)).toFixed(2))}</dd></div>
            </dl>
          </article>
          {deck.length > 0
            ? <CardDeck label="Shared cards, loans and accounts" cards={deck} />
            : <div className="deck-empty"><span className="kind-icon"><Icon name="card" size={18} /></span><p>Select an account or a card to share all its entries.</p><a className="text-btn" href="#/settings/family">Choose what to share</a></div>}
        </div>
        <ConfirmList
          entries={waiting} plans={ready} expenses={own.expenses} planActions={{ onAdd: addPlan, onEdit: setComingUp, onPutOff: putOffPlan, onDelete: deletePlan }}
          accounts={accounts} cards={cards} investments={[]} busy={statusBusy} money={money} family={about} privacy={privacy}
          onConfirm={(item) => {
            // One's own is confirmed as it was set up. What it was paid from is asked when that is not known, and for the other person's.
            const mine = !about.get(item.id)?.theirs
            if (mine && (item.accountId || item.cardId || ownSources(accounts, cards).length < 2)) confirmWaiting(item)
            else setAsking({ item: { entry: item, mine }, waiting: true, usual: null })
          }}
          onOther={(item) => setAsking({ item: { entry: item, mine: true }, waiting: true, usual: (cards.find((card) => card.id === item.cardId) ?? accounts.find((account) => account.id === item.accountId))?.name || null })}
          onPart={(item) => setParting(lines.find((line) => line.family?.id === item.id && line.edit) ?? null)}
          onSkip={skipWaiting}
          onEdit={(item: WaitingEntry) => { const line = lines.find((other) => other.family?.id === item.id); if (line?.edit) edit(line); else onMonth(`${item.date.slice(0, 7)}-01`) }}
        />
        {(bills.length > 0 || waiting.length + ready.length === 0) && <OtherBills privacy={privacy} bills={bills} hasDueCards={lines.some((line) => line.type === 'Card bill due')} busy={statusBusy} money={money} onPaid={stepStatus} onPart={setParting} onHelp={(line) => setAsking({ item: { mine: false, entry: { id: line.family!.id, table: 'expense', type: line.type, notes: line.description, amount: stillToPay(line).toFixed(2), date: line.due || line.family!.on, accountId: null, cardId: null, investmentId: null, twin: null } }, waiting: false, usual: null })} />}
        <Activity
          privacy={privacy} lines={lines.filter((line) => line.recurring !== 'waiting')} month={month} filter={filter} search={search} deleting={deleting} statusBusy={statusBusy} money={money}
          onFilter={setFilter} onSearch={setSearch} onIncomeStatus={updateIncomeStatus} onStep={stepStatus} onPart={setParting} onEdit={edit} onDelete={removeLine} onHealth={() => undefined}
          onTakeBack={(line) => void changeStatus(line.key, async () => { await family.takeBack(line.family!.id); return { text: `${line.description || line.type} is back in your ledger. What ${partner.name} entered stays in theirs.` } })}
        />
      </>
    )
  }

  const together = [accounts.some((account) => account.joint) && 'joint accounts', cards.some((card) => card.joint) && 'shared cards'].filter(Boolean)
  const apartFrom = together.length > 0 ? ` apart from your ${together.join(' and ')}` : ''
  return (
    <section className="ledger-home family">
      <header className="page-head">
        <div><h1>Family</h1><p>You and {partner.name} in {monthLabel(month)}. You both see the same.</p></div>
        <div className="page-head-actions">
          {month !== currentMonthStart() && <button type="button" className="text-btn" onClick={() => onMonth(currentMonthStart())}>This month</button>}
          <MonthNavigator monthStart={month} onMonthChange={onMonth} />
        </div>
      </header>
      {error && <Banner tone="error">{error} <button type="button" className="text-btn" onClick={() => void load()}>Retry</button></Banner>}
      {both && oneWay && (
        <section className="panel family-share-back" aria-label="Share back">
          <div><strong>Share back with {partner.name}?</strong><p>You see what {partner.name} shares. They see nothing of yours{apartFrom}. “Everything” includes savings pots and what they hold, but not account balances or anything you mark private.</p></div>
          <div className="row">
            <Button disabled={agreeing} onClick={() => void shareBack()}>Share everything</Button>
            <a className="btn ghost" href="#/settings/family">Choose items</a>
            <button type="button" className="text-btn" onClick={() => { localStorage.setItem(NO_SHARE_BACK, partner.username); setOneWay(false) }}>Not now</button>
          </div>
        </section>
      )}
      {content()}
      {ready && <button type="button" className="add-entry" aria-label="Add entry" title="Add entry (N)" onClick={newEntry}><Icon name="plus" size={26} /></button>}
      {notice && (
        <div className="settings-message" role="status">
          <Banner tone="ok">{notice.text} {notice.undo && <button type="button" className="text-btn" onClick={() => undo(notice)}>Undo</button>}</Banner>
          <button type="button" className="edit-icon" aria-label="Dismiss" onClick={() => setNotice(null)}><Icon name="close" size={18} /></button>
        </div>
      )}
      {parting && shown?.shared.ledger && (
        <PartPaySheet
          key={parting.key} line={parting} accounts={accounts} currency={currency} money={money}
          onSave={async (payment) => { await payPart(parting, payment); setParting(null) }}
          onRemove={(payment) => { setParting(null); removePart(parting, payment) }}
          onClose={() => setParting(null)}
        />
      )}
      {asking && shown?.shared.ledger && (
        <PaidSheet
          key={asking.item.entry.id} item={asking.item} waiting={asking.waiting} usual={asking.usual} sources={ownSources(accounts, cards)} partner={partner.name} money={money}
          onSave={async (source) => { await payFrom(asking.item, source); setAsking(null) }}
          onClose={() => setAsking(null)}
        />
      )}
      {comingUp && plans && shown?.shared.ledger && (
        <ComingUp
          start={comingUp} plans={plans.own} theirs={plans.theirs} partner={partner.name} tone={toneOf(false, shown.shared.first)} privacy={privacy}
          categories={shown.own.categories} currency={currency} money={money} covered={entry !== null}
          onChanged={loadPlans} onAdd={addPlan} onDelete={deletePlan} onClose={() => setComingUp(null)}
        />
      )}
      {entry && shown && (
        <EntrySheet
          key={entry.key} start={entry} data={shown.own} editedLine={entry.line} canChoose={canChoose} currency={currency} money={money} partner={partner.name}
          onStart={() => setError('')}
          onSaved={(done) => {
            setNotice(done ?? (entry.editing ? null : { text: 'Saved in your ledger. It shows here if it is a bill, or is on an account or card you share.' }))
            setEntry(null)
            void load()
          }}
          onClose={() => setEntry(null)}
        />
      )}
    </section>
  )
}
