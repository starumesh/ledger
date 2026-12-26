import { AppError } from '../../services/errors'
import { investmentEntry, type EntryDraft } from '../../domain/ledger'
import { investmentKindOf, likelyIncluded, type Investment } from '../../domain/investments'
import { todayIso } from '../../lib/format'
import * as api from '../../services/repository'

/** The holdings an entry can belong to: those of its own kind, then the rest. */
export function holdingsFor(investments: Investment[], type: string): { own: Investment[]; rest: Investment[] } {
  const active = investments.filter((investment) => investment.enabled)
  const kind = investmentKindOf(type)
  return { own: active.filter((investment) => investment.kind === kind), rest: active.filter((investment) => investment.kind !== kind) }
}

/** Adds the holding named in the entry form. It starts empty, so that the entry itself is what fills it. */
export function createHolding(draft: EntryDraft): Promise<string> {
  const date = draft.date && draft.date < todayIso() ? draft.date : todayIso()
  const dayBefore = new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  return api.saveInvestment({
    kind: investmentKindOf(draft.type) ?? 'other', section: '', name: draft.investmentName, institution: '', invested: '0.00', currentValue: null, valuedOn: dayBefore,
    units: '', annualRate: '', monthlyAmount: '', startedOn: draft.date, maturesOn: '', maturityAmount: '', notes: '', enabled: true,
  }).catch((err: unknown) => {
    console.error('Adding an investment failed', err)
    throw new AppError('The new investment could not be saved. Please try again.')
  })
}

/** The day the money moves, as the holding's figures will judge it. */
export const holdingDay = (draft: EntryDraft) => (investmentEntry(draft.type, draft.flow) === 'return' && draft.actualDate) || draft.date || draft.dueDate || todayIso()

/** The person's answer to whether the holding already has this money, or the likeliest one until they give it. */
export function alreadyIncluded(draft: EntryDraft, holding: Investment | undefined): boolean {
  if (!holding) return false
  if (draft.investmentIncluded) return draft.investmentIncluded === 'yes'
  return likelyIncluded(holding, { day: holdingDay(draft), amount: draft.amount, paysIn: investmentEntry(draft.type, draft.flow) === 'paid-in' })
}
