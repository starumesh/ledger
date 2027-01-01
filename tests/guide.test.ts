import { describe, expect, it } from 'vitest'
import { GUIDE, GUIDE_GROUPS, guideFor, isCurrent, matchPot, monthsAfter, type PotNeed } from '../src/domain/guide'
import { INVESTMENT_KINDS, NAMED_SECTIONS, type Investment } from '../src/domain/investments'
import { isUndecided, potFigures, unlockWarning, type Pot } from '../src/domain/pots'

const today = '2026-12-27'
const need = (extra: Partial<PotNeed> = {}): PotNeed => ({ targetDate: '', left: 10_000_00n, perYear: 0n, canFall: false, mayNeedEarly: false, ...extra })
const fitting = (extra: Partial<PotNeed>) => matchPot(need(extra), today).filter((item) => item.fits).map((item) => item.id)
const held = (extra: Partial<Investment>) => ({ kind: 'other', section: '', name: 'x', institution: '', enabled: true, maturesOn: '', ...extra }) as Investment

describe('what fits a pot', () => {
  it('leaves out what is locked past the date, on the exact day', () => {
    expect(fitting({ targetDate: '2027-05-31' })).toEqual(['savings', 'fd'])
    expect(fitting({ targetDate: '2027-12-26' })).toEqual(['savings', 'fd'])
    expect(fitting({ targetDate: '2027-12-27' })).toEqual(['savings', 'fd', 'rd', 'post-office'])
    expect(fitting({ targetDate: '2031-12-26' })).not.toContain('nsc')
    expect(fitting({ targetDate: '2031-12-27' })).toEqual(['savings', 'fd', 'rd', 'post-office', 'scss', 'nsc'])
    expect(fitting({ targetDate: '2036-12-26' })).not.toContain('kvp')
    expect(fitting({ targetDate: '2036-12-27' })).toContain('kvp')
  })

  it('counts the 15 years of PPF from the end of the financial year', () => {
    expect(fitting({ targetDate: '2042-03-30' })).not.toContain('ppf')
    expect(fitting({ targetDate: '2042-03-31' })).toContain('ppf')
    expect(matchPot(need({ targetDate: '2042-03-31' }), '2027-03-31').find((item) => item.id === 'ppf')?.fits).toBe(true)
    expect(matchPot(need({ targetDate: '2042-03-31' }), '2027-04-01').find((item) => item.id === 'ppf')?.fits).toBe(false)
  })

  it('shows what can fall only when that is fine, and shares only with 5 years or more', () => {
    const market = ['debt-fund', 'gold', 'equity-fund', 'nps']
    expect(fitting({ targetDate: '2050-01-01' }).filter((id) => market.includes(id))).toEqual([])
    expect(fitting({ targetDate: '2029-12-31', canFall: true }).filter((id) => market.includes(id))).toEqual(['debt-fund', 'gold'])
    expect(fitting({ targetDate: '2032-01-01', canFall: true }).filter((id) => market.includes(id))).toEqual(['debt-fund', 'gold', 'equity-fund'])
  })

  it('keeps money that may be needed early within reach', () => {
    expect(fitting({ targetDate: '2045-01-01', mayNeedEarly: true })).toEqual(['savings', 'fd'])
    expect(fitting({ mayNeedEarly: true, canFall: true })).toEqual(['savings', 'fd', 'debt-fund'])
  })

  it('says when a limit is less than the pot needs', () => {
    const notes = (extra: Partial<PotNeed>) => matchPot(need({ targetDate: '2045-01-01', ...extra }), today).filter((item) => item.note).map((item) => item.id)
    expect(notes({ left: 5_00_000_00n, perYear: 1_50_000_00n })).toEqual([])
    expect(notes({ left: 5_00_001_00n, perYear: 1_50_001_00n })).toEqual(['savings', 'fd', 'ppf'])
  })

  it('never matches shares or crypto, and gives a reason for every answer', () => {
    const all = matchPot(need(), today)
    expect(all.some((item) => item.id === 'stocks' || item.id === 'crypto')).toBe(false)
    expect(all.every((item) => item.why)).toBe(true)
  })

  it('keeps to the last day of a short month', () => {
    expect([monthsAfter('2027-01-31', 1), monthsAfter('2026-12-27', 12), monthsAfter('2026-10-31', 4)]).toEqual(['2027-02-28', '2027-12-27', '2027-02-28'])
  })
})

