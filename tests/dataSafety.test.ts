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
    // Asked for as (select auth.uid()), because the indexes cannot be used otherwise. See 20261231180000_lighter_loading.sql.
    const open = await names(`
      select tablename || '.' || policyname as name from pg_policies where schemaname = 'public' and permissive = 'PERMISSIVE'
      and not (coalesce(qual, with_check) ~* '^\\(*(user_id|id) = \\( select auth\\.uid\\(\\)' and coalesce(with_check, qual) ~* '^\\(*(user_id|id) = \\( select auth\\.uid\\(\\)' and coalesce(qual, '') || coalesce(with_check, '') !~* '\\mor\\M')`)
    expect(open).toEqual([])
  })

  it('gives nothing to someone who is not signed in', async () => {
    expect(await names(`select relname as name from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p', 'v', 'm') and has_table_privilege('anon', oid, 'select, insert, update, delete')`)).toEqual([])
  })

  it('has no view or function that steps around those rules', async () => {
    expect(await names(`select relname as name from pg_class where relnamespace = 'public'::regnamespace and (relkind = 'm' or (relkind = 'v' and not coalesce(reloptions::text, '') ~ 'security_invoker=(true|on)'))`)).toEqual([])
    // These run only when an account is made or changed, except the last, which nobody signed in or out may call.
    const accounts = ['handle_new_user', 'sync_profile_email', 'username_available']
    // Family sharing. These check who is asking and what is shared. tests/family.test.ts tries to get past them.
    const family = ['add_family_entry', 'answer_family_invite', 'cancel_family_invite', 'family_status', 'family_goals', 'invite_family', 'remove_family_entry', 'stop_family', 'agree_family_ledger', 'my_family_everything', 'set_family_everything', 'my_family_plans', 'my_family_bills', 'set_family_bills', 'set_family_plans', 'family_plans', 'add_family_plan', 'confirm_from_own', 'undo_confirm_from_own', 'take_back_entry', 'family_ledger', 'remove_family_payment']
    // Approval of new accounts. The first runs only when an account is made or renamed, and the second tells a person about their own account. tests/approval.test.ts covers both.
    const approval = ['list_account_for_approval', 'account_approved']
    // Emails and help with signing in. The app can call only ask_for_help and my_account_email. tests/accountHelp.test.ts covers them all.
    const help = ['ask_for_help', 'copy_email_to_help_requests', 'finish_temporary_password', 'my_account_email', 'save_account_email', 'temporary_password', 'temporary_password_works', 'use_temporary_password']
    // Limits on wrong passwords and new accounts. Only the sign-in functions on the server can call them. tests/signInLimits.test.ts covers them.
    const limits = ['sign_in_worked', 'start_sign_in', 'start_sign_up']
    // The People screen. Each one the app can call refuses everyone who does not run the ledger. tests/people.test.ts covers them all.
    const people = ['close_help_request', 'decline_account', 'help_with_password', 'is_admin', 'make_admin', 'people_screen', 'people_waiting', 'runs_ledger', 'set_account_approved']
    // Used by the family ones. Nobody can call them directly.
    const helpers = ['family_account_balance', 'family_card_owed', 'family_loan_left', 'family_partner', 'family_pot_saved', 'family_members', 'family_expenses', 'family_view', 'family_everything', 'fill_family_shares', 'family_sees_income', 'family_confirmed_with', 'family_plan_rows', 'family_expenses_seen', 'forget_shared_with', 'keep_taken_visible', 'keep_taken_single', 'restore_family_confirm', 'share_new_item', 'family_everything_pots', 'fill_family_pots', 'share_new_pot', 'give_entry_back']
    // The first runs when a card purchase is saved, and changes only the bill of that card. The second runs when a payment is added, changed or deleted, and changes only the marks of that expense. The one between them runs when a private repeating entry is deleted, and notes its day on its own rule. tests/statementUploads.test.ts and tests/familyLedger.test.ts cover them. Nobody can call them directly.
    const bills = ['card_purchase_on_outstanding', 'note_private_cleared', 'note_payment_changed']
    // Joint accounts. The app can call the first ones, which check who is asking and what they share. Nobody can call the second ones directly. tests/jointAccounts.test.ts covers them all.
    const joint = ['my_accounts', 'joint_moves', 'joint_outlook', 'joint_half', 'joint_entries', 'joint_same_entry', 'invite_joint', 'cancel_joint_invite', 'answer_joint_invite', 'stop_joint', 'joint_status', 'joint_notes_seen', 'joint_totals']
    const jointHelpers = ['add_account_owner', 'account_user_moves', 'account_gaps', 'joint_tell', 'note_joint_entry', 'end_joint', 'leave_joint_accounts', 'keep_joint_account']
    // Shared credit cards, in the same way. tests/sharedCards.test.ts covers them all.
    const cards = ['my_cards', 'shared_card_dues', 'shared_card_purchases', 'shared_card_payments', 'shared_card_bills', 'shared_card_gaps', 'card_entries', 'card_same_entry', 'invite_card', 'set_card_payer', 'stop_card', 'card_totals']
    const cardHelpers = ['add_card_owner', 'card_pieces', 'card_paid', 'card_walk', 'check_shared_card_payment', 'check_card_payer', 'end_card', 'keep_shared_card']
    expect((await names(`select proname as name from pg_proc where pronamespace = 'public'::regnamespace and prosecdef`)).sort()).toEqual([...accounts, ...family, ...approval, ...help, ...limits, ...people, ...helpers, ...bills, ...joint, ...jointHelpers, ...cards, ...cardHelpers].sort())
    expect(await names(`select proname as name from pg_proc where pronamespace = 'public'::regnamespace and proname in (${[...helpers, ...bills, ...jointHelpers, ...cardHelpers, 'joint_entry_state', 'card_entry_state'].map((name) => `'${name}'`)}) and (has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute'))`)).toEqual([])
    expect(await names(`select proname as name from pg_proc where proname = 'username_available' and (has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute'))`)).toEqual([])
  })

  it('reads statement files in the browser and never sends them', () => {
    const reader = readFileSync('src/services/pdfText.ts', 'utf8')
    expect(reader).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|supabase|repository/i)
    const source = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((path) => /\.tsx?$/.test(path)).map((path) => readFileSync(`src/${path}`, 'utf8')).join('\n')
    expect(source).not.toMatch(/\.storage\b|new FormData|fetch\(|sendBeacon/)
  })
})
