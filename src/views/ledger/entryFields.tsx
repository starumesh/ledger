import { useRef, useState } from 'react'
import { NEW_INVESTMENT, canonicalType, investmentEntry, paidOn, type EntryDraft, type EntryOption, type FieldKey, type Flow } from '../../domain/ledger'
import { withDigits } from '../../domain/lastFour'
import { cardCycle } from '../../domain/cardPurchase'
import { Field } from '../../components/ui'
import { Icon, kindIcon, type IconName } from '../../components/icons'
import { INVESTMENT_KINDS, WITHDRAWAL_ENTRY, investmentKindOf, type Investment } from '../../domain/investments'
import { formatDate, todayIso } from '../../lib/format'
import type { Account, CardRow, LoanRow, ReceivableRow } from '../../services/repository'
import { holdingsFor, holdingDay, alreadyIncluded } from './holdings'
import type { EditTarget } from './lines'

export const OPTIONAL = new Set<FieldKey>(['bank', 'statementRef', 'paymentMethod', 'tenure', 'rate', 'loanType'])
export const ENTRY_FIELD_ORDER: FieldKey[] = ['amount', 'notes', 'investment', 'card', 'loan', 'account', 'toAccount', 'person', 'category', 'receivable', 'date', 'billDate', 'dueDate', 'status', 'source', 'actualDate', 'description']

export type TagChoice = { value: string; names: string[]; onChange: (tag: string) => void }

export function KindField({ value, flow, options, tag, onChange }: { value: string; flow: Flow; options: EntryOption[]; /** Left out for an entry that can't have a tag. */ tag?: TagChoice; onChange: (type: string, flow?: Flow) => void }) {
  const [openList, setOpenList] = useState(false)
  const [tagging, setTagging] = useState(false)
  const tagName = tag?.value.trim() ?? ''
  // What is being typed. Null while the field shows the chosen type.
  const [text, setText] = useState<string | null>(null)
  const chosen = useRef({ name: value, flow })
  const query = (text ?? '').trim().toLowerCase()
  const closing = useRef(0)
  const begin = () => {
    window.clearTimeout(closing.current)
    setOpenList(true)
    if (text !== null) return
    chosen.current = { name: value, flow }
    setText('')
  }
  const shown = options.filter((option) => !query || option.name.toLowerCase().includes(query))
  return (
    <>
      <Field label="Entry type">
        <span className={`kind-input${tag ? ' can-tag' : ''}${tagName ? ' tagged' : ''}`}>
          <input
            role="combobox"
            aria-label="Entry type"
            aria-expanded={openList}
            aria-autocomplete="list"
            placeholder="Rent, Electricity, Salary…"
            value={text ?? value}
            onFocus={begin}
            onClick={begin}
            onChange={(event) => { setText(event.target.value); setOpenList(true); if (event.target.value.trim()) onChange(event.target.value); else onChange(chosen.current.name, chosen.current.flow) }}
            onBlur={() => { setText(null); closing.current = window.setTimeout(() => setOpenList(false), 150) }}
          />
          {tag && (
            <button type="button" className="kind-tag" aria-expanded={tagging} aria-label={tagName ? `Tag: ${tagName}` : 'Add a tag'} title={tagName ? `Tag: ${tagName}` : 'Add a tag'} onMouseDown={(event) => event.preventDefault()} onClick={() => { setOpenList(false); setTagging(!tagging) }}>
              <Icon name="tag" size={18} />{tagName && <span>{tagName}</span>}
            </button>
          )}
        </span>
        {openList && (
          <ul className="kind-menu" role="listbox">
            {shown.map((option) => (
              <li key={`${option.flow}-${option.name}`}>
                <button type="button" role="option" onMouseDown={(event) => event.preventDefault()} onClick={() => { onChange(option.name, option.flow); setText(null); setOpenList(false) }}><Icon name={option.flow === 'income' ? 'income' : kindIcon(option.name)} size={18} />{option.name}{option.flow === 'income' && <span className="kind-flow">Income</span>}</button>
              </li>
            ))}
            {shown.length === 0 && <li className="hint">Use “{(text ?? value).trim()}” as its own kind.</li>}
          </ul>
        )}
      </Field>
      {tag && tagging && <div className="kind-tag-field"><NameField id="tag" words={TAG_WORDS} label="Tag" icon="tag" value={tag.value} names={tag.names} onChange={tag.onChange} onDone={() => setTagging(false)} /></div>}
    </>
  )
}

