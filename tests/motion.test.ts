import { afterEach, expect, test, vi } from 'vitest'
import { countStep } from '../src/components/counting'
import { changeScreen } from '../src/components/screenChange'

afterEach(() => vi.unstubAllGlobals())

test('a count starts at the old amount, never passes the new one, and ends on it exactly', () => {
  expect(countStep(0n, 13_000_050n, 0)).toBe(0n)
  let last = 5_000_000n
  for (let part = 0; part < 1; part += 0.05) {
    const next = countStep(5_000_000n, -1_234_567n, part)
    expect(next).toBeLessThanOrEqual(last)
    expect(next).toBeGreaterThanOrEqual(-1_234_567n)
    last = next
  }
  expect(countStep(5_000_000n, -1_234_567n, 1)).toBe(-1_234_567n)
  expect(countStep(0n, 99_999_999_999_999n, 1.4)).toBe(99_999_999_999_999n)
})

test('screens change at once where sliding is unsupported or motion is reduced', () => {
  const update = vi.fn()
  const start = vi.fn()
  vi.stubGlobal('document', { visibilityState: 'visible' })
  changeScreen(update, true)
  vi.stubGlobal('document', { visibilityState: 'visible', startViewTransition: start })
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  changeScreen(update, true)
  expect(update).toHaveBeenCalledTimes(2)
  expect(start).not.toHaveBeenCalled()
})
