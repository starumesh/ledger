# Ledger task checklist

Source of truth for the personal finance app in this repository. Status is updated only from evidence.

Status meanings: NOT STARTED, IN PROGRESS, BUILT, VERIFIED, BLOCKED, FAILED.

Live Supabase connectivity stays BLOCKED until the user creates a project and sets `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Local typecheck, unit tests, and in-process Postgres tests do not require that project.

| ID | Description | Acceptance criteria | Dependencies | Status |
|---|---|---|---|---|
| P0-T01 | Master checklist | This file lists every requirement from the conversation with IDs, acceptance criteria, dependencies, and a legal status. | None | VERIFIED |
| P1-T01 | Vite + React + TypeScript app | `npm run build` runs `tsc --noEmit` and `vite build` successfully. | P0-T01 | VERIFIED |
| P1-T02 | Configuration gate | If Supabase URL or publishable key is missing, the UI explains exactly what to set and does not show fake balances or sample metrics. | P1-T01 | VERIFIED |
| P1-T03 | App shell | Responsive navigation across dashboard, expenses, income, cards, loans, receivables, analytics, and settings. Month can be changed. | P1-T01 | BUILT |
| P1-T04 | Client validation and errors | Auth and money forms validate before submit. Submit buttons disable while a request is in flight. Supabase errors map to readable messages. | P1-T01 | BUILT |
| P2-T01 | Environment files | `.env.example` lists only `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. `.gitignore` ignores `.env` and `.env.local`. No service-role key in `src/`. | P1-T01 | VERIFIED |
| P2-T02 | Supabase client | Browser client uses the publishable key only, persists sessions, and is created only when configured. | P2-T01 | VERIFIED |
| P2-T03 | Repository layer | Screens read and write through `src/services/repository.ts`. Failures throw; they do not fall back to mock data. | P2-T02 | BUILT |
| P3-T01 | Migration tables | `supabase/migrations` creates profiles, categories, financial_accounts, credit_cards, card_statements, card_statement_payments, expenses, expense_payments, income_entries, loans, loan_installments, loan_installment_payments, receivables, receivable_repayments, recurring_rules, dashboard_preferences. UUID PKs, `user_id`, timestamps. | P0-T01 | VERIFIED |
| P3-T02 | Money and dates | Money columns are `numeric(14,2)`. Billing and payment dates are `date`. Event times are `timestamptz`. Status and amount checks exist. | P3-T01 | VERIFIED |
| P3-T03 | Same-user foreign keys | Composite keys prevent an account, card, loan, category, or receivable owned by another user from being referenced. | P3-T01 | VERIFIED |
| P3-T04 | Indexes | Filtered columns (user, due date, payment date, loan, card, username) are indexed. | P3-T01 | VERIFIED |
| P3-T05 | Profile trigger | New auth user gets a profile, default categories, and dashboard preferences. Username unique. Passwords are not stored in `public`. | P3-T01 | VERIFIED |
| P4-T01 | Row level security | RLS enabled and forced on every user-owned table. Select, insert, update, and delete are limited to `auth.uid()`. Unauthenticated role has no table access. | P3-T01 | VERIFIED |
| P4-T02 | user_id enforcement | Inserts store `auth.uid()` when a session exists. A client-supplied other user id does not stick. | P4-T01 | VERIFIED |
| P4-T03 | Isolation proof | A repeatable test shows user B cannot read, update, or delete user A's rows and cannot attach A's category. | P4-T01 | VERIFIED |
| P5-T01 | Register and login | Create account collects username, password, and confirmation. Login is username and password. A taken username and a wrong password are distinct, readable errors. | P2-T02, P3-T05 | BUILT |
| P5-T02 | Immediate session | Signup does not treat a missing session or “email not confirmed” as success. The server creates the user with `email_confirm: true` and returns a session. The project should have Confirm email off. | P5-T01 | BUILT |
| P5-T03 | Password reset removed | The interface has no reset link, screen, or copy, and the app does not route to a reset view. | P5-T01 | VERIFIED |
| P5-T04 | Session and routes | Session restores on reload. App sections are unavailable without a session. Logout clears it. | P5-T01 | BUILT |
| P5-T05 | Profile settings | User can edit display name, username, currency, and timezone. Defaults are INR and Asia/Kolkata. Display name defaults from the username. The internal auth email is not shown. | P5-T01 | BUILT |
| P5-T06 | Username login | Username sign-in goes through `username-login`. The browser derives nothing from a public table and never queries username to email. | P5-T01 | BUILT |
| P5-T07 | Auth rate limits | Docs describe Supabase Auth rate limits and do not claim a client-side counter is rate limiting. | P5-T01 | VERIFIED |
| P6-T01 | Amortization | `create_loan` builds a reducing-balance schedule. Principal components sum to the original amount. Interest and principal are stored separately. | P3-T01 | VERIFIED |
| P6-T02 | EMI payments | Partial payments allocate interest first. Prepayment and term changes rebuild only unpaid future rows. Foreclosure stops future dues. Outstanding principal is original minus principal applied, never original minus full EMI cash. | P6-T01 | VERIFIED |
| P6-T03 | Monthly report | `month_report` returns opening cash, expected income, income received, expenses paid, upcoming and overdue expenses, EMIs due, EMI payments, card dues, loan outstanding principal, receivables, expected repayments, projected closing, and actual cash. | P6-T01 | VERIFIED |
| P6-T04 | No double counting | Card purchases are not cash outflows. Card statement payments are cash and are not expenses. EMI cash is not also an expense. Receivable repayment is not income. Loan principal is not added to this month's EMI obligation. | P6-T03 | VERIFIED |
| P6-T05 | Paid later | An expense due in January and paid in February counts as a January obligation and a February cash outflow. | P6-T03 | VERIFIED |
| P6-T06 | Analytics ranges | Calendar year, Indian financial year (1 Apr–31 Mar), calendar and financial quarters, and a custom range all call the same period SQL. January belongs to the financial year that started the previous April. | P6-T03 | VERIFIED |
| P7-T01 | Dashboard | Metrics, projection lines, upcoming dues, EMI summary, and an income-versus-outflow chart render server figures. Widgets can be hidden. | P6-T03, P2-T03 | BUILT |
| P7-T02 | Expenses | Create, edit, delete, search, category filter, partial payments, and recurring rules. Fields cover name, category, amount, method, account or card, billing, due, payment, notes. | P2-T03, P6-T04 | BUILT |
| P7-T03 | Income | Expected and received credits with categories, dates, notes, and recurrence. | P2-T03 | BUILT |
| P7-T04 | Credit cards | Multiple cards, limits, cycles, statements, purchases, and payments. Outstanding and available limit come from SQL. | P6-T04, P2-T03 | BUILT |
| P7-T05 | Loans and EMIs | Loan book, EMI tracker, schedule, partial pay, prepayment, foreclosure, and term changes. Informal borrowings use the same loan module. | P6-T02, P2-T03 | BUILT |
| P7-T06 | Receivables | Lending and multiple repayments. Outstanding comes from SQL. | P6-T04, P2-T03 | BUILT |
| P7-T07 | Configuration | Enable or disable categories, add custom categories, add accounts, edit opening balances, toggle widgets. | P2-T03 | BUILT |
| P7-T08 | Analytics screen | Year, financial year, quarter, and custom range views with monthly series. | P6-T06, P2-T03 | BUILT |
| P7-T09 | Empty and error states | Lists and the dashboard have loading, empty, and error states. | P7-T01 | BUILT |
| P7-T10 | Optional browser import | If a legacy `ledger.v1` payload exists in localStorage, the user can import it once with duplicate protection. If it does not exist, the UI says so and does not invent rows. | P2-T03 | BUILT |
| P8-T01 | Vitest invariants | Tests cover auth validation, session gating, FY January boundary, amortization, partial payments, card double-count, receivable repayment, and paid-later projection. | P6-T04, P5-T01 | VERIFIED |
| P8-T02 | Database tests | In-process Postgres runs the migration, RLS isolation, and SQL report invariants when the runner is installed. | P4-T03, P6-T05 | VERIFIED |
| P8-T03 | Hosted RLS script | `supabase/tests/rls_isolation.sql` is runnable against a configured project. | P4-T03 | BUILT |
| P8-T04 | Docs | README, `docs/SUPABASE_SETUP.md`, `docs/DATABASE_SCHEMA.md`, and `docs/SECURITY.md` match the implementation. | P3-T01, P5-T07 | VERIFIED |
| P9-T01 | Production build | `npm run build` exits 0 on the final tree. | P1-T01 | VERIFIED |
| P9-T02 | Test suite | `npm test` exits 0. Results in this file match the command output. | P8-T01 | VERIFIED |
| P9-T03 | Config screen smoke | Dev server renders the configuration-required screen when env vars are absent. | P1-T02 | VERIFIED |
| P9-T04 | Hosted project | Apply migrations, turn Confirm email off, deploy `username-signup` and `username-login`, create two users, and run live RLS. | P8-T03, P5-T06 | BLOCKED |

