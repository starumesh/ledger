import { describe, expect, it } from 'vitest'
import { closingShown, nextClosing } from '../src/domain/closing'

const december = '2026-12-01'
const january = '2027-01-01'

describe('projected closing on demand', () => {
  const opened = nextClosing('launch', december, { closing: '100.00' }, false)

  it('shows when the app opens and stays while nothing changes', () => {
    expect(closingShown('launch', december)).toBe(false)
    expect(closingShown(opened, december)).toBe(true)
    expect(nextClosing(opened, december, { closing: '100.00' }, false)).toBe(opened)
  })

  it('goes blank after a change and comes back only when asked', () => {
    const changed = nextClosing(opened, december, { closing: '90.00' }, false)
    expect(changed).toBeNull()
    expect(nextClosing(changed, december, { closing: '100.00' }, false)).toBeNull()
    expect(closingShown(nextClosing(changed, december, { closing: '90.00' }, true), december)).toBe(true)
  })

  it('is blank for another month, and still blank on coming back', () => {
    expect(closingShown(opened, january)).toBe(false)
    const moved = nextClosing(opened, january, { closing: '100.00' }, false)
    expect(moved).toBeNull()
    expect(nextClosing(moved, december, { closing: '100.00' }, false)).toBeNull()
  })
})
