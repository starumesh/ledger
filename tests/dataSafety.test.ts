import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/** Backs the points on the sign-in screen. If one of these fails, fix the cause or change what that screen says. */
const db = new PGlite()

beforeAll(async () => {
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema if not exists auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  `)
  for (const file of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
}, 60000)
afterAll(() => db.close())

const names = async (sql: string) => (await db.query<{ name: string }>(sql)).rows.map((row) => row.name)

describe('what the sign-in screen promises', () => {
  it('keeps every table to its owner', async () => {
    const tables = await names(`select relname as name from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')`)
    expect(tables.length).toBeGreaterThan(15)
    expect(await names(`select relname as name from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') and not (relrowsecurity and relforcerowsecurity)`)).toEqual([])
    const open = await names(`
      select tablename || '.' || policyname as name from pg_policies where schemaname = 'public'
      and not (coalesce(qual, with_check) ~ '^\\(*(user_id|id) = auth\\.uid\\(\\)' and coalesce(with_check, qual) ~ '^\\(*(user_id|id) = auth\\.uid\\(\\)' and coalesce(qual, '') || coalesce(with_check, '') !~* '\\mor\\M')`)
    expect(open).toEqual([])
  })

  it('gives nothing to someone who is not signed in', async () => {
    expect(await names(`select relname as name from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p', 'v', 'm') and has_table_privilege('anon', oid, 'select, insert, update, delete')`)).toEqual([])
  })

  it('has no view or function that steps around those rules', async () => {
    expect(await names(`select relname as name from pg_class where relnamespace = 'public'::regnamespace and (relkind = 'm' or (relkind = 'v' and not coalesce(reloptions::text, '') ~ 'security_invoker=(true|on)'))`)).toEqual([])
    // These run only when an account is made or changed, except the last, which nobody signed in or out may call.
    expect((await names(`select proname as name from pg_proc where pronamespace = 'public'::regnamespace and prosecdef`)).sort()).toEqual(['handle_new_user', 'sync_profile_email', 'username_available'])
    expect(await names(`select proname as name from pg_proc where proname = 'username_available' and (has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute'))`)).toEqual([])
  })

  it('reads statement files in the browser and never sends them', () => {
    const reader = readFileSync('src/services/pdfText.ts', 'utf8')
    expect(reader).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|supabase|repository/i)
    const source = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((path) => /\.tsx?$/.test(path)).map((path) => readFileSync(`src/${path}`, 'utf8')).join('\n')
    expect(source).not.toMatch(/\.storage\b|new FormData|fetch\(|sendBeacon/)
  })
})
