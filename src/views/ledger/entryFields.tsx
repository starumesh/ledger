import { useEffect, useRef, useState } from 'react'
import { NEW_INVESTMENT, canonicalType, investmentEntry, paidOn, type EntryDraft, type EntryOption, type FieldKey, type Flow } from '../../domain/ledger'
import { optionGroups } from '../../domain/entryLayout'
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
export type TagChoice = { value: string; names: string[]; onChange: (tag: string) => void }

/** The option above or below another one on screen, which can be in the next group. */
function optionBeside(current: HTMLElement, down: boolean): HTMLElement | undefined {
  const from = current.getBoundingClientRect()
  const away = (node: HTMLElement) => {
    const box = node.getBoundingClientRect()
    return { node, rows: down ? box.top - from.top : from.top - box.top, across: Math.abs(box.left - from.left) }
  }
  const all = [...current.closest('[role=listbox]')!.querySelectorAll<HTMLElement>('[role=option]')]
  return all.map(away).filter((item) => item.rows > 1).sort((left, right) => left.rows - right.rows || left.across - right.across)[0]?.node
}

/**
 * The entry type, to choose from a list or to type. What is typed takes effect once it names a type on the list, and
 * otherwise on leaving the field, so the form below does not change with every letter.
 */
export function KindField({ value, flow, options, tag, onChange }: { value: string; flow: Flow; options: EntryOption[]; /** Left out for an entry that can't have a tag. */ tag?: TagChoice; onChange: (type: string, flow?: Flow) => void }) {
  const [openList, setOpenList] = useState(false)
  const [tagging, setTagging] = useState(false)
  const tagName = tag?.value.trim() ?? ''
  // What is being typed. Null while the field shows the chosen type.
  const [text, setText] = useState<string | null>(null)
  const [active, setActive] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { if (openList) list.current?.scrollIntoView({ block: 'nearest' }) }, [openList])
  useEffect(() => { if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest' }) }, [active])
  const typed = (text ?? '').trim()
  // True once a choice has replaced what was typed, which leaving the field must then not bring back.
  const settled = useRef(false)
  const named = (name: string) => options.find((option) => option.name.toLowerCase() === name.toLowerCase())
  const groups = optionGroups(options.filter((option) => option.name.toLowerCase().includes(typed.toLowerCase())))
  const idOf = (option: EntryOption) => `kind-${option.flow}-${option.name}`.replace(/\s+/g, '-')
  const isChosen = (option: EntryOption) => option.name === value && (option.flow === flow || !flow)
  /** A moment later, because a click puts the cursor somewhere after this. */
  const selectAll = () => requestAnimationFrame(() => input.current?.select())
  const begin = () => {
    if (openList) return
    setTagging(false)
    setActive('')
    setOpenList(true)
    // Typing then replaces the chosen type.
    selectAll()
  }
  const close = () => { setOpenList(false); setText(null); setActive('') }
  const choose = (name: string, picked: Flow | undefined, tapped: boolean) => {
    settled.current = true
    onChange(name, picked)
    close()
    // A tap is done with the field, so a phone can put its keyboard away. From the keyboard, typing goes on and replaces the choice.
    if (tapped) input.current?.blur()
    else selectAll()
  }
  const keepTyped = () => { if (!settled.current && typed && typed !== value) onChange(named(typed)?.name ?? typed) }
  const type = (next: string) => {
    settled.current = false
    setText(next)
    setOpenList(true)
    const match = named(next.trim())
    const word = next.trim().toLowerCase()
    const found = optionGroups(options.filter((option) => option.name.toLowerCase().includes(word))).flatMap((group) => group.options)
    const first = found.find((option) => option.name.toLowerCase().startsWith(word)) ?? found[0]
    setActive(word ? match ? idOf(match) : first ? idOf(first) : 'kind-own' : '')
    if (match && match.name !== value) onChange(match.name)
  }
  return (
    <div className="picker">
      <Field label="Entry type">
        <span className="kind-box">
          <span className="kind-icon"><Icon name={flow === 'income' ? 'income' : kindIcon(value)} size={18} /></span>
          <input
            ref={input}
            role="combobox"
            aria-label="Entry type"
            aria-expanded={openList}
            aria-controls="kind-options"
            aria-autocomplete="list"
            aria-activedescendant={openList && active ? active : undefined}
            autoComplete="off"
            placeholder="Search or type your own"
            value={text ?? value}
            onFocus={begin}
            onClick={begin}
            onChange={(event) => type(event.target.value)}
            onBlur={() => { keepTyped(); close() }}
            onKeyDown={(event) => {
              const current = openList && active ? document.getElementById(active) : null
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                if (!openList) return begin()
                const next = current ? optionBeside(current, event.key === 'ArrowDown') : list.current?.querySelector<HTMLElement>('[aria-selected=true]') ?? list.current?.querySelector<HTMLElement>('[role=option]')
                if (next) setActive(next.id)
              } else if (event.key === 'Enter' && openList) {
                // Chooses, and does not save the form.
                event.preventDefault()
                if (current) current.click()
                else close()
              } else if (event.key === 'Escape' && openList) {
                event.stopPropagation()
                close()
              }
            }}
          />
          {tag && (
            <button type="button" className={`kind-tag${tagName ? ' is-set' : ''}`} aria-expanded={tagging} aria-label={tagName ? `Tag: ${tagName}` : 'Add a tag'} title={tagName ? `Tag: ${tagName}` : 'Add a tag'} onMouseDown={(event) => event.preventDefault()} onClick={() => { keepTyped(); close(); setTagging(!tagging) }}>
              <Icon name="tag" size={18} />{tagName && <span>{tagName}</span>}
            </button>
          )}
        </span>
      </Field>
      {openList && (
        <div className="kind-menu kind-groups" role="listbox" id="kind-options" aria-label="Entry types" ref={list} onMouseDown={(event) => event.preventDefault()}>
          {groups.map((group) => (
            <div key={group.name} role="group" aria-label={group.name}>
              <p aria-hidden="true">{group.name}</p>
              {group.options.map((option) => (
                <button key={idOf(option)} id={idOf(option)} type="button" role="option" tabIndex={-1} aria-selected={isChosen(option)} className={idOf(option) === active ? 'is-active' : undefined} onClick={(event) => choose(option.name, option.flow, event.detail > 0)}>
                  <Icon name={option.flow === 'income' ? 'income' : kindIcon(option.name)} size={18} /><span>{option.name}</span>{isChosen(option) && <Icon name="check" size={16} />}
                </button>
              ))}
            </div>
          ))}
          {typed && !named(typed) && <button id="kind-own" type="button" role="option" tabIndex={-1} aria-selected={false} className={active === 'kind-own' ? 'is-active' : undefined} onClick={(event) => choose(typed, undefined, event.detail > 0)}><Icon name="plus" size={18} /><span>Use “{typed}” as its own type</span></button>}
        </div>
      )}
      {tag && tagging && <div className="kind-tag-field"><NameField id="tag" words={TAG_WORDS} label="Tag" icon="tag" value={tag.value} names={tag.names} onChange={tag.onChange} onDone={() => setTagging(false)} /></div>}
    </div>
  )
}

