import { expect, test, vi } from 'vitest'
import { playLeave } from '../src/components/leaving'

function popup(connected: boolean, animations: { finished: Promise<unknown> }[]) {
  const node = {
    isConnected: connected, inert: false,
    classList: { add: vi.fn() }, setAttribute: vi.fn(), remove: vi.fn(),
    getAnimations: () => animations,
  }
  const host = { append: vi.fn() }
  return { node, host, run: () => playLeave(node as unknown as HTMLElement, host as unknown as HTMLElement) }
}

test('a closed pop-up cannot be used while it fades, and is removed afterwards', async () => {
  let finish = () => {}
  const { node, host, run } = popup(false, [{ finished: new Promise<void>((resolve) => { finish = resolve }) }])
  const done = run()
  expect(host.append).toHaveBeenCalledWith(node)
  expect(node.inert).toBe(true)
  expect(node.setAttribute).toHaveBeenCalledWith('aria-hidden', 'true')
  expect(node.remove).not.toHaveBeenCalled()
  finish()
  await done
  expect(node.remove).toHaveBeenCalledOnce()
})

test('with reduced motion there is nothing to play, so it goes at once', async () => {
  const { node, run } = popup(false, [])
  await run()
  expect(node.remove).toHaveBeenCalledOnce()
})

test('a pop-up that is still open is left alone', async () => {
  const { node, host, run } = popup(true, [])
  await run()
  expect(host.append).not.toHaveBeenCalled()
  expect(node.remove).not.toHaveBeenCalled()
})
