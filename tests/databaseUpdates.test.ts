import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, describe, expect, it } from 'vitest'
import { RUN_BY_HAND, updateDatabase } from '../scripts/databaseUpdates.mjs'

const files = readdirSync('supabase/migrations').sort().map((name) => ({ name, sql: readFileSync(`supabase/migrations/${name}`, 'utf8') }))
const byHand = files.filter((file) => file.name.split('_')[0] in RUN_BY_HAND)
let db: PGlite

const start = async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  `)
}
afterEach(() => db.close())
/** Several statements in one go, as the live project gets them. They succeed or fail together. */
const query = async (sql: string) => (await db.exec(sql)).at(-1)?.rows as any[] ?? []
const update = (list = files) => updateDatabase({ query, files: list })
const recorded = async () => (await query('select version from supabase_migrations.schema_migrations order by version')).map((row) => row.version)

describe('automatic database updates', () => {
  it('runs every file on a new project, then nothing', async () => {
    await start()
    expect(await update()).toEqual(files.map((file) => file.name))
    expect(await recorded()).toEqual(files.map((file) => file.name.split('_')[0]))
    expect(await update()).toEqual([])
  })

  it('sees which files were run by hand, however far that went', async () => {
    await start()
    for (const [index, file] of byHand.entries()) {
      await db.exec(file.sql)
      const [found] = await query(`select ${Object.entries(RUN_BY_HAND).map(([version, there]) => `(${there}) as "${version}"`).join(', ')}`)
      expect(Object.keys(found).filter((version) => found[version]).sort()).toEqual(byHand.slice(0, index + 1).map((item) => item.name.split('_')[0]))
    }
  })

  it('writes those down, and runs only the rest', async () => {
    await start()
    for (const file of byHand.slice(0, -2)) await db.exec(file.sql)
    expect(await update()).toEqual(files.slice(byHand.length - 2).map((file) => file.name))
    expect(await recorded()).toHaveLength(files.length)
  })

  it('stops when a file was left out, and changes nothing', async () => {
    await start()
    // account_help was skipped, which sign_in_limits would refuse, so stand in for it with the table that shows it ran.
    for (const file of byHand.slice(0, -4)) await db.exec(file.sql)
    await db.exec('create table public.account_tries (id int)')
    await expect(update()).rejects.toThrow(/have not run, but newer ones have: 20261231120000_account_help\.sql, 20261231150000_safe_payments\.sql/)
    expect(await recorded()).toEqual([])
  })

  it('keeps nothing of a file that fails, and tries it again next time', async () => {
    await start()
    const first = { name: '20270101000000_first.sql', sql: "create table one (id int); comment on table one is 'It''s $file$ here'" }
    const second = (sql: string) => ({ name: '20270102000000_second.sql', sql })
    await expect(update([first, second('create table two (id int); select nothing_like_this();')])).rejects.toThrow(/20270102000000_second\.sql failed, and nothing from it was kept/)
    expect(await query(`select to_regclass('one') is not null as one, to_regclass('two') is not null as two`)).toEqual([{ one: true, two: false }])
    expect(await recorded()).toEqual(['20270101000000'])
    expect(await update([first, second('create table two (id int)')])).toEqual(['20270102000000_second.sql'])
    await expect(update([first, { ...first, name: '20270101000000_again.sql' }])).rejects.toThrow(/Two database files start with 20270101000000/)
  })
})
