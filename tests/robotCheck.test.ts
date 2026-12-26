import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { classifyAuthFailure } from '../src/domain/authRules'
import { signInBackend } from './signInBackend'

let backend: Awaited<ReturnType<typeof signInBackend>>
beforeAll(async () => { backend = await signInBackend() }, 60000)
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); backend.optional.TURNSTILE_SECRET_KEY = undefined })
afterAll(() => backend.db.close())

const signUp = (username: string, robot?: unknown) => backend.send('username-signup', { username, password: 'oldpass12', email: 'a@mail.test', robot })
const cloudflare = (answer: () => Promise<Response>) => { const ask = vi.fn(answer); vi.stubGlobal('fetch', ask); return ask }

it('is not asked for until it has a key', async () => {
  const ask = cloudflare(async () => Response.json({ success: false }))
  expect((await signUp('asha')).access_token).toBeTruthy()
  expect(ask).not.toHaveBeenCalled()
})

it('creates an account only with proof that Cloudflare accepts', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  backend.optional.TURNSTILE_SECRET_KEY = 'secret'
  const refused = { status: 400, error: 'The robot check failed.', code: 'robot_check' }

  const never = cloudflare(async () => Response.json({ success: true }))
  for (const proof of [undefined, '', 5, 'x'.repeat(2049)]) expect(await signUp('ravi', proof)).toEqual(refused)
  expect(never).not.toHaveBeenCalled()

  const before = (await backend.db.query('select * from account_tries')).rows.length
  cloudflare(async () => Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] }))
  expect(await signUp('ravi', 'used')).toEqual(refused)
  cloudflare(async () => { throw new Error('unreachable') })
  expect(await signUp('ravi', 'good')).toEqual(refused)
  cloudflare(async () => new Response('busy', { status: 500 }))
  expect(await signUp('ravi', 'good')).toEqual(refused)
  // None of these used up the accounts allowed in an hour.
  expect((await backend.db.query('select * from account_tries')).rows.length).toBe(before)

  const ask = cloudflare(async () => Response.json({ success: true }))
  expect((await signUp('ravi', 'good')).access_token).toBeTruthy()
  expect(JSON.parse((ask.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ secret: 'secret', response: 'good' })
  expect(classifyAuthFailure({ status: 400, payload: refused, functionName: 'username-signup' }).message).toBe('We could not check that you are not a robot. Reload the page and try again.')
})