const PERSON_WORDS = { first: 'No saved names yet. Type one to save it with this entry.', added: 'name', hint: 'Choose an existing person or vendor, or type a new name; new names are saved when you add the entry.' }
const TAG_WORDS = { first: 'Any text, such as Child. You can filter by it in Insights.', added: 'tag', hint: '' }

/**
 * A name to choose from a list or to type. `id` keeps the lists of two such fields apart.
 * One with `onDone` is opened for a single choice: it takes the cursor at once, and calls that when it can close.
 */
function NameField({ id, label, value, names, words, icon = 'person', onChange, onDone }: { id: string; label: string; value: string; names: string[]; words: typeof PERSON_WORDS; icon?: IconName; onChange: (name: string) => void; onDone?: () => void }) {
  const [openList, setOpenList] = useState(onDone !== undefined)
  // Every name shows until something is typed, even when the field already holds one.
  const [typed, setTyped] = useState(false)
  const [active, setActive] = useState(-1)
  const query = typed ? value.trim().toLowerCase() : ''
  const shown = names.filter((name) => name.toLowerCase().includes(query)).sort((left, right) => left.localeCompare(right))
  const begin = () => { if (!openList) { setTyped(false); setActive(-1); setOpenList(true) } }
  const choose = (name: string) => { onChange(name); setOpenList(false); onDone?.() }
  const field = (
    <>
      <input
        role="combobox"
        aria-label={onDone && label}
        aria-expanded={openList}
        aria-controls={`${id}-options`}
        aria-autocomplete="list"
        aria-activedescendant={openList && shown[active] ? `${id}-option-${active}` : undefined}
        autoComplete="off"
        autoFocus={onDone !== undefined}
        value={value}
        placeholder={names.length ? `Choose or type a ${words.added}` : `Type a ${words.added}`}
        onFocus={begin}
        onClick={begin}
        onChange={(event) => { onChange(event.target.value); setTyped(true); setActive(-1); setOpenList(true) }}
        onBlur={() => { setOpenList(false); onDone?.() }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (!openList) return begin()
            if (shown.length) setActive((current) => event.key === 'ArrowDown' ? (current + 1) % shown.length : (current <= 0 ? shown.length : current) - 1)
          } else if (event.key === 'Enter' && openList && shown[active]) {
            event.preventDefault()
            choose(shown[active])
          } else if (onDone && (event.key === 'Enter' || event.key === 'Escape')) {
            // Neither saves nor closes the whole form.
            event.preventDefault()
            event.stopPropagation()
            onDone()
          }
        }}
      />
      {openList && (
        <ul className="kind-menu" role="listbox" id={`${id}-options`} onMouseDown={(event) => event.preventDefault()}>
          {shown.map((name, index) => (
            <li key={name}><button type="button" role="option" id={`${id}-option-${index}`} aria-selected={index === active} tabIndex={-1} ref={(node) => { if (index === active) node?.scrollIntoView({ block: 'nearest' }) }} onClick={() => choose(name)}><Icon name={icon} size={18} />{name}</button></li>
          ))}
          {onDone && value.trim() && <li><button type="button" tabIndex={-1} onClick={() => choose('')}><Icon name="close" size={18} />Remove the {words.added}</button></li>}
          {shown.length === 0 && <li className="hint">{names.length === 0 && !value.trim() ? words.first : `“${value.trim()}” will be saved as a new ${words.added}.`}</li>}
        </ul>
      )}
      {words.hint && <p className="hint">{words.hint}</p>}
    </>
  )
  // The icon that opens it already says what it is, so it shows no label of its own.
  return onDone ? <div className="field">{field}</div> : <Field label={label}>{field}</Field>
}

