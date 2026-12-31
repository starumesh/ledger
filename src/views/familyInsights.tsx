import { useEffect, useState } from 'react'
import { Banner } from '../components/ui'
import { PeriodFields } from '../components/periodFields'
import type { FamilyPerson } from '../domain/family'
import { spentBy, spentByType, type FamilyLedger } from '../domain/familyLedger'
import { PERIODS, currentPeriod, periodRange, type PeriodMode, type Quarter } from '../domain/launch'
import { formatPaise } from '../domain/money'
import { currentMonthStart, monthLabel, shiftMonth, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import { loadFamilyLedger } from '../services/family'
import { BreakdownPanel } from './analytics'
import { Counting } from '../components/counting'

/** The Insights screen of Family: who paid what over a period, from the items the two share. */
export function FamilyInsights({ partner, period, money, onEnded }: { partner: FamilyPerson; period: PeriodMode; money: (value: string) => string; onEnded: () => void }) {
  const today = todayIso()
  const [opening] = useState(() => currentPeriod(period, today))
  const [mode, setMode] = useState<PeriodMode>(period)
  const [year, setYear] = useState(String(opening.year))
  const [quarter, setQuarter] = useState<Quarter>(opening.quarter)
  const [month, setMonth] = useState(today.slice(0, 7))
  const [months, setMonths] = useState<{ monthKey: string; ledger: FamilyLedger }[] | null>(null)
  /** True until both agreed to share one ledger. */
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const [tries, setTries] = useState(0)
  const range = mode === 'month' || /^\d{4}$/.test(year) ? periodRange(mode, Number(year), quarter, month) : null

  useEffect(() => {
    let active = true
    const load = async () => {
      if (!range) return
      const starts: string[] = []
      // A month that has not started has nothing paid in it.
      for (let start = `${range.start.slice(0, 7)}-01`; start <= range.end && start <= currentMonthStart(); start = shiftMonth(start, 1)) starts.push(start)
      try {
        const loaded = await Promise.all(starts.map((start) => loadFamilyLedger(start)))
        if (!active) return
        if (loaded.some((shared) => !shared)) return onEnded()
        setWaiting(loaded.some((shared) => !shared!.ledger))
        setMonths(starts.flatMap((start, index) => { const ledger = loaded[index]!.ledger; return ledger ? [{ monthKey: start.slice(0, 7), ledger }] : [] }))
        setError('')
      } catch (err) {
        if (!active) return
        // Nothing old stays on screen, because it may no longer be shared.
        setMonths(null)
        setError(plainError(err, 'What you share could not be loaded.'))
      }
    }
    setMonths(null)
    void load()
    const check = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', check)
    return () => { active = false; document.removeEventListener('visibilitychange', check) }
  }, [range?.start, range?.end, tries])

  const rows = (months ?? []).map(({ monthKey, ledger }) => ({ monthKey, mine: spentBy(ledger, true), theirs: spentBy(ledger, false) }))
  const ledgers = (months ?? []).map((item) => item.ledger)
  const mine = rows.reduce((sum, row) => sum + row.mine, 0n)
  const theirs = rows.reduce((sum, row) => sum + row.theirs, 0n)
  const show = (amount: bigint) => money(formatPaise(amount))

  return (
    <section className="insights">
      <header className="page-head">
        <div><h1>Family</h1><p>Who paid what, from what you and {partner.name} share. You both see the same.</p></div>
        <div className="page-head-actions">
          <select className="control" aria-label="Period" value={mode} onChange={(event) => setMode(event.target.value as PeriodMode)}>{PERIODS.map((item) => <option key={item.mode} value={item.mode}>{item.label}</option>)}</select>
          <PeriodFields mode={mode} month={month} year={year} quarter={quarter} onMonth={setMonth} onYear={setYear} onQuarter={setQuarter} />
        </div>
      </header>
      {error && <Banner tone="error">{error} <button type="button" className="text-btn" onClick={() => setTries(tries + 1)}>Retry</button></Banner>}
      {!range ? <div className="panel empty"><p>Enter a year, such as {today.slice(0, 4)}.</p></div> : !months ? !error && <p>Loading what you share…</p> : waiting ? <div className="panel empty"><h3>One step is left</h3><p>Turn on Family on the <a href="#/ledger">Ledger</a> screen first. You both need to agree to what is shared.</p></div> : months.length === 0 ? <div className="panel empty"><h3>This period has not started</h3></div> : <>
        <dl className="stat-row is-three" aria-label="Who paid what">
          <div><dt>You paid</dt><dd><Counting paise={mine} show={show} /></dd></div>
          <div><dt>{partner.name} paid</dt><dd><Counting paise={theirs} show={show} /></dd></div>
          <div><dt>Together</dt><dd><Counting paise={mine + theirs} show={show} /></dd></div>
        </dl>
        <div className="insights-breakdowns">
          <BreakdownPanel title="What you paid for" empty="Nothing you paid is shared in this period." rows={spentByType(ledgers, true)} money={money} />
          <BreakdownPanel title={`What ${partner.name} paid for`} empty={`Nothing ${partner.name} paid is shared in this period.`} rows={spentByType(ledgers, false)} money={money} />
        </div>
        {rows.length > 1 && <div className="panel">
          <h2>Months in this period</h2>
          <div className="table-scroll"><table>
            <thead><tr><th>Month</th><th className="num">You paid</th><th className="num">{partner.name} paid</th><th className="num">Together</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.monthKey}><td>{monthLabel(`${row.monthKey}-01`)}</td><td className="num">{show(row.mine)}</td><td className="num">{show(row.theirs)}</td><td className="num">{show(row.mine + row.theirs)}</td></tr>)}</tbody>
          </table></div>
        </div>}
      </>}
    </section>
  )
}
