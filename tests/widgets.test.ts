import { describe, expect, it } from 'vitest'
import { WIDGETS, widgetShown } from '../src/domain/widgets'

describe('dashboard widgets', () => {
  it('shows a part until it is turned off', () => {
    expect(widgetShown({}, 'cards')).toBe(true)
    expect(widgetShown({ cards: true }, 'cards')).toBe(true)
    expect(widgetShown({ cards: false }, 'cards')).toBe(false)
  })

  it('has one switch for each part', () => {
    expect(new Set(WIDGETS.map((item) => item.key)).size).toBe(WIDGETS.length)
  })
})
