import { useEffect, useRef, useState } from 'react'
import { Button } from '../components/ui'
import { Icon } from '../components/icons'
import { GUIDE, GUIDE_CHECKED, GUIDE_GROUPS, guidePage, isCurrent, matchPot, type GuideFact, type GuideId, type Match } from '../domain/guide'
import { formatPaise } from '../domain/money'
import { potFigures, potPace, type Pot, type PotHolding } from '../domain/pots'
import { formatDate, todayIso } from '../lib/format'
import type { PotData } from '../services/potData'
import { leaveRef } from '../components/leaving'

/** What the guide opens with: every type, one type, or the types that fit a pot. */
export type GuideStart = { view: 'list' } | { view: 'page'; id: GuideId } | { view: 'fit'; pot: Pot }

const NOTE = 'General information, not a recommendation or financial advice.'

function Choice({ question, value, onChange }: { question: string; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <fieldset className="guide-choice"><legend>{question}</legend>
      <div>{[false, true].map((answer) => <button key={String(answer)} type="button" aria-pressed={value === answer} onClick={() => onChange(answer)}>{answer ? 'Yes' : 'No'}</button>)}</div>
    </fieldset>
  )
}

function Fact({ fact, today }: { fact: GuideFact; today: string }) {
  return <div><dt>{fact.label}</dt><dd>{isCurrent(fact, today) ? fact.text : 'This may have changed. Check the official page below.'}</dd></div>
}

function Page({ id, today }: { id: GuideId; today: string }) {
  const page = guidePage(id)
  return <>
    <dl className="guide-facts">{page.facts.map((fact) => <Fact key={fact.label} fact={fact} today={today} />)}</dl>
    <section className="guide-checks"><h3>Check before you choose</h3><ol>{page.checks.map((check) => <li key={check}>{check}</li>)}</ol></section>
    <dl className="guide-facts"><div><dt>Suits</dt><dd>{page.suits}</dd></div><div><dt>Does not suit</dt><dd>{page.avoid}</dd></div></dl>
    <section className="guide-sources"><h3>Official pages</h3><ul>{page.sources.map((source) => <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.name}</a></li>)}</ul></section>
    <p className="guide-note">Last checked on {formatDate(GUIDE_CHECKED)}. {NOTE}</p>
  </>
}

function Matches({ title, items, onOpen }: { title: string; items: Match[]; onOpen: (id: GuideId) => void }) {
  if (!items.length) return null
  return (
    <section className="guide-group"><h3>{title}</h3>
      <ul>{items.map((item) => (
        <li key={item.id}><button type="button" onClick={() => onOpen(item.id)}><span><strong>{guidePage(item.id).name}</strong><small>{item.why}</small>{item.note && <small className="guide-limit">{item.note}</small>}</span><Icon name="next" size={18} /></button></li>
      ))}</ul>
    </section>
  )
}

function Fit({ need, answers, onAnswers, onOpen, today }: {
  need: { targetDate: string; left: bigint; perYear: bigint }; answers: { canFall: boolean; mayNeedEarly: boolean }
  onAnswers: (next: { canFall: boolean; mayNeedEarly: boolean }) => void; onOpen: (id: GuideId) => void; today: string
}) {
  const matches = matchPot({ ...need, ...answers }, today)
  return <>
    <div className="guide-choices">
      <Choice question="Is it fine if its value falls along the way?" value={answers.canFall} onChange={(canFall) => onAnswers({ ...answers, canFall })} />
      <Choice question={need.targetDate ? 'Might you need it before the date?' : 'Might you need it at short notice?'} value={answers.mayNeedEarly} onChange={(mayNeedEarly) => onAnswers({ ...answers, mayNeedEarly })} />
    </div>
    <Matches title="Fits this pot" items={matches.filter((item) => item.fits)} onOpen={onOpen} />
    <Matches title="Does not fit" items={matches.filter((item) => !item.fits)} onOpen={onOpen} />
    <p className="guide-note">Every type that fits is listed, and the order is not a ranking. {NOTE}</p>
  </>
}

/** The investment guide. It never names a fund, a share or a bank to choose. */
export function Guide({ start, holdings, pots, money, onStart, onClose }: {
  start: GuideStart
  holdings: PotHolding[]
  pots: PotData | null
  money: (value: string) => string
  /** Opens Add investment for a type. Null while a form is already open, or investments cannot be added. */
  onStart: ((id: GuideId, pot: Pot | null) => void) | null
  onClose: () => void
}) {
  const pot = start.view === 'fit' ? start.pot : null
  const [page, setPage] = useState<GuideId | null>(start.view === 'page' ? start.id : null)
  // An emergency pot is for money needed without warning.
  const [answers, setAnswers] = useState({ canFall: false, mayNeedEarly: pot?.icon === 'shield' })
  const sheet = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  /** Where the list was, to come back to the same place. */
  const place = useRef(0)
  const today = todayIso()

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    sheet.current?.focus()
    return () => before?.focus()
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => { body.current?.scrollTo({ top: page ? 0 : place.current }) }, [page])

  const open = (id: GuideId) => { place.current = body.current?.scrollTop ?? 0; setPage(id) }
  const back = () => { setPage(null); sheet.current?.focus() }
  const figures = pot && pots && potFigures(pot, pots.book, holdings)
  const pace = pot && figures && potPace(pot, figures, [], today)
  const shown = page && guidePage(page)
  const title = shown ? shown.name : pot ? `What fits ${pot.name}` : 'Investment guide'
  const about = shown ? shown.summary
    : pot && figures ? `${money(formatPaise(figures.left))} left${pot.targetDate ? ` by ${formatDate(pot.targetDate)}` : ', with no target date'}${pace ? `. That is ${money(formatPaise(pace.perMonth))} a month.` : '.'}`
    : 'What each type is, and what to know before you choose one.'

  return (
    <div className="sheet-back guide-back" ref={leaveRef} onClick={onClose}>
      <div ref={sheet} className="sheet guide" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading">
          {shown && start.view !== 'page' && <button type="button" className="edit-icon" aria-label="Back" onClick={back}><Icon name="back" /></button>}
          <div><h2>{title}</h2><p>{about}</p></div>
          <button type="button" className="edit-icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        </header>
        <div ref={body} className="guide-body">
          {page ? <Page id={page} today={today} />
            : pot && figures ? <Fit need={{ targetDate: pot.targetDate, left: figures.left, perYear: (pace?.perMonth ?? 0n) * 12n }} answers={answers} onAnswers={setAnswers} onOpen={open} today={today} />
            : <>{GUIDE_GROUPS.map((group) => (
              <section key={group} className="guide-group"><h3>{group}</h3>
                <ul>{GUIDE.filter((item) => item.group === group).map((item) => <li key={item.id}><button type="button" onClick={() => open(item.id)}><span><strong>{item.name}</strong><small>{item.summary}</small></span><Icon name="next" size={18} /></button></li>)}</ul>
              </section>
            ))}<p className="guide-note">{NOTE}</p></>}
        </div>
        {shown?.adds && onStart && start.view !== 'page' && <footer className="guide-foot"><Button onClick={() => onStart(shown.id, pot)}><Icon name="plus" size={18} />{pot ? 'Add one to this pot' : 'Add one you hold'}</Button></footer>}
      </div>
    </div>
  )
}
