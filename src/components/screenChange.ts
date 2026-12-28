import { flushSync } from 'react-dom'

/** Slides from one screen to the next. `forward` is false when the next screen sits to the left. */
export function changeScreen(update: () => void, forward: boolean) {
  if (!document.startViewTransition || document.visibilityState !== 'visible' || matchMedia('(prefers-reduced-motion: reduce)').matches) return update()
  document.documentElement.dataset.slide = forward ? 'forward' : 'back'
  const change = document.startViewTransition(() => flushSync(update))
  // A quick second tap cuts the first slide short, which is not a fault. The screen has still changed.
  change.ready.catch(() => undefined)
  change.finished.catch(() => undefined)
}