## Counts

- Total tasks: 47
- VERIFIED: 27
- BUILT: 19
- BLOCKED: 1
- IN PROGRESS: 0
- NOT STARTED: 0
- FAILED: 0

## Remaining notes

- P9-T04 is blocked on a live project check: apply the migrations (including the username lookup revoke), turn Confirm email off, deploy `username-signup` and `username-login`, and create two users if you want a hosted RLS check. This workspace did not sign up a test user.
- P1-T03, P1-T04, P5-T01, P5-T02, P5-T04 through P5-T06, and P7-T01 through P7-T10 are implemented and typechecked. The auth screens were exercised locally only when the dev server was available. Do not treat them as verified against a live project.
- P5-T02: `signupSessionDecision` treats “Email not confirmed” as a failure, including when tokens are also present. The edge function was not invoked against Supabase.
- P5-T03: `tests/auth.test.ts` reads the auth screen and app shell and checks that reset and confirm-email success copy are gone.
- P5-T04: `sessionAllowsApp` is unit-tested. Restoring a real Supabase session on reload was not exercised.
- P5-T06: `tests/static.test.ts` confirms the browser does not select profile emails and does not call `username_available`. The login function reads `profiles.email` with the service role. It was not invoked.
- P8-T03: `supabase/tests/rls_isolation.sql` is the hosted checklist. The assertions were executed in `tests/postgres.test.ts`, not against the user's project.
- Card statements, card statement payments, and expense payments are extra tables. The requested list did not name them, but statement settlement and partial or late payments cannot be modeled without them.
- Informal debts are loans of type `other`. There is no second debt ledger, so an EMI is not also an expense.
- A prepayment or term change is rejected while a partial installment is still open. Foreclosure is allowed and closes the remaining rows.
- The profile timezone is stored. Report dates are the civil dates entered; they are not shifted by that timezone.
- The analytics screen chooses the date range in the client. The totals for that range still come from `period_report` / `period_series`.

