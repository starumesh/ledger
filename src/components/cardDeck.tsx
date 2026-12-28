import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { Icon } from './icons'

export type DeckCard = { key: string; name: string; tone: 'credit' | 'loan' | 'account'; body: ReactNode }

const SWIPE_DISTANCE = 56
/** A quick flick counts as a swipe over a shorter distance. Speed is in pixels per millisecond. */
const FLICK_DISTANCE = 20
const FLICK_SPEED = 0.45

/** A stack of cards. Swipe, use the arrows, or pick a dot to bring another card to the front. */
export function CardDeck({ label, cards }: { label: string; cards: DeckCard[] }) {
  const [frontKey, setFrontKey] = useState(cards[0]?.key)
  const [drag, setDrag] = useState(0)
  /** The card that has just left the front, and where it was let go. It flies off to that side, then tucks in behind. */
  const [thrown, setThrown] = useState<{ key: string; side: 1 | -1; from: number } | null>(null)
  const start = useRef<{ id: number; x: number; at: number } | null>(null)
  const front = Math.max(0, cards.findIndex((card) => card.key === frontKey))
  const many = cards.length > 1

  const show = (index: number, from = 0) => {
    const next = cards[(index + cards.length) % cards.length]
    if (next.key === cards[front].key) return
    setThrown({ key: cards[front].key, side: index > front ? -1 : 1, from })
    setFrontKey(next.key)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (!many || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    show(front + (event.key === 'ArrowRight' ? 1 : -1))
  }
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!many || event.button !== 0 || (event.target as HTMLElement).closest('button')) return
    start.current = { id: event.pointerId, x: event.clientX, at: event.timeStamp }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent) => {
    if (start.current?.id === event.pointerId) setDrag(event.clientX - start.current.x)
  }
  const onPointerEnd = (event: PointerEvent, cancelled = false) => {
    if (start.current?.id !== event.pointerId) return
    const distance = event.clientX - start.current.x
    const speed = Math.abs(distance) / Math.max(1, event.timeStamp - start.current.at)
    start.current = null
    setDrag(0)
    const swiped = Math.abs(distance) >= SWIPE_DISTANCE || (Math.abs(distance) >= FLICK_DISTANCE && speed >= FLICK_SPEED)
    if (!cancelled && swiped) show(front + (distance < 0 ? 1 : -1), distance)
  }

  return (
    <section className="deck" aria-label={label} aria-roledescription="carousel" onKeyDown={onKeyDown}>
      <div className={`deck-cards${drag ? ' is-dragging' : ''}`} style={{ '--pull': Math.min(1, Math.abs(drag) / 160) } as CSSProperties} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={(event) => onPointerEnd(event, true)}>
        {cards.map((card, index) => {
          const depth = (index - front + cards.length) % cards.length
          const flying = depth !== 0 && thrown?.key === card.key ? thrown : null
          return (
            <article
              key={card.key}
              className={`deck-card is-${card.tone}${flying ? ' is-thrown' : ''}`}
              data-depth={Math.min(depth, 3)}
              aria-label={`${card.name}, ${index + 1} of ${cards.length}`}
              inert={depth !== 0}
              style={depth === 0 && drag ? { transform: `translateX(${drag}px) rotate(${drag / 60}deg)` } : flying ? { '--side': flying.side, '--from': `${flying.from}px`, '--tilt': `${flying.from / 60}deg` } as CSSProperties : undefined}
              onAnimationEnd={(event) => { if (event.animationName === 'throw' && event.target === event.currentTarget) setThrown((now) => now?.key === card.key ? null : now) }}
            >
              {card.body}
            </article>
          )
        })}
      </div>
      {many && (
        <div className="deck-nav">
          <button type="button" className="edit-icon" aria-label="Previous card" onClick={() => show(front - 1)}><Icon name="back" size={18} /></button>
          <div className="deck-dots">
            {cards.map((card, index) => <button key={card.key} type="button" aria-label={`Show ${card.name}`} aria-current={index === front} title={card.name} onClick={() => show(index)} />)}
          </div>
          <button type="button" className="edit-icon" aria-label="Next card" onClick={() => show(front + 1)}><Icon name="next" size={18} /></button>
        </div>
      )}
      <span className="sr-only" aria-live="polite">{cards[front]?.name}</span>
    </section>
  )
}
