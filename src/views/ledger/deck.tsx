import type { CardPayment, CardPurchase } from '../../domain/cardPurchase'
import { Icon } from '../../components/icons'
import { accountMonth, cardMonth, loanMonth, type AccountMonth, type CardMonth, type LoanMonth } from '../../domain/monthCards'
import { billPaidBy, payerText } from '../../domain/joint'
import { withDigits, type Numbered } from '../../domain/lastFour'
import type { CardLimit } from '../../domain/cardHealth'
import { parsePaise } from '../../domain/money'
import { statementMovements, type BillStage } from '../../domain/statements'
import { accountType, overdraftUse } from '../../domain/accounts'
import { dueHint, formatDate, todayIso } from '../../lib/format'
import type { Account, CardRow, LoanRow } from '../../services/repository'
import type { LedgerData } from '../../services/screens'
import { Counting } from '../../components/counting'

export type DeckItem =
  | { kind: 'card'; source: CardRow; month: CardMonth }
  | { kind: 'loan'; source: LoanRow; month: LoanMonth }
  | { kind: 'account'; source: Account; month: AccountMonth }

/** Kept off the name, which is cut short when it is long. */
const Digits = ({ of: { lastFour } }: { of: Numbered }) => lastFour ? <> <b>••{lastFour}</b></> : null

/** `onBill` is left out while a bill's total cannot be stored, and for a shared card of the other person. `onAdd` is only for a shared card. */
export function CreditCardFace({ card, accounts, payments, figures, limit, money, stage, hasBill, onEntries, onHealth, onBill, onAdd }: { card: CardRow; accounts: Account[]; payments: CardPayment[]; figures: CardMonth; limit: CardLimit; money: (value: bigint) => string; stage: BillStage; hasBill: boolean; onEntries: () => void; onHealth: () => void; onBill?: () => void; onAdd?: () => void }) {
  const late = figures.due > 0n && figures.dueDate < todayIso()
  const paidBy = card.joint ? billPaidBy(payments, card.id, figures.billDate, card.joint.name) : ''
  const note = figures.due > 0n
    ? `${dueHint(figures.dueDate)}${figures.due < figures.billed ? `, part paid of ${money(figures.billed)}` : ''}`
    : figures.billed > 0n ? `Bill paid${paidBy && ` by ${paidBy}`}` : 'No bill due this month'
  return (
    <>
      <header><Icon name="card" /><div><strong>{card.name}</strong><span>{card.joint && <><i className="joint-tag">Shared</i> </>}{card.bank === card.name ? 'Credit card' : `${card.bank} credit card`}<Digits of={card} /></span></div><button type="button" className="deck-info" aria-label={`Card health for ${withDigits(card)}`} title="Card health" onClick={onHealth}><Icon name="info" size={18} /></button><button type="button" onClick={onEntries}>Entries</button></header>
      <div className="deck-main"><span>Due this month</span><b><Counting paise={figures.due} show={money} /></b><em className={late ? 'is-late' : ''}>{note}</em>{(onBill || onAdd) && <div className="deck-actions">{onBill && <button type="button" className="deck-bill" onClick={onBill}>{`${hasBill ? 'Edit' : 'Enter'} ${stage}`}</button>}{onAdd && <button type="button" className="deck-bill" aria-label={`Add entry to ${card.name}`} onClick={onAdd}>Add entry</button>}</div>}</div>
      <dl>
        <div><dt>Bill date</dt><dd>{formatDate(figures.billDate)}</dd></div>
        <div><dt>Due date</dt><dd>{formatDate(figures.dueDate)}</dd></div>
        <div><dt>Outstanding</dt><dd>{money(figures.outstanding)}</dd></div>
      </dl>
      {(limit.available || card.joint) && <p className="deck-limit">{card.joint && `${payerText(card.joint, figures.dueDate, accounts)}.`}{card.joint && limit.available && ' '}{limit.available && <>Available{limit.on === todayIso() ? '' : ` on ${formatDate(limit.on)}`}: <b>{money(limit.available.left)}</b></>}</p>}
    </>
  )
}