function HoldingField({ draft, investments, editing, onChange }: { draft: EntryDraft; investments: Investment[]; editing: boolean; onChange: (next: EntryDraft) => void }) {
  const paysIn = investmentEntry(draft.type, draft.flow) === 'paid-in'
  const { own, rest } = holdingsFor(investments, draft.type)
  const chosen = investments.find((investment) => investment.id === draft.investment)
  const listed = [...own, ...rest]
  const label = INVESTMENT_KINDS.find((kind) => kind.id === investmentKindOf(draft.type))?.label
  const option = (investment: Investment) => <option key={investment.id} value={investment.id}>{investment.name}</option>
  const withdraws = draft.type.trim().toLowerCase() === WITHDRAWAL_ENTRY.toLowerCase()
  const day = holdingDay(draft)
  const included = alreadyIncluded(draft, chosen)
  // Figures always include everything before their date, so there is only something to ask from that date on.
  const asks = chosen && (paysIn || withdraws) && (day >= chosen.valuedOn || included)
  const hint = !chosen
    ? draft.investment === NEW_INVESTMENT ? 'It is added to Investments when you save, starting with this amount. Fill in its other details there.' : 'Without one, this entry shows on the Investments screen but does not change your Wealth.'
    : !paysIn && !withdraws ? `Shows as a return from ${chosen.name}. Its value does not change.`
    : asks && included ? `The value of ${chosen.name} stays as it is, so nothing is counted twice. The money still ${paysIn ? 'leaves' : 'enters'} your account.`
    : !editing && !asks ? `The figures for ${chosen.name} were entered as on ${formatDate(chosen.valuedOn)}, so an entry for this date is taken as already in them.`
    : paysIn ? `Adds to ${chosen.name} once the entry is paid.` : `Comes off the value of ${chosen.name} once the entry is received.`
  return (
    <>
      <Field label="Investment (optional)">
        <select value={draft.investment} onChange={(event) => onChange({ ...draft, investment: event.target.value, investmentIncluded: '' })}>
          <option value="">Not linked</option>
          {own.length > 0 && rest.length > 0
            ? <><optgroup label={label}>{own.map(option)}</optgroup><optgroup label="Other investments you hold">{rest.map(option)}</optgroup></>
            : listed.map(option)}
          {chosen && !listed.includes(chosen) && option(chosen)}
          {paysIn && <option value={NEW_INVESTMENT}>Add a new investment…</option>}
        </select>
      </Field>
      {draft.investment === NEW_INVESTMENT && <div className="holding-name"><Field label="Name of the new investment"><input value={draft.investmentName} onChange={(event) => onChange({ ...draft, investmentName: event.target.value })} /></Field></div>}
      {asks && <div className="holding-name"><Field label={withdraws ? `Have you already taken this off ${chosen.name}?` : `Have you already added this money to ${chosen.name}?`}>
        <select value={included ? 'yes' : 'no'} onChange={(event) => onChange({ ...draft, investmentIncluded: event.target.value as 'yes' | 'no' })}>
          <option value="no">{withdraws ? 'No, take it off its value' : 'No, add it to its value'}</option>
          <option value="yes">Yes, its value is already up to date</option>
        </select>
      </Field></div>}
      <p className="hint">{hint}</p>
    </>
  )
}

