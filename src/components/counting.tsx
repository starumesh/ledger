import { useLayoutEffect, useRef } from 'react'

const COUNT_MS = 700

/** The figure to draw part of the way from one amount to another. It moves quickly at first, then settles. */
export function countStep(from: bigint, to: bigint, part: number): bigint {
  if (part >= 1) return to
  const eased = 1 - (1 - Math.max(0, part)) ** 4
  return from + (to - from) * BigInt(Math.round(eased * 1_000_000)) / 1_000_000n
}

/**
 * An amount that counts to its new value. The page always holds the true amount: only what is drawn over it counts,
 * so a screen reader or a copy never gets a figure that is part of the way.
 */
export function Counting({ paise, show }: { paise: bigint; show: (paise: bigint) => string }) {
  const area = useRef<HTMLSpanElement>(null)
  const drawn = useRef(0n)
  const latestShow = useRef(show)
  useLayoutEffect(() => { latestShow.current = show })
  useLayoutEffect(() => {
    const node = area.current
    const from = drawn.current
    const format = (value: bigint) => latestShow.current(value)
    // Hidden amounts all look the same, so there is nothing to count.
    if (!node || from === paise || format(from) === format(paise) || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      drawn.current = paise
      return
    }
    const began = performance.now()
    let frame = 0
    const draw = (now: number) => {
      const part = (now - began) / COUNT_MS
      drawn.current = countStep(from, paise, part)
      if (part >= 1) return node.removeAttribute('data-counting')
      node.dataset.counting = format(drawn.current)
      frame = requestAnimationFrame(draw)
    }
    draw(began)
    return () => {
      cancelAnimationFrame(frame)
      node.removeAttribute('data-counting')
    }
  }, [paise])
  return <span ref={area} className="counting">{show(paise)}</span>
}
