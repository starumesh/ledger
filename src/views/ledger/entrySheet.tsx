import { Fragment, useEffect, useState } from 'react'
import { AppError, plainError } from '../../services/errors'
import { NEW_INVESTMENT, PRIVATE_TABLES, canHaveTag, defaultStatus, entryOptions, investmentEntry, privateTable, resolveType, validateEntry, visibleFields, type EntryDraft, type FieldKey, type Flow } from '../../domain/ledger'
import { entryRows } from '../../domain/entryLayout'
import { Button, Field, FormError } from '../../components/ui'
import { Icon } from '../../components/icons'
import { investmentKindOf, sameHolding, type Investment } from '../../domain/investments'
import { categoryChoices } from '../../domain/categories'
import { sameName, tagProblem, type Tag } from '../../domain/tags'
import { canBePlanned, type Planned } from '../../domain/comingUp'
import { canRepeat, loanAlreadyRepeating, everyLabel, whereToManage, type Cadence } from '../../domain/recurring'
import { RepeatsField } from '../scheduleFields'
import { formatDate, todayIso } from '../../lib/format'
import * as api from '../../services/repository'
import type { LedgerData } from '../../services/screens'
import type { EditTarget, Line } from './lines'
import { createHolding, holdingsFor } from './holdings'
import { leftToPay, saveDraft } from './saveEntry'
import { DraftField, KindField, OPTIONAL, fieldHint } from './entryFields'
import { LimitNote } from './limitNote'
import { leaveRef } from '../../components/leaving'
import { isPrivateEntry } from '../../services/family'
import { cardMove, movesAtOnce } from '../../domain/joint'
import { sameCardEntry, sameJointEntry } from '../../services/joint'

export type Notice = { text: string; undo?: () => Promise<void> }

/** What the form opens with. `editing` is null for a new entry. `plan` is what a new one comes from in Coming up. */
export type EntryStart = { draft: EntryDraft; editing: EditTarget | null; plan?: Planned }

/** On a phone the end of the form can be out of view, behind its buttons. */
const bringIntoView = (node: HTMLElement | null) => node?.scrollIntoView({ block: 'center' })

