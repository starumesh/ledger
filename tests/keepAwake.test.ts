import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error The script has no types of its own.
import { LOOKUP, databaseProblem, lasting, silence } from '../scripts/checkLedger.mjs'
import { signInBackend } from './signInBackend'

afterEach(() => { vi.restoreAllMocks() })

describe('the automatic check', () => {
  it('reads from the database without being signed in, and leaves nothing behind', async () => {
    const { db } = await signInBackend()
    await db.exec('set role anon')
    try {
      await db.query(`select ${LOOKUP.name}(p_username => $1, p_concern => $2)`, [LOOKUP.args.p_username, LOOKUP.args.p_concern])
    } finally {
      await db.exec('reset role')
    }
    expect((await db.query('select * from help_requests')).rows).toEqual([])
    const reading = await db.query<{ source: string }>('select prosrc as source from pg_proc where proname = $1', [LOOKUP.name])
    expect(reading.rows[0].source).toMatch(/from public\.profiles/)
  }, 60_000)

  it('says what is wrong without repeating the reply', () => {
    expect(databaseProblem(204)).toBe('')
    expect(databaseProblem(540, 'paused')).toMatch(/paused/)
    expect(databaseProblem(404, '{"code":"PGRST202","message":"secret detail"}')).toBe('The database answered with status 404 (PGRST202).')
    expect(databaseProblem(503, '<html>')).toBe('The database answered with status 503.')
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

  it('runs several times a day and needs no key beyond the public one', () => {
    const workflow = readFileSync('.github/workflows/keep-awake.yml', 'utf8')
    expect(workflow.match(/cron: '\d+ ([\d,]+) \* \* \*'/)?.[1].split(',').length).toBeGreaterThanOrEqual(4)
    expect([...workflow.matchAll(/secrets\.(\w+)/g)].map((match) => match[1])).toEqual(['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY'])
  })
})
