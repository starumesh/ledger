import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error The script has no types of its own.
import { LOOKUP, databaseProblem, lasting, silence } from '../scripts/checkLedger.mjs'
import { signInBackend } from './signInBackend'

afterEach(() => { vi.restoreAllMocks() })

describe('the automatic check', () => {
  it('looks a username up without being signed in, and leaves nothing behind', async () => {
    const { db, send } = await signInBackend()
    const reads = vi.spyOn(db, 'query')
    const { status, ...body } = await send('username-login', LOOKUP)
    expect(reads.mock.calls.some(([sql]) => /from profiles/.test(sql))).toBe(true)
    expect(databaseProblem(status, JSON.stringify(body))).toBe('')
    for (const table of ['account_tries', 'help_requests', 'temporary_passwords']) expect((await db.query(`select * from ${table}`)).rows).toEqual([])
  }, 60_000)

  it('does no harm if someone picks that username', async () => {
    const { send } = await signInBackend()
    await send('username-signup', { username: LOOKUP.username, password: 'correct-horse-1', email: 'a@example.com' })
    const { status, ...body } = await send('username-login', LOOKUP)
    expect(databaseProblem(status, JSON.stringify(body))).toBe('')
    expect((await send('username-login', { username: LOOKUP.username, password: 'correct-horse-1' })).access_token).toBeTruthy()
  }, 60_000)

  it('says what is wrong without repeating the reply', () => {
    expect(databaseProblem(401, '{"error":"Username or password is incorrect."}')).toBe('')
    expect(databaseProblem(401, '{"message":"Invalid API key"}')).toMatch(/status 401\.$/)
    expect(databaseProblem(540, 'paused')).toMatch(/paused/)
    expect(databaseProblem(500, '{"error":"secret detail"}')).toMatch(/status 500\.$/)
    expect(databaseProblem(503, '{"code":"BOOT_ERROR","message":"secret detail"}')).toMatch(/status 503 \(BOOT_ERROR\)\.$/)
    expect(silence({ cause: { code: 'ENOTFOUND' } }, 'database')).toMatch(/paused/)
    expect(silence(new Error('timeout'), 'site')).toBe('The site did not answer.')
  })

  it('forgives a short hiccup, but not a lasting problem', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const replies = ['down', '', 'down']
    expect(await lasting(async () => replies.shift(), { times: 3, wait: 0 })).toBe('')
    const down = vi.fn(async () => 'down')
    expect(await lasting(down, { times: 3, wait: 0 })).toBe('down')
    expect(down).toHaveBeenCalledTimes(3)
  })

  it('never waits more than three days, and needs no key beyond the public one', () => {
    const workflow = readFileSync('.github/workflows/keep-awake.yml', 'utf8')
    const step = Number(workflow.match(/cron: '\d+ \d+ \*\/(\d+) \* \*'/)?.[1])
    const runs: number[] = []
    // Four years, so that every length of month and a leap year are in it.
    for (let day = Date.UTC(2027, 0, 1); day < Date.UTC(2031, 0, 1); day += 86_400_000) if ((new Date(day).getUTCDate() - 1) % step === 0) runs.push(day / 86_400_000)
    expect(Math.max(...runs.slice(1).map((day, index) => day - runs[index]))).toBe(3)
    expect([...workflow.matchAll(/secrets\.(\w+)/g)].map((match) => match[1])).toEqual(['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY'])
  })
})
