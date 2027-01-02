import { withDigits, type Numbered } from './lastFour'
import { cardBillsDue, type CardPayment, type CardPurchase } from './cardPurchase'
import { paysBill, type JointCard } from './joint'
import { formatPaise, parsePaise } from './money'

/** How many days before its due date a payment starts to show. */
export const REMINDER_DAYS = 7

export type UnpaidEmi = {
  id: string
  loanId: string
  loanName: string
  dueDate: string
  emiAmount: string
  amountPaid: string
  paymentDate: string | null
}

export type Reminder = { key: string; name: string; dueDate: string; amount: string } & ({ kind: 'card'; cardId: string } | { kind: 'emi'; emi: UnpaidEmi })

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

/**
 * EMIs that are still owed. A closed loan owes none, and a loan statement settles everything before the month of the
 * EMI it asks for, which is also how EMIs left are counted.
 */
export function owedEmis(emis: UnpaidEmi[], loans: { id: string; status: string; statementDue: string | null }[]): UnpaidEmi[] {
  return emis.filter((emi) => {
    const loan = loans.find((item) => item.id === emi.loanId)
    if (loan?.status !== 'active' || parsePaise(emi.emiAmount) <= parsePaise(emi.amountPaid)) return false
    return !loan.statementDue || emi.dueDate.slice(0, 7) >= loan.statementDue.slice(0, 7)
  })
}

/** The EMI a payment is most likely for: the one due in the month it was paid, or else the one due nearest to that day. */
export function emiFor(emis: UnpaidEmi[], paidOn: string): UnpaidEmi | undefined {
  const days = (emi: UnpaidEmi) => Math.abs(Date.parse(emi.dueDate) - Date.parse(paidOn))
  return emis.find((emi) => emi.dueDate.slice(0, 7) === paidOn.slice(0, 7)) ?? [...emis].sort((left, right) => days(left) - days(right))[0]
}

/**
 * Unpaid card bills and EMIs that are overdue or due within the reminder days, soonest first, whichever month is on screen.
 * The bill of a shared card only reminds whoever pays it.
 */
export function dueReminders(input: { purchases: CardPurchase[]; cardPayments: CardPayment[]; cards: ({ id: string; joint?: JointCard | null } & Numbered)[]; emis: UnpaidEmi[]; today: string }): Reminder[] {
  const until = addDays(input.today, REMINDER_DAYS)
  // Every date starts with an empty month key, so this is every unpaid bill.
  const bills = cardBillsDue(input.purchases, input.cardPayments, '').filter((bill) => paysBill(input.cards.find((card) => card.id === bill.cardId)?.joint, bill.dueDate)).map((bill): Reminder => ({
    kind: 'card',
    key: `card-${bill.cardId}-${bill.dueDate}`,
    cardId: bill.cardId,
    name: `${withDigits(input.cards.find((card) => card.id === bill.cardId) ?? { name: 'Card' })} bill`,
    dueDate: bill.dueDate,
    amount: bill.amount,
  }))
  const emis = input.emis.map((emi): Reminder => ({
    kind: 'emi',
    key: `emi-${emi.id}`,
    emi,
    name: `${emi.loanName} EMI`,
    dueDate: emi.dueDate,
    amount: formatPaise(parsePaise(emi.emiAmount) - parsePaise(emi.amountPaid)),
  }))
  return [...bills, ...emis]
    .filter((item) => item.dueDate <= until)
    .sort((left, right) => left.dueDate.localeCompare(right.dueDate) || left.name.localeCompare(right.name))
}