const PERSON_WORDS = { first: 'No saved names yet. Type one to save it with this entry.', added: 'name' }
const TAG_WORDS = { first: 'Any text, such as Child. You can filter by it in Insights.', added: 'tag' }

/**
 * A name to choose from a list or to type. `id` keeps the lists of two such fields apart.
 * One with `onDone` is opened for a single choice: it takes the cursor at once, and calls that when it can close.
 */
function NameField({ id, label, value, names, words, placeholder, icon = 'person', onChange, onDone }: { id: string; label: string; value: string; names: string[]; words: typeof PERSON_WORDS; placeholder?: string; icon?: IconName; onChange: (name: string) => void; onDone?: () => void }) {
  const [openList, setOpenList] = useState(onDone !== undefined)
  // Every name shows until something is typed, even when the field already holds one.
  const [typed, setTyped] = useState(false)
  const [active, setActive] = useState(-1)
  const query = typed ? value.trim().toLowerCase() : ''
  const shown = names.filter((name) => name.toLowerCase().includes(query)).sort((left, right) => left.localeCompare(right))
  const begin = () => { if (!openList) { setTyped(false); setActive(-1); setOpenList(true) } }
  const choose = (name: string) => { onChange(name); setOpenList(false); onDone?.() }
  const field = (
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
        placeholder={placeholder ?? (names.length ? `Choose or type a ${words.added}` : `Type a ${words.added}`)}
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
  )
  // The icon that opens it already says what it is, so it shows no label of its own.
  return (
    <div className="picker">
      {onDone ? <div className="field">{field}</div> : <Field label={label}>{field}</Field>}
      {openList && (
        <ul className="kind-menu" role="listbox" id={`${id}-options`} onMouseDown={(event) => event.preventDefault()}>
          {shown.map((name, index) => (
            <li key={name}><button type="button" role="option" id={`${id}-option-${index}`} aria-selected={index === active} tabIndex={-1} ref={(node) => { if (index === active) node?.scrollIntoView({ block: 'nearest' }) }} onClick={() => choose(name)}><Icon name={icon} size={18} />{name}</button></li>
          ))}
          {onDone && value.trim() && <li><button type="button" tabIndex={-1} onClick={() => choose('')}><Icon name="close" size={18} />Remove the {words.added}</button></li>}
          {shown.length === 0 && <li className="hint">{names.length === 0 && !value.trim() ? words.first : `“${value.trim()}” will be saved as a new ${words.added}.`}</li>}
        </ul>
      )}
    </div>
  )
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
  return (
    <Field label="Card">
      <select value={draft.card} onChange={(event) => {
        const card = cards.find((item) => item.id === event.target.value)
        // The dates of the bill follow from the day of the purchase, so they wait for it.
        const cycle = card && draft.date ? cardCycle(draft.date, card.billingDay, card.dueDay) : { billDate: '', dueDate: '' }
        onChange({ ...draft, card: event.target.value, bank: card?.bank ?? draft.bank, ...cycle })
      }}>
        <option value="">{cards.length ? 'Choose a card' : 'No cards yet'}</option>
        {cards.filter((card) => card.enabled || card.id === draft.card).map((card) => <option key={card.id} value={card.id}>{withDigits(card)}{card.joint ? ' (shared)' : ''}</option>)}
      </select>
    </Field>
  )
}