## Verification log

Commands were run in `/Users/umesh/ledger` on the final tree.

- `npm test` — pass. 4 files, 14 tests. Vitest 3.2.7. Includes confirm-password mismatch, username normalization, and the rule that “email not confirmed” is not a successful signup.
- `npm run build` — pass. `tsc --noEmit` and Vite build completed.
- Local screens at `http://127.0.0.1:5173/#/register` and `#/login` show one field per row. A mismatched confirmation shows “Password confirmation does not match.” and does not call account creation. Opening `#/reset` returns to sign-in. No live signup was performed.
- `npm run build` — pass. `tsc --noEmit` and Vite build completed. Output in `dist/`.
- Dev server `npm run dev -- --host 127.0.0.1 --port 5173`, then opened `http://127.0.0.1:5173/`. The page title was Ledger and the only screen was “Supabase configuration required”. No balances were shown.
- Postgres cases that passed inside `tests/postgres.test.ts`: user B cannot read, update, or delete user A’s expense; a cross-user category insert fails; a spoofed `user_id` is overwritten; anon cannot select expenses; a 12% schedule’s principal sums to 12000 and the unpaid EMI total is greater than principal; a 120 interest-only payment leaves principal unchanged; January 2024 cash is 112400 with the card purchase excluded from cash and the card payment included once; the grocery bill due in January and paid in February is overdue in January and cash in February; a receivable repayment does not create income; prepayment, term change, and foreclosure behave as specified.
- Not run: any call to a hosted Supabase project. No URL or publishable key is configured.
