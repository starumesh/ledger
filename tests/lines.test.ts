import { describe, expect, it } from 'vitest'
import { inActivity, lineDate, type Line } from '../src/views/ledger/lines'

const line = (extra: Partial<Line>) => ({ type: 'Rent', due: '2027-01-05', positive: false, ...extra }) as Line

describe('what Activity lists', () => {
  it('leaves out an entry that added itself until it is confirmed', () => {
    expect([line({ recurring: 'waiting' }), line({ recurring: 'repeats' }), line({})].map(inActivity)).toEqual([false, true, true])
  })
})

describe('the date of a line', () => {
  it('is the due or expected date until it is done, and then the day it was', () => {
    expect(lineDate(line({}))).toEqual({ on: '2027-01-05', means: 'Due' })
    expect(lineDate(line({ doneOn: '2027-01-03' }))).toEqual({ on: '2027-01-03', means: 'Paid' })
    expect(lineDate(line({ positive: true }))).toEqual({ on: '2027-01-05', means: 'Expected' })
    expect(lineDate(line({ positive: true, doneOn: '2027-01-04' }))).toEqual({ on: '2027-01-04', means: 'Received' })
    expect(lineDate(line({ type: 'Card expense', due: '2027-02-28', doneOn: '2027-01-10' }))).toEqual({ on: '2027-01-10', means: 'On card' })
    expect(lineDate(line({ due: '' }))).toBeNull()
  })
})