/** What to say under the row that a field is in. It gets the full width there, so that two fields side by side stay level. */
export function fieldHint(field: FieldKey, { draft, cards, loans, accounts, usualFor }: { draft: EntryDraft; cards: CardRow[]; loans: LoanRow[]; accounts: Account[]; /** The person or vendor that the category was filled in for, if it was. */ usualFor: string }): string {
  if (field === 'card' && !cards.length) return 'Add a credit card in Settings before recording a card entry.'
  if (field === 'billDate' && cards.some((card) => card.id === draft.card)) return draft.date ? 'Bill and due dates use this card’s saved cycle.' : 'Enter the date, and the bill and due dates are filled in from this card’s saved cycle.'
  if (field === 'loan' && !loans.length) return 'Add a loan in Settings first.'
  if (field === 'category' && usualFor) return `The category is filled in because you last chose it for ${usualFor}.`
  if (field === 'account' && !accounts.some((account) => account.enabled)) return 'Add or enable an account in Settings first.'
  if (field === 'toAccount') return 'Moves money between your accounts. It is not counted as spending or income.'
  if (field === 'status' && draft.status === 'paid') return 'Paid records a cash movement from the selected account.'
  return ''
}

export function DraftField({ field, draft, cards, loans, people, peopleNames, accounts, investments, categories, currency, editing, onChange }: {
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
    set({ date, ...(!card ? {} : date ? cardCycle(date, card.billingDay, card.dueDay) : { billDate: '', dueDate: '' }) })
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
  }}><option value="">{loans.length ? 'Choose a loan' : 'No loans yet'}</option>{loans.map((loan) => <option key={loan.id} value={loan.id}>{withDigits(loan)}</option>)}</select></Field>
  if (field === 'person') {
    const names = [...new Set(peopleNames)]
    const required = canonicalType(draft.type) === 'Receivable'
    return <NameField id="person" words={PERSON_WORDS} label="Person / Vendor" placeholder={required ? undefined : 'Optional'} value={draft.person} names={names} onChange={(person) => set({ person })} />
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
    </Field>
  )
  if (field === 'paymentMethod') return <Field label="Payment method"><input value={draft.paymentMethod} onChange={(event) => set({ paymentMethod: event.target.value })} /></Field>
  if (field === 'account' || field === 'toAccount') return (
    <Field label={field === 'toAccount' ? 'To' : canonicalType(draft.type) === 'Transfer' && !draft.flow ? 'From' : 'Account'}>
      <select value={draft[field]} onChange={(event) => set({ [field]: event.target.value })}>
        <option value="">{accounts.some((account) => account.enabled) ? 'Choose an account' : 'No active accounts'}</option>
        {accounts.filter((account) => account.enabled || account.id === draft[field]).map((account) => <option key={account.id} value={account.id}>{withDigits(account)}{account.joint ? ' (joint)' : ''}{account.enabled ? '' : ' (disabled)'}</option>)}
      </select>
    </Field>
  )
  if (field === 'tenure') return <Field label="Tenure left"><input value={draft.tenure} onChange={(event) => set({ tenure: event.target.value })} /></Field>
  if (field === 'rate') return <Field label="Interest rate"><input value={draft.rate} onChange={(event) => set({ rate: event.target.value })} /></Field>
  return null
}