function CardField({ draft, cards, onChange }: {
  draft: EntryDraft
  cards: CardRow[]
  onChange: (next: EntryDraft) => void
}) {
  const selected = cards.find((card) => card.id === draft.card)
  return (
    <Field label="Card">
      <select value={draft.card} onChange={(event) => {
        const card = cards.find((item) => item.id === event.target.value)
        const cycle = card ? cardCycle(draft.date || todayIso(), card.billingDay, card.dueDay) : { billDate: '', dueDate: '' }
        onChange({ ...draft, card: event.target.value, bank: card?.bank ?? draft.bank, ...cycle })
      }}>
        <option value="">{cards.length ? 'Choose a card' : 'No cards yet'}</option>
        {cards.map((card) => <option key={card.id} value={card.id}>{withDigits(card)}</option>)}
      </select>
      {!cards.length && <p className="hint">Add a credit card in Settings before recording a card entry.</p>}
      {selected && <p className="hint">Bill and due dates use this card’s saved cycle.</p>}
    </Field>
  )
}

export function DraftField({ field, draft, cards, loans, people, peopleNames, accounts, investments, categories, usualFor, currency, editing, onChange }: {
  field: FieldKey
  draft: EntryDraft
  cards: CardRow[]
  loans: LoanRow[]
  people: ReceivableRow[]
  peopleNames: string[]
  accounts: Account[]
  investments: Investment[]
  /** The names a card purchase can be sorted under. */
  categories: string[]
  /** The person or vendor that the category was filled in for, if it was. */
  usualFor: string
  currency: string
  editing: EditTarget | null
  onChange: (next: EntryDraft) => void
}) {
  const set = (patch: Partial<EntryDraft>) => onChange({ ...draft, ...patch })
  if (field === 'description') return <Field label="Description"><input value={draft.description} onChange={(event) => set({ description: event.target.value })} /></Field>
  if (field === 'amount') return <Field label="Amount"><div className="amount-input"><i aria-hidden="true">{currency === 'INR' ? '₹' : currency}</i><input inputMode="decimal" placeholder="0.00" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} /></div></Field>
  if (field === 'date') return <Field label="Date"><input type="date" value={draft.date} onChange={(event) => {
    const date = event.target.value
    const card = canonicalType(draft.type) === 'Card Expense' ? cards.find((item) => item.id === draft.card) : undefined
    set({ date, ...(card ? cardCycle(date, card.billingDay, card.dueDay) : {}) })
  }} /></Field>
  if (field === 'dueDate') return <Field label="Due date"><input type="date" value={draft.dueDate} onChange={(event) => set({ dueDate: event.target.value })} /></Field>
  if (field === 'billDate') return <Field label="Bill date"><input type="date" value={draft.billDate} onChange={(event) => set({ billDate: event.target.value })} /></Field>
  if (field === 'status') return (
    <Field label="Status">
      <select value={draft.status} onChange={(event) => set({ status: event.target.value })}>
        {['pending', 'paid', 'partial', 'expected', 'received', 'overdue', 'delayed'].filter((status) => status !== 'partial' || draft.status === 'partial').map((status) => <option key={status} value={status}>{status[0].toUpperCase() + status.slice(1)}</option>)}
      </select>
    </Field>
  )
  if (field === 'card' && editing?.table === 'card-payment') return <Field label="Card"><input value={withDigits(cards.find((card) => card.id === draft.card) ?? { name: '' })} readOnly /></Field>
  if (field === 'card') return <CardField draft={draft} cards={cards} onChange={onChange} />
  if (field === 'loan') return <Field label="Loan"><select value={draft.loan} onChange={(event) => {
    const loan = loans.find((item) => item.id === event.target.value)
    const from = accounts.find((account) => account.enabled && account.id === loan?.accountId)
    set({ loan: event.target.value, amount: draft.amount || (loan?.emiAmount ?? ''), account: from?.id ?? draft.account })
  }}><option value="">{loans.length ? 'Choose a loan' : 'No loans yet'}</option>{loans.map((loan) => <option key={loan.id} value={loan.id}>{withDigits(loan)}</option>)}</select>{!loans.length && <p className="hint">Add a loan in Settings first.</p>}</Field>
  if (field === 'person') {
    const names = [...new Set(peopleNames)]
    const required = canonicalType(draft.type) === 'Receivable'
    return <NameField id="person" words={PERSON_WORDS} label={required ? 'Person / Vendor' : 'Person / Vendor (optional)'} value={draft.person} names={names} onChange={(person) => set({ person })} />
  }
  if (field === 'receivable') return (
    <Field label="Receivable">
      <select value={draft.receivable} onChange={(event) => set({ receivable: event.target.value })}>
        <option value="">Choose</option>
        {people.map((person) => <option key={person.id} value={person.id}>{person.personName}</option>)}
      </select>
    </Field>
  )
  if (field === 'investment') return <HoldingField draft={draft} investments={investments} editing={editing !== null} onChange={onChange} />
  if (field === 'source') return <Field label="Source"><input value={draft.source} onChange={(event) => set({ source: event.target.value })} /></Field>
  if (field === 'actualDate' && draft.status === 'paid') return <Field label="Paid on"><input type="date" max={todayIso()} value={paidOn(draft, !editing, todayIso())} onChange={(event) => set({ actualDate: event.target.value })} /></Field>
  if (field === 'actualDate') return <Field label="Received on"><input type="date" value={draft.actualDate} onChange={(event) => set({ actualDate: event.target.value })} /></Field>
  if (field === 'lender') return <Field label="Lender"><input value={draft.lender} onChange={(event) => set({ lender: event.target.value })} /></Field>
  if (field === 'loanType') return <Field label="Loan type"><input value={draft.loanType} onChange={(event) => set({ loanType: event.target.value })} /></Field>
  if (field === 'bank') return <Field label="Bank"><input value={draft.bank} onChange={(event) => set({ bank: event.target.value })} /></Field>
  if (field === 'notes') return <Field label="What’s this for? (optional)"><input value={draft.notes} onChange={(event) => set({ notes: event.target.value })} /></Field>
  if (field === 'statementRef') return <Field label="Statement reference"><input value={draft.statementRef} onChange={(event) => set({ statementRef: event.target.value })} /></Field>
  if (field === 'category') return (
    <Field label="Category (optional)">
      <select value={draft.category} onChange={(event) => set({ category: event.target.value })}>
        <option value="">No category</option>
        {draft.category && !categories.includes(draft.category) && <option value={draft.category}>{draft.category}</option>}
        {categories.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
      {usualFor && <p className="hint">Filled in because you last chose it for {usualFor}.</p>}
    </Field>
  )
  if (field === 'paymentMethod') return <Field label="Payment method"><input value={draft.paymentMethod} onChange={(event) => set({ paymentMethod: event.target.value })} /></Field>
  if (field === 'account' || field === 'toAccount') return (
    <Field label={field === 'toAccount' ? 'To' : canonicalType(draft.type) === 'Transfer' && !draft.flow ? 'From' : 'Account'}>
      <select value={draft[field]} onChange={(event) => set({ [field]: event.target.value })}>
        <option value="">{accounts.some((account) => account.enabled) ? 'Choose an account' : 'No active accounts'}</option>
        {accounts.filter((account) => account.enabled || account.id === draft[field]).map((account) => <option key={account.id} value={account.id}>{withDigits(account)}{account.joint ? ' (joint)' : ''}{account.enabled ? '' : ' (disabled)'}</option>)}
      </select>
      {field === 'toAccount' && <p className="hint">Moves money between your accounts. It is not counted as spending or income.</p>}
      {!accounts.some((account) => account.enabled) && <p className="hint">Add or enable an account in Settings first.</p>}
    </Field>
  )
  if (field === 'tenure') return <Field label="Tenure left"><input value={draft.tenure} onChange={(event) => set({ tenure: event.target.value })} /></Field>
  if (field === 'rate') return <Field label="Interest rate"><input value={draft.rate} onChange={(event) => set({ rate: event.target.value })} /></Field>
  return null
}
