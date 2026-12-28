import { useEffect } from 'react'
import { Icon } from '../components/icons'
import { HEALTHY_USE, healthTip, type CardHealth } from '../domain/cardHealth'
import { formatPaise } from '../domain/money'
import { dueHint, formatDate, monthLabel, todayIso } from '../lib/format'
import { leaveRef } from '../components/leaving'

function paymentText(health: CardHealth): { label: string; detail: string; tone: 'good' | 'bad' | 'plain' } {
  const due = `Due ${formatDate(health.dueDate)}`
  const paid = health.paidOn ? `, paid ${formatDate(health.paidOn)}` : ''
  switch (health.payment) {
    case 'on-time': return { label: 'Paid on time', detail: `${due}${paid}`, tone: 'good' }
    case 'late': return { label: 'Paid late', detail: `${due}${paid}`, tone: 'bad' }
    case 'overdue': return { label: 'Not paid on time', detail: `${due}, ${dueHint(health.dueDate)}`, tone: 'bad' }
    case 'open': return { label: 'Not paid yet', detail: dueHint(health.dueDate), tone: 'plain' }
    default: return { label: 'No bill', detail: 'Nothing is due on this card this month', tone: 'plain' }
  }
}

/** One card's use and payment in the month on screen. */
export function CardHealthSheet({ name, month, health, money, onClose }: { name: string; month: string; health: CardHealth; money: (value: string) => string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const { limit } = health
  const payment = paymentText(health)
  return (
    <div className="sheet-back" ref={leaveRef} onClick={onClose}>
      <div className="sheet card-health" role="dialog" aria-modal="true" aria-label={`Card health for ${name}`} onClick={(event) => event.stopPropagation()}>
        <header className="entry-sheet-heading"><div><h2>Card health</h2><p>{name}, {monthLabel(month)}</p></div><button type="button" className="edit-icon" aria-label="Close" autoFocus onClick={onClose}><Icon name="close" /></button></header>
        <div className="card-health-body">
          <section>
            <div className="card-health-row"><h3>Limit used</h3>{limit && <span className={`status ${limit.healthy ? 'is-good' : 'is-bad'}`}>{limit.healthy ? `Under ${HEALTHY_USE}%` : limit.percent === HEALTHY_USE ? `At ${HEALTHY_USE}%` : `Over ${HEALTHY_USE}%`}</span>}</div>
            {limit ? <>
              <strong className="card-health-figure">{limit.percent === 0 && health.used > 0n ? 'Under 1%' : `${limit.percent}%`}</strong>
              <div className={`card-health-bar${limit.healthy ? '' : ' is-high'}`} aria-hidden="true"><i style={{ width: `${Math.min(limit.percent, 100)}%` }} /><b style={{ left: `${HEALTHY_USE}%` }} /></div>
              <dl className="card-health-parts">
                {!health.fromBank && health.onEmis > 0n && <>
                  <div><dt>Bills and purchases</dt><dd>{money(formatPaise(health.used - health.onEmis))}</dd></div>
                  <div><dt>Loan left on card EMIs</dt><dd>{money(formatPaise(health.onEmis))}</dd></div>
                </>}
                <div><dt>Total used</dt><dd>{money(formatPaise(health.used))}</dd></div>
              </dl>
              {health.usedOn !== todayIso() && <p>On the bill date, {formatDate(health.usedOn)}</p>}
              {health.fromBank && <p>From your statement, with any card EMIs included</p>}
            </> : <p>No limit is saved for this card yet. <a className="text-btn" href="#/settings">Add it in Settings</a></p>}
          </section>
          <section>
            <div className="card-health-row"><h3>Bill payment</h3><span className={`status${payment.tone === 'plain' ? '' : ` is-${payment.tone}`}`}>{payment.label}</span></div>
            <p>{payment.detail}</p>
            {health.emiDue > 0n && <p>Includes a loan EMI of {money(formatPaise(health.emiDue))}</p>}
          </section>
          <p className="card-health-tip"><Icon name="health" size={18} /><span>{healthTip(health, money)}</span></p>
          <p className="hint">Worked out from your entries{limit ? ' and the limit saved now' : ''}. This is not your credit score.</p>
        </div>
      </div>
    </div>
  )
}
