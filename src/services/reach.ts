import { useSyncExternalStore } from 'react'

/** `offline` is the person's own connection. `resting` is Ledger itself: paused, or down for another reason, which look the same from here. */
export type Reach = 'ok' | 'offline' | 'resting'

/** Paused. Its reply is not one the sign-in code knows, and it would end the person's session over it. */
const PAUSED = 540
/** Replies that can mean the whole service is down, or only that one request went wrong. */
const DOUBTFUL = [502, 503, 504, 520, 521, 522, 523, 524]
const WAIT = 10_000

let reach: Reach = 'ok'
let checking: Promise<Reach> | null = null
const listeners = new Set<() => void>()

function report(next: Reach): Reach {
  if (next !== reach) {
    reach = next
    listeners.forEach((listener) => listener())
  }
  return next
}

const answers = (url: string, init: RequestInit, good: (status: number) => boolean) =>
  fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(WAIT) }).then((reply) => good(reply.status), () => false)

async function look(url: string, key: string): Promise<Reach> {
  // Nobody signed out may read this, so a refusal is the usual reply. It still shows that Ledger is there.
  if (await answers(`${url}/rest/v1/profiles?select=id&limit=1`, { headers: { apikey: key } }, (status) => status < 500)) return 'ok'
  if (!navigator.onLine) return 'offline'
  // The app's own page comes from somewhere else, so if that loads, the person's connection works.
  return await answers(import.meta.env.BASE_URL, { method: 'HEAD' }, () => true) ? 'resting' : 'offline'
}

/** Finds out whether Ledger can be reached, and why not. Several at once share one look. */
export function checkReach(url: string, key: string): Promise<Reach> {
  checking ??= look(url, key).then(report).finally(() => { checking = null })
  return checking
}

/** `fetch` for everything Ledger asks for. A failed request is followed by a look at whether Ledger can be reached at all. */
export function reachingFetch(url: string, key: string): typeof fetch {
  return async (input, init) => {
    let reply: Response
    try {
      reply = await fetch(input, init)
    } catch (error) {
      if (!init?.signal?.aborted) void checkReach(url, key)
      throw error
    }
    if (reply.status === PAUSED) {
      void checkReach(url, key)
      throw new TypeError('Failed to fetch')
    }
    if (DOUBTFUL.includes(reply.status)) void checkReach(url, key)
    else if (reach !== 'ok' && reply.status < 500 && (input instanceof Request ? input.url : String(input)).startsWith(`${url}/rest/`)) report('ok')
    return reply
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const useReach = (): Reach => useSyncExternalStore(subscribe, () => reach)
