/** Shows a pop-up that React has just removed for a moment longer, so it can animate closed. */
export async function playLeave(node: HTMLElement, host: HTMLElement, scrolled: [Element, number][] = []) {
  if (node.isConnected) return
  node.inert = true
  node.setAttribute('aria-hidden', 'true')
  node.classList.add('is-leaving')
  host.append(node)
  for (const [part, top] of scrolled) part.scrollTop = top
  // Reduced motion turns the animation off, so there is nothing to wait for.
  await Promise.allSettled(node.getAnimations().map((animation) => animation.finished))
  node.remove()
}

/** Put this ref on a pop-up's backdrop. It covers every way of closing: save, cancel, Escape or a tap outside. */
export function leaveRef(node: HTMLElement | null) {
  if (!node) return
  return () => {
    // Taking the pop-up off the page resets its scrolling, so note it first.
    const scrolled = [...node.querySelectorAll('*')].filter((part) => part.scrollTop > 0).map((part): [Element, number] => [part, part.scrollTop])
    queueMicrotask(() => void playLeave(node, document.body, scrolled))
  }
}
