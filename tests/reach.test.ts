import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const URL = 'https://ledger.example'
type Reply = number | 'fails'

/** Loads the module afresh, because it remembers what it last found. */
async function open({ database, site = 200, onLine = true }: { database: Reply; site?: Reply; onLine?: boolean }) {
  const now = { database, site, onLine }
  const asked: string[] = []
  vi.stubGlobal('navigator', { get onLine() { return now.onLine } })
  vi.stubGlobal('fetch', async (input: string) => {
    asked.push(input)
    const reply = input.startsWith(URL) ? now.database : now.site
    if (reply === 'fails') throw new TypeError('Failed to fetch')
    return new Response(reply === 204 ? null : '{}', { status: reply })
  })
  vi.resetModules()
  const { checkReach, reachingFetch } = await import('../src/services/reach')
  return { now, asked, look: () => checkReach(URL, 'key'), ask: reachingFetch(URL, 'key') }
}

describe('telling a pause from other trouble', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => undefined) })
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('rests when only Ledger is out of reach', async () => {
    for (const database of ['fails', 540, 503] as const) expect(await (await open({ database })).look()).toBe('resting')
  })

  it('blames the connection only when nothing else loads either', async () => {
    expect(await (await open({ database: 'fails', onLine: false })).look()).toBe('offline')
    expect(await (await open({ database: 'fails', site: 'fails' })).look()).toBe('offline')
  })

  it('counts a refusal as an answer', async () => {
    expect(await (await open({ database: 401 })).look()).toBe('ok')
  })

  it('treats a pause as no answer, so that nobody is signed out by it', async () => {
    const { ask } = await open({ database: 540 })
    await expect(ask(`${URL}/auth/v1/token`)).rejects.toThrow('Failed to fetch')
  })

  it('looks again after a failure, and not after a success', async () => {
    const failing = await open({ database: 'fails' })
    await expect(failing.ask(`${URL}/rest/v1/expenses`)).rejects.toThrow()
    expect(failing.asked[1]).toMatch(/\/profiles\?/)
    const working = await open({ database: 200 })
    await working.ask(`${URL}/rest/v1/expenses`)
    expect(working.asked).toHaveLength(1)
  })
})
