import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import ts from 'typescript'

/**
 * Runs the real sign-in functions and migrations in this process. Only Supabase Auth is a stand-in: it keeps passwords and
 * sessions in memory, and ends every session of an account when its password is replaced, as the hosted one does.
 */
export async function signInBackend() {
  const db = new PGlite()
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
    create schema if not exists auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `)
  for (const file of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))

  const users = new Map<string, { id: string; password: string }>()
  const sessions = new Map<string, string>()
  const refuse = { weak: false }
  /** Settings of the functions that are not always there. */
  const optional: Record<string, string | undefined> = { TURNSTILE_SECRET_KEY: undefined }
  let count = 0

  async function rpc(role: 'anon' | 'authenticated' | 'service_role', name: string, args: Record<string, unknown> = {}, user = '') {
    const keys = Object.keys(args)
    await db.exec(`select set_config('request.jwt.claim.sub', '${user}', false); set role ${role};`)
    try {
      const { rows } = await db.query<{ v: unknown }>(`select ${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(', ')}) as v`, Object.values(args))
      return { data: rows[0].v, error: null }
    } catch (error) {
      return { data: null, error: { message: (error as Error).message, code: (error as { code?: string }).code } }
    } finally {
      await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`)
    }
  }

  const end = (keep: (token: string, id: string) => boolean) => { for (const [token, id] of sessions) if (!keep(token, id)) sessions.delete(token) }
  const createClient = () => ({
    rpc: (name: string, args: Record<string, unknown>) => rpc('service_role', name, args),
    from: () => ({ select: () => ({ eq: (_: string, username: string) => ({ maybeSingle: async () => ({ data: (await db.query('select id, email from profiles where username = $1', [username])).rows[0] ?? null, error: null }) }) }) }),
    auth: {
      async signInWithPassword({ email, password }: { email: string; password: string }) {
        const user = users.get(email)
        if (user?.password !== password) return { data: { session: null }, error: { message: 'Invalid login credentials' } }
        const token = `token-${count += 1}`
        sessions.set(token, user.id)
        return { data: { session: { access_token: token, refresh_token: `refresh-${token}` } }, error: null }
      },
      admin: {
        async createUser({ email, password, user_metadata }: { email: string; password: string; user_metadata: object }) {
          if (users.has(email)) return { data: { user: null }, error: { message: 'User already registered' } }
          const id = crypto.randomUUID()
          try {
            await db.query('insert into auth.users values ($1, $2, $3)', [id, email, JSON.stringify(user_metadata)])
          } catch {
            return { data: { user: null }, error: { message: 'Database error creating new user' } }
          }
          users.set(email, { id, password })
          return { data: { user: { id } }, error: null }
        },
        async updateUserById(id: string, { password, email }: { password?: string; email?: string }) {
          if (email) {
            const [before, user] = [...users].find(([, user]) => user.id === id)!
            users.delete(before)
            users.set(email, user)
            await db.query('update auth.users set email = $2 where id = $1', [id, email])
            return { error: null }
          }
          if (refuse.weak) return { error: { code: 'weak_password', message: 'weak' } }
          for (const user of users.values()) if (user.id === id) user.password = password!
          end((_, owner) => owner !== id)
          return { error: null }
        },
        async deleteUser(id: string) {
          await db.query('delete from auth.users where id = $1', [id])
          for (const [email, user] of users) if (user.id === id) users.delete(email)
          end((_, owner) => owner !== id)
          return { error: null }
        },
        async signOut(token: string, scope: 'local' | 'others') {
          const owner = sessions.get(token)
          end((other, id) => id !== owner || (scope === 'local' ? other !== token : other === token))
          return { error: null }
        },
      },
    },
  })

  function load(name: string): (request: Request) => Promise<Response> {
    let handler: ((request: Request) => Promise<Response>) | undefined
    const source = readFileSync(`supabase/functions/${name}/index.ts`, 'utf8').replace(/^import .*$/m, '')
    const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    new Function('Deno', 'createClient', outputText)({ env: { get: (name: string) => name in optional ? optional[name] : 'set' }, serve: (fn: typeof handler) => { handler = fn } }, createClient)
    return handler!
  }
  const functions = { 'username-login': load('username-login'), 'username-signup': load('username-signup') }
  async function send(name: keyof typeof functions, body: object, headers: Record<string, string> = {}) {
    const response = await functions[name](new Request('http://x', { method: 'POST', headers, body: JSON.stringify(body) }))
    return { status: response.status, ...await response.json() as { access_token?: string; code?: string; error?: string } }
  }
  return { db, rpc, sessions, users, refuse, optional, send }
}
