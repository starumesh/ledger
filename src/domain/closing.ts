/**
 * Whether Wealth or Net worth is on show. 'launch' means the app has just opened, so the next figures to arrive
 * show it. Otherwise it holds which one it is and the figures it was worked out from, or null when blank.
 * The projected closing does not use this: it is always on show.
 */
export type Closing = 'launch' | { month: string; basis: string } | null

/** What to show once the figures arrive. Different figures blank it until someone asks for it. */
export function nextClosing(current: Closing, month: string, figures: unknown, asked: boolean): Closing {
  const basis = JSON.stringify(figures)
  if (asked || current === 'launch') return { month, basis }
  return current?.month === month && current.basis === basis ? current : null
}

export function closingShown(closing: Closing, month: string): boolean {
  return closing !== null && closing !== 'launch' && closing.month === month
}