describe('the guide', () => {
  it('stops showing a fact once its date has passed', () => {
    const fact = { label: 'Tax', text: 'x', until: '2027-03-31' }
    expect([isCurrent(fact, '2027-03-31'), isCurrent(fact, '2027-04-01')]).toEqual([true, false])
  })

  it('quotes no interest rate, and says where to ask for it', () => {
    for (const page of GUIDE) for (const fact of page.facts) {
      if (fact.label === 'Tax') continue
      expect(fact.text, page.name).not.toMatch(/%\s*(a year|for \d|interest)/)
      if (/^(Interest rate|How it earns)$/.test(fact.label)) expect(fact.text, page.name).not.toMatch(/\d\s*%/)
      if (fact.label === 'Interest rate') expect(fact.text, page.name).toMatch(/official page below, or ask/)
    }
    const asked = GUIDE.filter((page) => page.facts.some((fact) => fact.label === 'Interest rate')).map((page) => page.id)
    expect(asked).toEqual(['post-office', 'nsc', 'kvp', 'scss', 'ppf', 'sukanya'])
  })

  it('has an official page, questions and a known group on every page', () => {
    for (const page of GUIDE) {
      expect(GUIDE_GROUPS).toContain(page.group)
      expect(page.checks.length).toBeGreaterThan(1)
      expect(page.sources.length).toBeGreaterThan(0)
      for (const source of page.sources) expect(new URL(source.url).hostname).toMatch(/(\.gov\.in|dicgc\.org\.in|amfiindia\.com)$/)
      if (page.adds) expect(INVESTMENT_KINDS.some((kind) => kind.id === page.adds!.kind)).toBe(true)
      if (page.adds?.section) expect(NAMED_SECTIONS).toContain(page.adds.section)
    }
  })

  it('finds the page of what someone holds', () => {
    expect(NAMED_SECTIONS.map((section) => guideFor(held({ section })))).toEqual(['gold', 'nps', 'sukanya', 'scss', 'kvp'])
    expect([guideFor(held({ kind: 'sip', name: 'Nifty 50 index fund' })), guideFor(held({ kind: 'sip', name: 'A liquid fund' })), guideFor(held({ kind: 'fd', institution: 'Post Office' })), guideFor(held({ kind: 'bonds' })), guideFor(held({ section: 'Property' }))]).toEqual(['equity-fund', 'debt-fund', 'post-office', null, null])
  })
})

it('offers help only while nothing is linked and the date is ahead', () => {
  const pot = (extra: Partial<Pot> = {}): Pot => ({ id: 'p', name: 'Trip', icon: 'plane', target: '100.00', targetDate: '', status: 'saving', keepSaving: false, createdOn: today, endedOn: '', ...extra })
  const ask = (one: Pot, linked = false) => isUndecided(one, potFigures(one, { pots: [one], moves: [], links: new Map(linked ? [['i', 'p']] : []) }, [{ value: 1n, investment: { ...held({}), id: 'i' } }]), today)
  expect([ask(pot()), ask(pot({ targetDate: '2027-01-31' })), ask(pot({ targetDate: today })), ask(pot({ status: 'achieved' })), ask(pot(), true)]).toEqual([true, true, false, false, false])
})

it('asks for the maturity date of a ready-made section that locks money', () => {
  expect([unlockWarning(held({ section: 'Sukanya Samriddhi' }), '2030-01-01'), unlockWarning(held({ section: 'Gold' }), '2030-01-01')]).toEqual(['unknown', null])
})