/** `onExtra` is left out for a loan that is closed or paid off. */
export function LoanFace({ loan, lender, figures, money, onEntries, onExtra }: { loan: LoanRow; lender: string; figures: LoanMonth; money: (value: bigint) => string; onEntries: () => void; onExtra?: () => void }) {
  const late = figures.due > 0n && figures.dueDate < todayIso()
  const note = figures.due > 0n
    ? `${dueHint(figures.dueDate)}${figures.due < figures.emi ? `, part paid of ${money(figures.emi)}` : ''}`
    : figures.emi > 0n ? 'EMI paid' : 'No EMI this month'
  return (
    <>
      <header><Icon name="bank" /><div><strong>{loan.name}</strong><span>{lender === loan.name ? 'Loan' : `${lender} loan`}<Digits of={loan} /></span></div><button type="button" onClick={onEntries}>Entries</button></header>
      <div className="deck-main"><span>EMI due this month</span><b><Counting paise={figures.due} show={money} /></b><em className={late ? 'is-late' : ''}>{note}</em>{onExtra && <button type="button" className="deck-bill" onClick={onExtra}>Pay extra or close</button>}</div>
      <dl>
        <div><dt>Due date</dt><dd>{figures.dueDate ? formatDate(figures.dueDate) : '—'}</dd></div>
        <div><dt>EMIs left</dt><dd>{figures.emisLeft} of {figures.emisTotal}</dd></div>
        <div><dt>Principal left</dt><dd>{money(parsePaise(figures.principal))}</dd></div>
      </dl>
    </>
  )
}

export function AccountFace({ account, figures, balanceOn, money, onEntries, onAdd }: { account: Account; figures: AccountMonth; balanceOn: string; money: (value: bigint) => string; onEntries: () => void; /** Only for a joint account. */ onAdd?: () => void }) {
  const type = accountType(account.kind)
  const overdraft = account.kind === 'overdraft' && figures.balance !== null ? overdraftUse(figures.balance, account.overdraftLimit ? parsePaise(account.overdraftLimit) : null) : null
  return (
    <>
      <header><Icon name={type.icon} /><div><strong>{account.name}</strong><span>{account.joint && <><i className="joint-tag">Joint</i> </>}{type.label}<Digits of={account} /></span></div><button type="button" onClick={onEntries}>Entries</button></header>
      <div className="deck-main">
        <span>{balanceOn === todayIso() ? 'Balance today' : `Balance on ${formatDate(balanceOn)}`}</span>
        <b>{figures.balance === null ? '—' : <Counting paise={figures.balance} show={money} />}</b>
        {figures.balance === null && <em>Opened on {formatDate(account.openingOn)}</em>}
        {overdraft && <em>You owe {money(overdraft.owed)}{overdraft.left !== null && `. Available: ${money(overdraft.left)}`}</em>}
        {onAdd && <button type="button" className="deck-bill" aria-label={`Add entry to ${account.name}`} onClick={onAdd}>Add entry</button>}
      </div>
      <dl>
        <div><dt>{account.joint || figures.partnerSpent > 0n ? 'You spent' : 'Spent'}</dt><dd>{money(figures.spent)}</dd></div>
        {(account.joint || figures.partnerSpent > 0n) && <div><dt>{account.joint ? `${account.joint.name} spent` : 'Spent by others'}</dt><dd>{money(figures.partnerSpent)}</dd></div>}
        <div><dt>Received</dt><dd>{money(figures.received)}</dd></div>
        {figures.movedIn > 0n && <div><dt>Moved in</dt><dd>{money(figures.movedIn)}</dd></div>}
        {figures.movedOut > 0n && <div><dt>Moved out</dt><dd>{money(figures.movedOut)}</dd></div>}
        {figures.lent > 0n && <div><dt>Lent</dt><dd>{money(figures.lent)}</dd></div>}
      </dl>
    </>
  )
}

/** Whatever is due comes first, soonest date first, then the other cards and loans, then accounts. */
export function buildDeck(month: string, { cards, loans, accounts, emis, cardPayments, movements: entered, uploads }: LedgerData, purchases: CardPurchase[]): DeckItem[] {
  const monthKey = month.slice(0, 7)
  const movements = [...entered, ...statementMovements(uploads ?? [], entered, accounts)]
  const owed = [
    ...cards
      .map((card) => ({ kind: 'card' as const, source: card, month: cardMonth(card, purchases, cardPayments, monthKey, todayIso()) }))
      .filter((item) => item.source.enabled || item.month.outstanding > 0n || item.month.due > 0n),
    ...loans
      .map((loan) => ({ kind: 'loan' as const, source: loan, month: loanMonth(loan, emis) }))
      .filter((item) => item.source.status === 'active' || item.month.emi > 0n),
  ]
  const due = owed.filter((item) => item.month.due > 0n).sort((left, right) => left.month.dueDate.localeCompare(right.month.dueDate))
  return [
    ...due,
    ...owed.filter((item) => item.month.due === 0n),
    ...accounts.filter((account) => account.enabled).map((account) => ({ kind: 'account' as const, source: account, month: accountMonth(account, movements, monthKey, todayIso()) })),
  ]
}
