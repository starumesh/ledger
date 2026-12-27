/**
 * Reads from the live database and opens the live site, as .github/workflows/keep-awake.yml does a few times a day.
 * The read is what counts as use, so that Supabase does not pause a project on the free plan. Nothing is written.
 */
import { pathToFileURL } from 'node:url'

/**
 * Sign-in looks a username up in the database, which works whichever database files have been run. Swapping a temporary
 * password is the one request there that neither counts as a try nor saves anything when it is refused, and this one always is.
 */
export const LOOKUP = { username: 'automatic_check', password: 'not-a-password', new_password: 'never-used-1' }

const PAUSED = 'The database is paused, or its address no longer exists.'
/** Both mean that the username was looked up. The second is from before temporary passwords. */
const REFUSED = ['This temporary password no longer works.', 'Username or password is incorrect.']

/** What the reply to the lookup says is wrong, or '' when the database was read. */
export function databaseProblem(status, body = '') {
  if (status === 540) return PAUSED
  let reply = null
  try { reply = JSON.parse(body) } catch { /* Not every reply is JSON. */ }
  if (status === 401 && REFUSED.includes(reply?.error)) return ''
  const code = String(reply?.code ?? '').replace(/[^\w-]/g, '').slice(0, 20)
  return `Sign-in could not read from the database. It answered with status ${status}${code && ` (${code})`}.`
}

/** What a request that got no reply says is wrong. */
export const silence = (error, what) => error?.cause?.code === 'ENOTFOUND' && what === 'database' ? PAUSED : `The ${what} did not answer.`

const asking = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })

async function checkDatabase(url, key) {
  try {
    const reply = await asking(`${url.trim().replace(/\/+$/, '')}/functions/v1/username-login`, {
      method: 'POST',
      headers: { apikey: key.trim(), Authorization: `Bearer ${key.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(LOOKUP),
    })
    return databaseProblem(reply.status, await reply.text())
  } catch (error) {
    return silence(error, 'database')
  }
}

async function checkSite(url) {
  try {
    const reply = await asking(url)
    return reply.ok ? '' : `The site answered with status ${reply.status}.`
  } catch (error) {
    return silence(error, 'site')
  }
}

/** Tries a few times before calling it a problem, so that a short hiccup alerts nobody. */
export async function lasting(check, { times = 4, wait = 45_000 } = {}) {
  for (let left = times; ; left -= 1) {
    const problem = await check()
    if (!problem || left <= 1) return problem
    console.log(`${problem} Trying again.`)
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key, SITE_URL: site } = process.env
  if (!url || !key || !site) {
    console.log('The address or key is missing, so nothing was checked.')
    process.exit(1)
  }
  const problems = (await Promise.all([lasting(() => checkDatabase(url, key)), lasting(() => checkSite(site))])).filter(Boolean)
  console.log(problems.join('\n') || 'The database and the site both answered.')
  if (problems.length) process.exitCode = 1
}
