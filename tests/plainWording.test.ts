import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyAuthFailure } from '../src/domain/authRules'
import { AppError, RAISED, isLinked, mapSupabaseError, plainError } from '../src/services/errors'

/** Words that belong to how the app is built. People using it must never read them. */
const INTERNAL = /supabase|\bsql\b|\.sql\b|migration|postgres|pgrst|database|schema|\brpc\b|\bjwt\b|\bapi\b|\bhttp\b|\bserver\b|edge function|non-2xx|deploy|foreign key|constraint|row-level|relation "|local storage|\.env\b|VITE_|environment variable|\bnull\b|\bundefined\b|stack trace/i

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  }).filter((path) => /\.tsx?$/.test(path) && !path.endsWith('.d.ts'))
}

/** Text in the source that could reach a screen: anything between tags, and any string that reads as words. */
function screenText(path: string, source: string): string[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return
    if (ts.isCallExpression(node) && node.expression.getText(file).startsWith('console.')) return
    // The database's own texts are the keys here. Only the values are shown.
    if (ts.isPropertyAssignment(node)) return visit(node.initializer)
    if (ts.isJsxText(node)) found.push(node.text)
    else if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && (/\s/.test(node.text.trim()) || /\.sql\b/.test(node.text))) found.push(node.text)
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found.map((text) => text.replace(/\s+/g, ' ').trim()).filter(Boolean)
}

describe('internal details stay off the screen', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => undefined) })
  afterEach(() => { vi.restoreAllMocks() })

  it('has no internal wording in any text the app can show', () => {
    const leaks = [...filesUnder('src').flatMap((path) => screenText(path, readFileSync(path, 'utf8')).filter((text) => INTERNAL.test(text)).map((text) => `${path}: ${text}`)), ...(INTERNAL.test(readFileSync('index.html', 'utf8').match(/<title>.*<\/title>/)?.[0] ?? '') ? ['index.html'] : [])]
    expect(leaks).toEqual([])
  })

  it('notices such wording when it is added', () => {
    const shown = screenText('x.tsx', "const a = <p>Your database needs an update.</p>; const b = 'Run 1.sql in the editor'; console.error('Supabase said no')")
    expect(shown.filter((text) => INTERNAL.test(text))).toHaveLength(2)
  })

  it('never shows the text of an error directly on a screen', () => {
    const screens = [...filesUnder('src/views'), ...filesUnder('src/components'), 'src/App.tsx']
    expect(screens.filter((path) => /\b\w*(err|error)\??\.message\b|String\((err|error)\)/i.test(readFileSync(path, 'utf8')))).toEqual([])
  })

  it('has plain words for every check the database makes', () => {
    const raised = readdirSync('supabase/migrations').flatMap((name) => [...readFileSync(join('supabase/migrations', name), 'utf8').matchAll(/raise exception '((?:[^']|'')*)'/gi)].map((match) => match[1].replaceAll("''", "'")))
      .filter((text) => !/^Run \S+\.sql before/.test(text))
    expect(raised.length).toBeGreaterThan(20)
    expect([...new Set(raised)].filter((text) => !Object.hasOwn(RAISED, text))).toEqual([])
  })

  it('turns raw failures into plain words and keeps the detail in the console', () => {
    const raw = [
      { code: '23503', message: 'update or delete on table "accounts" violates foreign key constraint "expenses_account_user_fk" on table "expenses"' },
      { code: '23514', message: 'new row for relation "expenses" violates check constraint "expenses_amount_check"' },
      { code: '23505', message: 'duplicate key value violates unique constraint "categories_user_name"' },
      { code: '22P02', message: 'invalid input syntax for type uuid: "x"' },
      { code: 'PGRST205', message: "Could not find the table 'public.people' in the schema cache" },
      { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' },
      { code: 'PGRST301', message: 'JWT expired' },
      { code: '42501', message: 'new row violates row-level security policy for table "expenses"' },
      { message: 'TypeError: Failed to fetch' },
      { code: 'XX000', message: 'internal error in relation "loans"' },
      {},
    ]
    for (const failure of raw) {
      const shown = mapSupabaseError(failure).message
      expect(shown).not.toMatch(INTERNAL)
      if (failure.message) expect(shown).not.toContain(failure.message)
    }
    expect(console.error).toHaveBeenCalledTimes(raw.length)
    expect(isLinked(mapSupabaseError(raw[0]))).toBe(true)
    expect(mapSupabaseError({ code: 'P0001', message: 'Payment must be positive' }).message).toBe('Enter an amount above zero.')
  })

  it('shows only messages written for people', () => {
    expect(plainError(new AppError('Choose a card.'), 'Could not save.')).toBe('Choose a card.')
    expect(plainError(new TypeError("Cannot read properties of undefined (reading 'id')"), 'Could not save.')).toBe('Could not save.')
    expect(plainError('odd')).not.toMatch(INTERNAL)
  })

  it('explains sign-in failures without saying how sign-in works', () => {
    for (const functionName of ['username-login', 'username-signup'] as const) {
      for (const input of [
        { status: 401, payload: { message: 'Invalid JWT' } }, { status: 404, payload: { message: 'Requested function was not found' } },
        { status: 500, payload: { error: 'Username sign-in is not configured.' } }, { status: 500, payload: { error: 'relation "profiles" does not exist' } },
        { status: 502, payload: { message: '<html>Bad gateway</html>' } }, { status: null, payload: null, message: 'Failed to send a request to the Edge Function' },
        { status: 401, payload: { error: 'Email not confirmed' } }, { status: 500, payload: null },
      ]) {
        const shown = classifyAuthFailure({ ...input, functionName }).message
        expect(shown).not.toMatch(INTERNAL)
        expect(shown).not.toMatch(/function|configured|confirmed|relation|gateway|<|\d{3}|username-/i)
      }
    }
    expect(classifyAuthFailure({ status: 400, payload: { error: 'Password must be at least 8 characters and include a letter and a number.' }, functionName: 'username-signup' }).message).toMatch(/^Password must be/)
  })
})
