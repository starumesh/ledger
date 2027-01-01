import { withDigits } from '../../domain/lastFour'
import { useState } from 'react'
import { plainError } from '../../services/errors'
import { formatPaise, parsePaise } from '../../domain/money'
import type { Planned } from '../../domain/comingUp'
import { confirmDate, type WaitingEntry } from '../../domain/recurring'
import { formatDate, monthLabel, todayIso } from '../../lib/format'
import type { Account, CardRow } from '../../services/repository'
import * as api from '../../services/repository'
import type { Payable, Source } from '../paidSheet'
import type { PartPayment } from '../partPaySheet'
import { hideAsPaid, payFromOwn, sharesEverything, undoPayFromOwn, whyHidden } from '../../services/family'
import { isSharedBill } from '../../domain/ledger'
import { statusStep } from './activity'
import type { Notice } from './entrySheet'
import { leftOn, type Line } from './lines'
import { ensureAccount } from './saveEntry'

/** Marking entries paid, received or repaid from the list, and answering the recurring ones. Each can be undone. */
export function useStatusChanges({ partner, accounts, cards, notice, setNotice, setError, load }: {
  /** The name of the person they share with in Family. */
  partner?: string
  accounts: Account[]
  cards: CardRow[]
  notice: Notice | null
  setNotice: (notice: Notice | null) => void
  setError: (error: string) => void
  load: () => Promise<void>
}) {
  const [statusBusyKey, setStatusBusyKey] = useState('')

  /** Runs a status change from the list, then offers to undo it. */
  const changeStatus = async (key: string, change: () => Promise<Notice | null>) => {
    if (statusBusyKey) return
    setStatusBusyKey(key)
    setError('')
    const previous = notice
    setNotice(null)
    let failure = ''
    try {
      setNotice(await change())
    } catch (err) {
      failure = plainError(err, 'Could not update the status.')
      // A failed undo can be tried again.
      if (key === 'undo') setNotice(previous)
    }
    await load()
    if (failure) setError(failure)
    setStatusBusyKey('')
  }

  const updateIncomeStatus = (line: Line, status: 'expected' | 'received' | 'delayed') => {
    const income = line.incomeRecord
    if (!income) return
    const write = async (status: 'expected' | 'received' | 'delayed') => { await api.saveIncome({
        id: income.id,
        source: income.source,
        description: income.description ?? '',
        categoryId: income.categoryId,
        accountId: income.accountId,
        expectedAmount: income.expectedAmount,
        expectedDate: income.expectedDate,
        notes: income.notes ?? '',
        status,
        actualAmount: status === 'received' ? (income.actualAmount ?? income.expectedAmount) : null,
        actualDate: status === 'received' ? (income.actualDate || todayIso()) : null,
        ledgerKind: income.ledgerKind,
      }) }
    // Income past its expected date reads as delayed even when it was saved as expected.
    const before = income.status === 'delayed' && income.expectedDate < todayIso() ? 'expected' : income.status as 'expected' | 'received' | 'delayed'
    void changeStatus(line.key, async () => {
      await write(status)
      return { text: `${line.type} marked ${status}.`, undo: () => write(before) }
    })
  }

  /** Takes back payments of an expense or receivable. `all` is false when others stay. Gives back what to add to the notice, and how to undo it. */
  const takeBack = async (line: Line, kind: 'expense' | 'receivable', id: string, payments: api.RecordedPayment[], all: boolean) => {
    const hidden = kind === 'expense' ? await whyHidden(id) : null
    // With everything shared, it was not hidden.
    const wasHidden = Boolean(partner && hidden?.asPaid && !hidden.isPrivate && !(await sharesEverything()))
    await api.deleteRecordedPayments(kind, payments.map((payment) => payment.id))
    // It stays hidden for as long as some of it is paid.
    const nowShows = wasHidden && all && isSharedBill(line.draft.type, line.draft.flow)
    return {
      shows: nowShows ? ` It now counts as a bill, and ${partner} sees your bills in Family. To hide it, edit it and choose Keep private.` : '',
      undo: async () => {
        // First, so that it is not left in Family if a payment fails.
        if (hidden?.asPaid) await hideAsPaid(id)
        for (const payment of payments) {
          if (kind === 'expense') await api.payExpense(id, payment.amount, payment.paymentDate, payment.accountId)
          else await api.repayReceivable(id, payment.amount, payment.paymentDate, payment.accountId, payment.notes)
        }
      },
    }
  }

  /** Records part of a bill as paid. It throws, so that the form that asked can say why it failed. */
  const payPart = async (line: Line, { amount, paymentDate, accountId }: PartPayment) => {
    const id = line.edit!.id
    const before = await api.listRecordedPayments('expense', id)
    await api.payExpense(id, amount, paymentDate, accountId)
    // It is saved by now, so a failure here must not send the person back to save it twice. It only cannot be undone from the notice.
    const after = await api.listRecordedPayments('expense', id).catch(() => null)
    const added = after?.filter((payment) => !before.some((item) => item.id === payment.id)).map((payment) => payment.id)
    const from = withDigits(accounts.find((account) => account.id === accountId) ?? { name: 'your account' })
    setNotice({ text: `${line.description || line.type} ${parsePaise(amount) < leftOn(line) ? 'part paid' : 'paid'} from ${from}.`, undo: added && (() => api.deleteRecordedPayments('expense', added)) })
    await load()
  }

  /** Takes back one payment of a bill, and keeps the others. */
  const removePart = (line: Line, payment: api.RecordedPayment) => void changeStatus(line.key, async () => {
    const id = line.edit!.id
    const all = (await api.listRecordedPayments('expense', id)).every((other) => other.id === payment.id)
    const { shows, undo } = await takeBack(line, 'expense', id, [payment], all)
    return { text: `Payment of ${formatDate(payment.paymentDate)} removed from ${line.description || line.type}.${shows}`, undo }
  })

  /** Settles what is left on an expense or receivable today, or takes its payments back. */
  const stepStatus = (line: Line) => {
    const step = statusStep(line)
    const edit = line.edit
    if (!step) return
    if (step.kind === 'income') return updateIncomeStatus(line, 'received')
    if (!edit || !('amountPaid' in edit)) return
    const kind = step.kind
    const record = (payment: { amount: string; paymentDate: string; accountId: string; notes: string }) => kind === 'expense'
      ? api.payExpense(edit.id, payment.amount, payment.paymentDate, payment.accountId)
      : api.repayReceivable(edit.id, payment.amount, payment.paymentDate, payment.accountId, payment.notes)
    void changeStatus(line.key, async () => {
      const before = await api.listRecordedPayments(kind, edit.id)
      if (!step.forward) {
        const { shows, undo } = await takeBack(line, kind, edit.id, before, true)
        return { text: `${line.type} is no longer marked ${line.status}.${shows}`, undo }
      }
      const left = parsePaise(line.amount) - before.reduce((sum, payment) => sum + parsePaise(payment.amount), 0n)
      if (left <= 0n) return null
      const accountId = await ensureAccount(accounts, line.draft.account)
      await record({ amount: formatPaise(left), paymentDate: todayIso(), accountId, notes: '' })
      const added = (await api.listRecordedPayments(kind, edit.id)).filter((payment) => !before.some((item) => item.id === payment.id)).map((payment) => payment.id)
      const accountName = withDigits(accounts.find((account) => account.id === accountId) ?? { name: 'your account' })
      return {
        text: `${line.type} marked ${kind === 'expense' ? 'paid from' : 'repaid to'} ${accountName}, dated today.`,
        undo: () => api.deleteRecordedPayments(kind, added),
      }
    })
  }

  /** Records the money of a recurring entry on its own day. */
  const confirmWaiting = (entry: WaitingEntry) => {
    const name = entry.notes || entry.type
    void changeStatus(entry.id, async () => {
      if (entry.cardId) {
        await api.markCardPurchaseConfirmed(entry.id, true)
        return { text: `${name} confirmed. It is paid through the bill for ${withDigits(cards.find((card) => card.id === entry.cardId) ?? { name: 'your card' })}.`, undo: () => api.markCardPurchaseConfirmed(entry.id, false) }
      }
      const date = confirmDate(entry, todayIso())
      const accountId = await ensureAccount(accounts, entry.accountId ?? '')
      const accountName = withDigits(accounts.find((account) => account.id === accountId) ?? { name: 'your account' })
      if (entry.table === 'income') {
        await api.settleIncome(entry.id, accountId, { amount: entry.amount, date })
        return { text: `${name} confirmed, received in ${accountName} on ${formatDate(date)}.`, undo: () => api.settleIncome(entry.id, entry.accountId, null) }
      }
      await api.payExpense(entry.id, entry.amount, date, accountId)
      const added = (await api.listRecordedPayments('expense', entry.id)).map((payment) => payment.id)
      return { text: `${name} confirmed, paid from ${accountName} on ${formatDate(date)}.`, undo: () => api.deleteRecordedPayments('expense', added) }
    })
  }

  /**
   * Pays or confirms something from an account or card of the person. `mine` is false for one of the other person in Family,
   * which then moves to this ledger. It throws, so that the form that asked can say why it failed.
   */
  const payFrom = async (item: Payable, source: Source | null) => {
    const { entry, mine } = item
    if (!source) return confirmWaiting(entry)
    const name = entry.notes || entry.type
    const how = entry.table === 'income' ? 'received in' : 'paid from'
    const date = confirmDate(entry, todayIso())
    let undo = () => undoPayFromOwn(entry.id)
    if (mine && entry.table === 'income') {
      await api.settleIncome(entry.id, source.id, { amount: entry.amount, date })
      undo = () => api.settleIncome(entry.id, entry.accountId, null)
    } else if (mine && !source.isCard && !entry.accountId && !entry.cardId) {
      await api.payExpense(entry.id, entry.amount, date, source.id)
      const added = (await api.listRecordedPayments('expense', entry.id)).map((payment) => payment.id)
      undo = () => api.deleteRecordedPayments('expense', added)
    } else await payFromOwn(entry.id, source.id)
    setNotice({ text: `${name} ${how} ${source.name}.${mine ? '' : ' It is now in your ledger.'}`, undo })
    await load()
  }

  const skipWaiting = (entry: WaitingEntry) => {
    void changeStatus(entry.id, async () => {
      const undo = await api.skipEntry(entry.table, entry.id)
      return { text: `${entry.notes || entry.type} skipped for ${monthLabel(`${entry.date.slice(0, 7)}-01`)}.`, undo }
    })
  }

  /** Keeps something from Coming up in that list, and out of To confirm. */
  const putOffPlan = (plan: Planned) => void changeStatus(plan.id, async () => {
    await api.putOffPlanned(plan.id, true)
    return { text: `${plan.note} stays in Coming up.`, undo: () => api.putOffPlanned(plan.id, false) }
  })

  const deletePlan = (plan: Planned) => void changeStatus(plan.id, async () => {
    await api.deletePlanned(plan.id)
    return { text: `${plan.note} deleted from Coming up.`, undo: () => api.savePlanned(plan) }
  })

  const undo = (last: Notice) => void changeStatus('undo', async () => { await last.undo?.(); return null })

  return { statusBusy: statusBusyKey !== '', updateIncomeStatus, stepStatus, payPart, removePart, confirmWaiting, payFrom, changeStatus, skipWaiting, putOffPlan, deletePlan, undo }
}
