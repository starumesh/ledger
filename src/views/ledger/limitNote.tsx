import { useEffect, useState } from 'react'
import { limitNamed, limitState, type LimitStatus } from '../../domain/categories'
import { investmentEntry, resolveType, type EntryDraft } from '../../domain/ledger'
import { formatPaise, parsePaise } from '../../domain/money'
import { monthLabel, todayIso } from '../../lib/format'
import { limitStatus } from '../../services/repository'
import type { EditTarget } from './lines'

/** Says in the entry form when this entry brings its category near or over the limit for its month. It never stops the entry. */
export function LimitNote({ draft, editing, money }: { draft: EntryDraft; editing: EditTarget | null; money: (value: string) => string }) {
  const kind = resolveType(draft.type, draft.flow)
  const spends = ['Expense', 'Other Payment', 'custom', 'Card Expense'].includes(kind) && !investmentEntry(draft.type, draft.flow)
  const month = `${(draft.date || todayIso()).slice(0, 7)}-01`
  const without = editing?.table === 'expense' ? editing.id : null
  const [limits, setLimits] = useState<LimitStatus[]>([])
  useEffect(() => {
    setLimits([])
    if (!spends) return
    let active = true
    limitStatus(month, without).then((next) => active && setLimits(next)).catch((err) => console.warn('The limits could not be read:', err))
    return () => { active = false }
  }, [spends, month, without])

  const limit = spends ? limitNamed(limits, kind === 'Card Expense' ? draft.category : draft.category || draft.type) : undefined
  if (!limit || !/^\d+(\.\d{1,2})?$/.test(draft.amount.trim())) return null
  const spent = limit.spent + parsePaise(draft.amount.trim())
  const state = limitState(spent, limit.limit)
  if (state === 'ok') return null
  const show = (paise: bigint) => money(formatPaise(paise))
  const when = month.slice(0, 7) === todayIso().slice(0, 7) ? 'this month' : monthLabel(month)
  return (
    <p className={`limit-note is-${state}`} role="status">
      {state === 'over' ? `${limit.name} will be ${show(spent - limit.limit)} over its limit of ${show(limit.limit)} for ${when}.` : `${limit.name} will have ${show(limit.limit - spent)} left of its limit of ${show(limit.limit)} for ${when}.`}
    </p>
  )
}
