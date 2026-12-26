// Runs the database files the live project does not have yet. .github/workflows/deploy-pages.yml calls it before each publish.
// It needs SUPABASE_ACCESS_TOKEN, and VITE_SUPABASE_URL to know which project.
import { readFileSync, readdirSync } from 'node:fs'
import { updateDatabase } from './databaseUpdates.mjs'

const token = process.env.SUPABASE_ACCESS_TOKEN
const project = /^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/.exec((process.env.VITE_SUPABASE_URL ?? '').trim())?.[1]

async function query(sql) {
  const reply = await fetch(`https://api.supabase.com/v1/projects/${project}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  })
  const body = await reply.json().catch(() => null)
  if (reply.status === 401 || reply.status === 403) throw new Error('Supabase refused the access token. It may have ended, or lack the Database permission.')
  if (!reply.ok) throw new Error(body?.message ?? `Supabase answered ${reply.status}.`)
  return Array.isArray(body) ? body : []
}

try {
  if (!token) throw new Error('SUPABASE_ACCESS_TOKEN is not set.')
  if (!project) throw new Error('VITE_SUPABASE_URL is not the address of a Supabase project.')
  const files = readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql'))
  await updateDatabase({ query, files: files.map((name) => ({ name, sql: readFileSync(`supabase/migrations/${name}`, 'utf8') })), log: console.log })
} catch (error) {
  console.log(`::error::${error.message.replaceAll('\n', '%0A')}`)
  process.exitCode = 1
}