/** The form for adding or editing an entry. It starts from `start` once, so it needs a new key to start over. */
export function EntrySheet({ start, data, editedLine, canChoose, currency, money, partner, onStart, onSaved, onClose }: {
  start: EntryStart
  data: Pick<LedgerData, 'categories' | 'accounts' | 'cards' | 'loans' | 'receivables' | 'people' | 'receivableNames' | 'investments' | 'marks' | 'transfers'>
  editedLine: Line | undefined
  canChoose: boolean
  currency: string
  money: (value: string) => string
  /** The name of the person they share with in Family, if any. */
  partner?: string
  /** A save has begun. */
  onStart: () => void
  onSaved: (notice: Notice | null) => void
  onClose: () => void
}) {
  const { categories, accounts, cards, loans, marks, receivables: people } = data
  const { editing, plan } = start
  const [draft, setDraft] = useState(start.draft)
  const [formErrors, setFormErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  /** The other person's entry on a joint account or a shared card that looks the same. Saving once more adds this one too. */
  const [twin, setTwin] = useState<{ of: string; text: string } | null>(null)
  const [repeat, setRepeat] = useState(false)
  const [repeatUntil, setRepeatUntil] = useState('')
  const [repeatEvery, setRepeatEvery] = useState<Cadence>('monthly')
  /** The id a new entry will be saved under. It stays the same when a failed save is tried again. */
  const [newId] = useState(() => crypto.randomUUID())
  /** What a save added before it failed, so that trying again does not add it twice. */
  const [addedNames, setAddedNames] = useState<string[]>([])
  const [newerInvestments, setNewerInvestments] = useState<Investment[] | null>(null)
  /** Null while the database cannot store investments yet. */
  const investments = newerInvestments ?? data.investments
  /** Everyone an entry has been saved with, for choosing from. */
  const peopleNames = [...data.people.map((person) => person.name), ...data.receivableNames, ...addedNames]

  const options = entryOptions(categories).filter((option) => (!plan || canBePlanned(option.name, option.flow)) && (data.transfers !== null || resolveType(option.name, option.flow) !== 'Transfer'))
  const choices = categoryChoices(categories)
  /** The category last used with each person or vendor, which a card purchase starts with. */
  const [usual, setUsual] = useState<Record<string, string>>({})
  const [filledIn, setFilledIn] = useState('')
  useEffect(() => {
    let active = true
    api.personCategories().then((found) => active && setUsual(found)).catch((err) => console.warn('The usual categories could not be read:', err))
    return () => { active = false }
  }, [])
  /** Null until they are known, and while they cannot be stored. The field is left out then, and a save keeps what is there. */
  const [tags, setTags] = useState<Tag[] | null>(null)
  /** The name of the tag the entry was saved with. */
  const [savedTag, setSavedTag] = useState('')
  useEffect(() => {
    let active = true
    const load = async () => {
      const found = await api.listTags()
      const saved = found?.length && editing?.table === 'expense' ? await api.tagOfExpense(editing.id) : null
      if (!active) return
      setSavedTag(found?.find((tag) => tag.id === saved)?.name ?? '')
      setTags(found)
    }
    load().catch((err) => console.warn('The tags could not be read:', err))
    return () => { active = false }
  }, [editing?.id, editing?.table])
  /** The id to save for the tag in the form, which is added first when it is new. Undefined leaves the saved one. */
  const tagToSave = async (): Promise<string | null | undefined> => {
    if (!tags) return undefined
    if (!canHaveTag(draft.type, draft.flow)) return null
    if (draft.tag === undefined) return undefined
    const name = draft.tag.trim()
    if (!name) return null
    const known = tags.find((tag) => sameName(tag.name, name))
    if (known) return known.id
    const added = await api.addTag(name)
    setTags([...tags, added])
    return added.id
  }
  /** Whether the person chose the date. Until then it follows the type. */
  const [dated, setDated] = useState(editing !== null || plan !== undefined)
  const change = (next: EntryDraft) => {
    if (next.date !== draft.date) setDated(true)
    // A category the person chose themselves stays.
    if (next.person === draft.person || resolveType(next.type, next.flow) !== 'Card Expense' || (draft.category && draft.category !== filledIn)) return setDraft(next)
    const category = usual[next.person.trim().toLowerCase()] ?? ''
    setFilledIn(category)
    setDraft({ ...next, category })
  }
  const usualFor = filledIn && draft.category === filledIn ? draft.person.trim() : ''
  /** A type picked from the list brings its flow. A typed one takes the flow of the option it names, if any. */
  const chooseType = (type: string, picked?: Flow) => {
    const flow = picked ?? options.find((option) => option.name.toLowerCase() === type.trim().toLowerCase())?.flow ?? (editing ? draft.flow : '')
    const sameKind = resolveType(type, flow) === resolveType(draft.type, draft.flow)
    // An entry can carry a category that differs from its type. Picking another type replaces it.
    const onCard = resolveType(type, flow) === 'Card Expense'
    const wasOnCard = resolveType(draft.type, draft.flow) === 'Card Expense'
    // A card purchase keeps what it was for as its category. That is not the category of any other type.
    const category = onCard && !wasOnCard && choices.includes(draft.type) ? draft.category || draft.type
      : wasOnCard !== onCard || (picked !== undefined && type !== draft.type) ? '' : draft.category
    // The holding is kept only while the entry is still about the same kind of investment.
    const keepsHolding = type === draft.type || (investmentEntry(type, flow) !== null && investmentEntry(type, flow) === investmentEntry(draft.type, draft.flow) && investmentKindOf(type) === investmentKindOf(draft.type))
    const own = holdingsFor(investments ?? [], type).own
    const holding = keepsHolding ? draft.investment : !editing && investmentEntry(type, flow) === 'paid-in' && own.length === 1 ? own[0].id : ''
    // A purchase is often added days later, and its date decides the bill it is on, so today is not filled in for it.
    const dates = dated || onCard === wasOnCard ? {} : onCard ? { date: '', billDate: '', dueDate: '' } : { date: start.draft.date || todayIso(), billDate: '', dueDate: '' }
    setDraft({ ...draft, ...dates, type, flow, category, investment: holding, investmentName: keepsHolding ? draft.investmentName : '', investmentIncluded: keepsHolding ? draft.investmentIncluded : '', status: sameKind ? draft.status : defaultStatus(type, flow) })
  }

  const fields = visibleFields(draft.type, draft.status, draft.flow).filter((field) => (field !== 'investment' || investments !== null) && (field !== 'actualDate' || draft.status !== 'paid' || leftToPay(draft, editing) > 0n))
  const repeatable = !plan && marks !== null && canRepeat(draft.type, draft.flow) && !editedLine?.recurring
  const repeatingLoan = repeat && repeatEvery === 'monthly' ? loanAlreadyRepeating(loans, draft) : undefined
  /** Null until it is known, and while it cannot be stored. */
  const [wasPrivate, setWasPrivate] = useState<boolean | null>(null)
  const table = privateTable(draft.type, draft.flow)
  /** Read from the entry as it was saved, also when it is being changed into another kind, which is saved as a new entry. */
  const savedTable = editing ? PRIVATE_TABLES[editing.table] : table
  const savedId = editing?.id ?? newId
  useEffect(() => {
    setWasPrivate(null)
    if (!savedTable || (!partner && !editing)) return
    let active = true
    isPrivateEntry(savedTable, savedId).then((value) => active && setWasPrivate(value)).catch((err) => console.warn('Whether an entry is private could not be read:', err))
    return () => { active = false }
  }, [partner, savedTable, savedId])
  const becomesAnother = editing !== null && savedTable !== null && table !== null && savedTable !== table
  const canBePrivate = Boolean(partner) && wasPrivate !== null && table !== null
  const extraFields = fields.filter((field) => OPTIONAL.has(field))
  const jointAccount = accounts.find((account) => account.id === draft.account)?.joint
  const jointCard = draft.card !== '' && fields.includes('card') ? cards.find((card) => card.id === draft.card)?.joint : undefined
  /** What the other person may have added too. */
  const movesOf = (entry: EntryDraft) => ({ account: movesAtOnce(entry, todayIso()), card: cardMove(entry, todayIso()) })
  /** Goes away once the amount, date, account or card is changed. */
  const asked = twin !== null && twin.of === JSON.stringify(movesOf(draft))
  const title = editing ? 'Edit entry' : plan ? 'Add to ledger' : 'Add entry'
  const rows = entryRows(fields.filter((field) => !OPTIONAL.has(field)))

  const fieldOf = (field: FieldKey) => <DraftField field={field} draft={draft} cards={cards} loans={loans} people={people} peopleNames={peopleNames} accounts={accounts} investments={investments ?? []} categories={choices} currency={currency} editing={editing} onChange={change} />

  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
      <div className="sheet entry-sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>{title}</h2><p>{editing ? 'Update the linked record, amount, or dates.' : plan ? 'Fill in what is left. It then moves out of Coming up.' : 'Choose a type to see the relevant fields.'}</p></div><button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
        <form className="entry-form" onSubmit={async (event) => {
          event.preventDefault()
          const errors = validateEntry(draft)
          if (tags && draft.tag?.trim() && canHaveTag(draft.type, draft.flow) && tagProblem(draft.tag)) errors.push(tagProblem(draft.tag))
          if (!draft.date && (plan || (!editing && resolveType(draft.type, draft.flow) === 'Card Expense'))) errors.push('Choose the date.')
          if (draft.status === 'paid' && fields.includes('actualDate') && draft.actualDate > todayIso()) errors.push('The paid date cannot be in the future.')
          if (editing?.table === 'expense' && start.draft.status !== 'paid' && Number(draft.amount) < Number(editing.amountPaid)) errors.push(`You have already paid ${money(editing.amountPaid)} of this, so the amount cannot be less.`)
          const repeats = repeat && repeatable
          if (repeats && repeatUntil && repeatUntil < (draft.dueDate || draft.date)) errors.push('Choose an end date after the date of this entry.')
          setFormErrors(errors)
          if (errors.length || busy) return
          setBusy(true)
          onStart()
          try {
            const moves = movesOf(draft)
            const of = JSON.stringify(moves)
            const onCard = moves.card && cards.find((card) => card.id === moves.card!.card)?.joint ? moves.card : null
            const onAccount = moves.account && accounts.find((account) => account.id === moves.account!.account)?.joint ? moves.account : null
            if (!editing && twin?.of !== of && (onCard || onAccount)) {
              // The entry can still be saved when this cannot be looked up.
              const same = await (async () => (onCard && await sameCardEntry(onCard.card, onCard.amount, onCard.on, onCard.payment)) || (onAccount && await sameJointEntry(onAccount.account, onAccount.amount, onAccount.on, onAccount.income)))()
                .catch((err) => { console.warn('Looking for the same entry failed:', err); return null })
              if (same) return setTwin({ of, text: `${same.by} already added ${money(same.amount)} on ${formatDate(same.on)}. Add it again?` })
            }
            const personName = draft.person.trim()
            const personExists = peopleNames.some((name) => name.toLowerCase() === personName.toLowerCase())
            if (personName && !personExists) {
              await api.savePerson({ name: personName })
              setAddedNames([...addedNames, personName])
            }
            if (becomesAnother && partner && wasPrivate === null) throw new AppError('Whether this entry is private could not be read. Close it and try again.')
            // The new entry would otherwise start out shared.
            let saved = becomesAnother && wasPrivate && draft.keepPrivate === undefined ? { ...draft, keepPrivate: true } : draft
            if (draft.investment === NEW_INVESTMENT) {
              const same = sameHolding(investments ?? [], investmentKindOf(draft.type) ?? 'other', draft.investmentName)
              if (same) throw new AppError(`You already have ${same.name} in Investments. Choose it from the list instead of adding it again.`)
              const id = await createHolding(draft)
              // A retry after a failed save must use this holding, not add another.
              saved = { ...saved, investment: id, investmentName: '' }
              setDraft(saved)
              setNewerInvestments(await api.listInvestments())
            }
            api.takeSaveNote()
            const entry = await saveDraft(saved, categories, accounts, cards, loans, people, editing, investments, newId, plan, await tagToSave())
            let note = api.takeSaveNote()
            if (repeats && entry && 'table' in entry) {
              // The entry is already saved, so a failure here must not send the person back to save it twice.
              try {
                await api.repeatEntry(entry.table, entry.id, repeatEvery, repeatUntil)
                note ||= `${saved.notes.trim() || saved.type.trim()} will be added ${everyLabel(repeatEvery).toLowerCase()} for you to confirm.`
              } catch (err) {
                console.error('Repeating an entry failed', err)
                note = 'The entry was saved, but it was not set to repeat. Edit it to try again.'
              }
            }
            if (plan && entry && 'id' in entry) return onSaved({ text: `${plan.note} added to your ledger.`, undo: () => api.returnPlanned(plan, entry.id) })
            onSaved(entry && 'undo' in entry ? entry : note ? { text: note } : null)
          } catch (err) {
            const message = plainError(err, 'Could not save the entry.')
            setFormErrors([message])
          } finally {
            setBusy(false)
          }
        }}>
          <FormError errors={formErrors} />
          <div className="entry-field entry-field-type"><KindField value={draft.type} flow={draft.flow} options={options} tag={tags && canHaveTag(draft.type, draft.flow) ? { value: draft.tag ?? savedTag, names: tags.map((tag) => tag.name), onChange: (tag) => setDraft({ ...draft, tag }) } : undefined} onChange={chooseType} /></div>
          <div className="entry-rows">
            {rows.map((row) => {
              const hints = [...new Set(row.map((field) => fieldHint(field, { draft, cards, loans, accounts, usualFor })).filter(Boolean))]
              return (
                <Fragment key={row[0]}>
                  {row.map((field) => <div key={field} className={`entry-field entry-field-${field}${row.length === 1 ? ' is-wide' : ''}`}>{fieldOf(field)}</div>)}
                  {hints.map((hint) => <p key={hint} className="hint">{hint}</p>)}
                </Fragment>
              )
            })}
          </div>
          {editing && extraFields.length > 0 && (
            <details className="entry-details">
              <summary>Additional details</summary>
              <div className="entry-rows">{extraFields.map((field) => <div key={field} className="entry-field">{fieldOf(field)}</div>)}</div>
            </details>
          )}
          <LimitNote draft={draft} editing={editing} money={money} />
          {(repeatable || canBePrivate) && <div className="entry-options">
          {repeatable && <div>
            <label className="manual-opening-toggle"><input type="checkbox" checked={repeat} onChange={(event) => setRepeat(event.target.checked)} />Repeat this entry</label>
            {repeat && <div className="entry-rows">
              {canChoose && <div className="entry-field"><RepeatsField value={repeatEvery} onChange={setRepeatEvery} /></div>}
              <div className="entry-field"><Field label="End date (optional)"><input type="date" value={repeatUntil} onChange={(event) => setRepeatUntil(event.target.value)} /></Field></div>
            </div>}
            {repeat && <p className="hint">{repeatingLoan
              ? `${repeatingLoan.name} already shows its EMI of ${money(repeatingLoan.emiAmount)} every month. If this is the same payment, do not repeat it, or it will count twice.`
              : `A new entry is added ${everyLabel(repeatEvery).toLowerCase()} from its date for you to confirm, up to the end date if you set one.${fields.includes('account') && !draft.account ? ' You choose the account each time, because none is chosen here.' : ''}`}</p>}
          </div>}
          {canBePrivate && <div>
            <label className="manual-opening-toggle"><input type="checkbox" checked={draft.keepPrivate ?? wasPrivate} onChange={(event) => setDraft({ ...draft, keepPrivate: event.target.checked })} />Keep private from {partner}</label>
            {(draft.keepPrivate ?? wasPrivate) && <p className="hint">{jointAccount || jointCard ? `This ${jointCard ? 'card is shared' : 'account is joint'}, so ${partner} still sees the amount, marked “Private”.` : <>{partner} does not see this entry{repeat ? ' or its repeats' : ''} in Family. A balance or card bill that you share still counts it.</>}</p>}
          </div>}
          </div>}
          {editedLine?.recurring && <p className="hint">This entry repeats by itself. Changes here are for this one only{tags && !editedLine.positive ? ', except the tag, which its later entries get too' : ''}. To change all of them, go to {editedLine.cardEmi ? 'Card EMIs in Settings' : whereToManage({ kind: editedLine.positive ? 'income' : 'expense', name: editedLine.type, investmentId: draft.investment || null })}.</p>}
          {asked && <p ref={bringIntoView} className="limit-note is-near" role="alert">{twin.text}</p>}
          <div className="entry-sheet-actions"><Button type="button" tone="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save changes' : asked ? 'Add it again' : title}</Button></div>
        </form>
      </div>
    </div>
  )
}
