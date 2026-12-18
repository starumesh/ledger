import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return filesUnder(path)
    return [path]
  })
}

describe('secrets stay out of the browser bundle', () => {
  it('does not ship a service role key or a hard-coded project URL', () => {
    const source = filesUnder('src').filter((path) => path.endsWith('.ts') || path.endsWith('.tsx'))
    const blob = source.map((path) => readFileSync(path, 'utf8')).join('\n')
    expect(blob).not.toMatch(/service_role/i)
    expect(blob).not.toMatch(/SUPABASE_SERVICE_ROLE/)
    expect(blob).not.toMatch(/eyJ[A-Za-z0-9_-]{20,}/)
    expect(readFileSync('.gitignore', 'utf8')).toMatch(/\.env/)
    expect(readFileSync('.env.example', 'utf8')).toContain('VITE_SUPABASE_PUBLISHABLE_KEY')
    expect(readFileSync('.env.example', 'utf8')).not.toMatch(/SERVICE_ROLE/)
  })

  it('keeps account creation on the server and does not look up emails from a public table', () => {
    const source = filesUnder('src').filter((path) => path.endsWith('.ts') || path.endsWith('.tsx')).map((path) => readFileSync(path, 'utf8')).join('\n')
    expect(source).not.toMatch(/from\('profiles'\)\.select\('email'\)/)
    expect(source).not.toMatch(/username_available/)
    expect(source).toContain('users.ledger.invalid')
    const login = readFileSync('supabase/functions/username-login/index.ts', 'utf8')
    const signup = readFileSync('supabase/functions/username-signup/index.ts', 'utf8')
    expect(login).toContain('SUPABASE_SERVICE_ROLE_KEY')
    expect(login).toContain("from('profiles')")
    expect(login).toContain('legacy_account')
    expect(signup).toContain('SUPABASE_SERVICE_ROLE_KEY')
    expect(signup).toContain('email_confirm: true')
    expect(signup).toContain('users.ledger.invalid')
    expect(readFileSync('supabase/migrations/20261218130000_revoke_username_lookup.sql', 'utf8')).toMatch(/revoke execute on function public.username_available/)
  })
})
