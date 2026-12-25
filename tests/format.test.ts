import { describe, expect, it } from 'vitest'
import { compactAmount, dueHint, formatDate } from '../src/lib/format'

describe('dates people read', () => {
  it('shows a short date and adds the year only when it differs', () => {
    expect(formatDate('2026-12-05', '2026-12-25')).toBe('5 Dec')
    expect(formatDate('2027-02-05', '2026-12-25')).toBe('5 Feb 2027')
    expect(formatDate('2026-09-30', '2026-12-25')).toBe('30 Sep')
    expect(formatDate('', '2026-12-25')).toBe('')
  })

  it('describes how far away a due date is', () => {
    expect(dueHint('2026-12-07', '2026-12-25')).toBe('18 days overdue')
    expect(dueHint('2026-12-24', '2026-12-25')).toBe('1 day overdue')
    expect(dueHint('2026-12-25', '2026-12-25')).toBe('Due today')
    expect(dueHint('2026-12-26', '2026-12-25')).toBe('Due tomorrow')
    expect(dueHint('2027-01-05', '2026-12-25')).toBe('Due in 11 days')
    expect(dueHint('2027-02-05', '2026-12-25')).toBe('Due 5 Feb 2027')
  })
})

describe('axis amounts', () => {
  it('uses Indian units', () => {
    expect(compactAmount(500)).toBe('500')
    expect(compactAmount(50_000)).toBe('50K')
    expect(compactAmount(150_000)).toBe('1.5L')
    expect(compactAmount(20_000_000)).toBe('2Cr')
  })
})
