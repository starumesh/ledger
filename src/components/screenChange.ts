import { flushSync } from 'react-dom'

let newest = 0

/** Slides from one screen to the next. `forward` is false when the next screen sits to the left. */
export function changeScreen(update: () => void, forward: boolean) {
  if (!document.startViewTransition || document.visibilityState !== 'visible' || matchMedia('(prefers-reduced-motion: reduce)').matches) return update()
  const turn = newest += 1
  const { dataset } = document.documentElement
  dataset.slide = forward ? 'forward' : 'back'
  const change = document.startViewTransition(() => flushSync(update))
  // A quick second tap cuts the first slide short, which is not a fault. The screen has still changed.
  change.ready.catch(() => undefined)
  // The mark puts the screen on a layer of its own, which would keep pop-ups under the bars if it stayed.
  const slid = () => { if (turn === newest) delete dataset.slide }
  change.finished.then(slid, slid)
}
