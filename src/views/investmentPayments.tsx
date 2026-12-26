import { Field } from '../components/ui'
import { INVESTMENT_KINDS, type InvestmentKind } from '../domain/investments'
import { nextOnDay, type RecurringRule } from '../domain/recurring'
import { formatDate, parsePositiveAmount } from '../lib/format'
import type { Account, CardRow } from '../services/repository'
import * as api from '../services/repository'

/** What goes into an investment each month, or what it pays out. It is new while it has no rule. */
export type PaymentDraft = {
  rule: RecurringRule | null
  amount: string
  day: string
  account: string
  card: string
  /** Null until the person sets one. The maturity date is used until then. */
  end: string | null
  /** Adds an entry to the ledger each time. When off, a new payment is only a note of the amount. */
  adds: boolean
}

export function startPayments(rules: RecurringRule[], monthlyAmount: string, accounts: Account[]): PaymentDraft[] {
  if (!rules.length) return [{ rule: null, amount: monthlyAmount, day: '', account: accounts.length === 1 ? accounts[0].id : '', card: '', end: null, adds: false }]
  return rules.map((rule) => ({ rule, amount: rule.amount, day: String(rule.dayOfMonth ?? ''), account: rule.accountId ?? '', card: rule.cardId ?? '', end: rule.endDate ?? '', adds: rule.enabled }))
}

const amountOf = (draft: PaymentDraft) => parsePositiveAmount(draft.amount.replace(/[,\s₹]/g, ''))
const monthly = (draft: PaymentDraft) => !draft.rule || draft.rule.cadence === 'monthly'
const validDay = (day: string) => /^\d{1,2}$/.test(day) && Number(day) >= 1 && Number(day) <= 31

/** The monthly amount kept with the investment itself. */
export function monthlyAmountOf(drafts: PaymentDraft[]): string {
  const paidIn = drafts.find((draft) => monthly(draft) && draft.rule?.kind !== 'income')
  return (paidIn && amountOf(paidIn)) || ''
}

export function paymentErrors(drafts: PaymentDraft[], maturesOn: string, from: string): string[] {
  const errors: string[] = []
  for (const draft of drafts) {
    if (!amountOf(draft) && (draft.rule || draft.adds || draft.amount.trim())) errors.push('Enter a monthly payment greater than zero.')
    if (!draft.rule && !draft.adds) continue
    if (monthly(draft) && !validDay(draft.day)) errors.push('Choose a payment day from 1 to 31.')
    else if (!draft.rule && (draft.end ?? maturesOn) && (draft.end ?? maturesOn) < nextOnDay(Number(draft.day), from)) errors.push('The end date is before the next payment. Choose a later one, or stop adding it to your ledger.')
    if (!draft.account && !draft.card) errors.push('Choose the account the payment uses.')
  }
  return [...new Set(errors)]
}

/** Saves what the person changed. A closed investment stops adding entries. */
export async function savePayments(investment: { id: string; kind: InvestmentKind; enabled: boolean; maturesOn: string }, drafts: PaymentDraft[], from: string): Promise<void> {
  for (const draft of drafts) {
    const { rule } = draft
    if (!investment.enabled) {
      if (rule?.enabled) await api.changeRecurring({ ...rule, enabled: false })
      continue
    }
    const amount = amountOf(draft)
    if (!amount) continue
    if (!rule) {
      if (draft.adds) await api.addRepeating({ type: INVESTMENT_KINDS.find((kind) => kind.id === investment.kind)!.entry, notes: '', investmentId: investment.id, amount, cadence: 'monthly', firstPayment: nextOnDay(Number(draft.day), from), dayOfMonth: Number(draft.day), endDate: draft.end ?? investment.maturesOn, accountId: draft.account, cardId: null })
      continue
    }
    const next = { ...rule, amount, dayOfMonth: monthly(draft) ? Number(draft.day) : rule.dayOfMonth, accountId: draft.account || null, cardId: draft.card || null, endDate: draft.end || null, enabled: draft.adds }
    // Saving an unchanged payment would undo edits made to the entries that wait to be confirmed.
    const same = Number(next.amount) === Number(rule.amount) && (['dayOfMonth', 'accountId', 'cardId', 'endDate', 'enabled'] as const).every((key) => next[key] === rule[key])
    if (!same) await api.changeRecurring(next)
  }
}

const EVERY = { weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' }

export function PaymentFields({ drafts, maturesOn, from, accounts, cards, onChange }: {
  drafts: PaymentDraft[]
  maturesOn: string
  /** The first day a new payment can fall on. */
  from: string
  accounts: Account[]
  cards: CardRow[]
  onChange: (drafts: PaymentDraft[]) => void
}) {
  return <>{drafts.map((draft, index) => {
    const set = (patch: Partial<PaymentDraft>) => onChange(drafts.map((item, at) => (at === index ? { ...item, ...patch } : item)))
    const income = draft.rule?.kind === 'income'
    const every = EVERY[draft.rule?.cadence ?? 'monthly']
    return (
      <fieldset className="invest-figures invest-payment" key={draft.rule?.id ?? 'new'}>
        <legend>{income ? `${every} ${draft.rule!.name.toLowerCase()}` : `${every} payment`}</legend>
        <Field label={draft.rule ? 'Amount' : 'Amount (optional)'}><input inputMode="decimal" placeholder="e.g. 5000" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /></Field>
        <label className="invest-held"><input type="checkbox" checked={draft.adds} onChange={(event) => set({ adds: event.target.checked })} /><span>Add it to my ledger each time<small>It waits there for you to confirm.</small></span></label>
        {(draft.adds || draft.rule) && <>
          {monthly(draft) && <Field label="Day of the month"><input type="number" min={1} max={31} value={draft.day} onChange={(event) => set({ day: event.target.value })} /></Field>}
          {draft.card
            ? <Field label="Card"><select value={draft.card} onChange={(event) => set({ card: event.target.value })}>{cards.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}</select></Field>
            : <Field label={income ? 'Paid into' : 'Paid from'}><select value={draft.account} onChange={(event) => set({ account: event.target.value })}>{!accounts.some((account) => account.id === draft.account) && <option value={draft.account}>{draft.account ? 'An account you no longer use' : 'Choose'}</option>}{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></Field>}
          <Field label="End date (optional)"><input type="date" value={draft.end ?? maturesOn} onChange={(event) => set({ end: event.target.value })} /></Field>
          <p className="hint">{!draft.adds ? 'Nothing new is added while this is off.' : !draft.rule && validDay(draft.day) ? `The first one is for ${formatDate(nextOnDay(Number(draft.day), from))}. Nothing is added after the end date.` : 'Nothing is added after the end date. Entries you have confirmed stay as they are.'}</p>
        </>}
      </fieldset>
    )
  })}</>
}
