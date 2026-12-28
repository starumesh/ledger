# Ledger task checklist

Source of truth for the personal finance app in this repository. Status is updated only from evidence.

Status meanings: NOT STARTED, IN PROGRESS, BUILT, VERIFIED, BLOCKED, FAILED.

Checked against `main` on 2026-12-28. VERIFIED means that a test covers it: unit and in-process Postgres tests, or the browser tests that run on every pull request against a Supabase made for that run. Neither says anything about the live project.

| ID | Description | Acceptance criteria | Dependencies | Status |
|---|---|---|---|---|
| P0-T01 | Master checklist | This file lists every requirement from the conversation with IDs, acceptance criteria, dependencies, and a legal status. | None | VERIFIED |
| P1-T01 | Vite + React + TypeScript app | `npm run build` runs `tsc --noEmit` and `vite build` successfully. | P0-T01 | VERIFIED |
| P1-T02 | Configuration gate | Without the Supabase URL or publishable key, the app says that it is not available and shows no balances. The console says what is missing. | P1-T01 | VERIFIED |
| P1-T03 | App shell | Ledger, Investments, Insights and Settings in the top bar, or as tabs on a phone. People is reached from Settings. The month can be changed. | P1-T01 | VERIFIED |
| P1-T04 | Client validation and errors | Auth and money forms validate before submit. Submit buttons disable while a request is in flight. Supabase errors map to readable messages. | P1-T01 | BUILT |
| P2-T01 | Environment files | `.env.example` lists `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, and the optional `VITE_TURNSTILE_SITE_KEY`. `.gitignore` ignores `.env` and `.env.local`. No service-role key in `src/`. | P1-T01 | VERIFIED |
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
| P5-T01 | Register and login | Create account collects username, contact email, password, and confirmation. Login is username and password. An unknown username and a wrong password give the same message. | P2-T02, P3-T05 | VERIFIED |
| P5-T02 | No false success | Signup does not treat a missing session or “email not confirmed” as success. The server creates the user with `email_confirm: true`. A new account then waits for approval. | P5-T01 | VERIFIED |
| P5-T03 | Password reset removed | The interface has no reset link, screen, or copy, and the app does not route to a reset view. | P5-T01 | VERIFIED |
| P5-T04 | Session and routes | Session restores on reload. App sections are unavailable without a session. Logout clears it. | P5-T01 | BUILT |
| P5-T05 | Profile settings | User can edit display name, username, currency, and timezone. Defaults are INR and Asia/Kolkata. Display name defaults from the username. The internal auth email is not shown. | P5-T01 | BUILT |
| P5-T06 | Username login | Username sign-in goes through `username-login`. The browser derives nothing from a public table and never queries username to email. | P5-T01 | VERIFIED |
| P5-T07 | Sign-in limits | Wrong passwords and new accounts are counted and limited in the database, on top of the limits of Supabase Auth. | P5-T01 | VERIFIED |
| P6-T01 | Amortization | `create_loan` builds a reducing-balance schedule. Principal components sum to the original amount. Interest and principal are stored separately. | P3-T01 | VERIFIED |
| P6-T02 | EMI payments | Partial payments allocate interest first. Prepayment and term changes rebuild only unpaid future rows. Foreclosure stops future dues. Outstanding principal is original minus principal applied, never original minus full EMI cash. | P6-T01 | VERIFIED |
| P6-T03 | Monthly report | `month_report` returns opening cash, expected income, income received, expenses paid, upcoming and overdue expenses, EMIs due, EMI payments, card dues, loan outstanding principal, receivables, expected repayments, projected closing, and actual cash. | P6-T01 | VERIFIED |
| P6-T04 | No double counting | Card purchases are not cash outflows. Card statement payments are cash and are not expenses. EMI cash is not also an expense. Receivable repayment is not income. Loan principal is not added to this month's EMI obligation. | P6-T03 | VERIFIED |
| P6-T05 | Paid later | An expense due in January and paid in February counts as a January obligation and a February cash outflow. | P6-T03 | VERIFIED |
| P6-T06 | Analytics ranges | Calendar year, Indian financial year (1 Apr–31 Mar), calendar and financial quarters, and a custom range all call the same period SQL. January belongs to the financial year that started the previous April. | P6-T03 | VERIFIED |
| P7-T01 | Ledger screen | Projected closing on demand, a stack of cards, loans and accounts, entries to confirm, bills to pay, and the month’s activity. Parts can be hidden in Settings. | P6-T03, P2-T03 | VERIFIED |
| P7-T02 | Expenses | Create, edit, delete, pay, search and filter. Partial payments are supported in the database but no longer have a form. | P2-T03, P6-T04 | VERIFIED |
| P7-T03 | Income | Expected and received credits with categories, dates, notes, and recurrence. | P2-T03 | VERIFIED |
| P7-T04 | Credit cards | Several cards with cycles, limits, purchases, payments and bills. Available limit and card health follow from them. | P6-T04, P2-T03 | VERIFIED |
| P7-T05 | Loans and EMIs | A loan with its lender, EMI, rate and months left, and paying its EMIs. Prepayment and foreclosure work in the database but no longer have a screen. | P6-T02, P2-T03 | VERIFIED |
| P7-T06 | Receivables | Lending and repayments, from the entry form. Outstanding comes from SQL. | P6-T04, P2-T03 | BUILT |
| P7-T07 | Settings | Categories, accounts, cards, people, loans, recurring entries, and which parts of the screens show. | P2-T03 | VERIFIED |
| P7-T08 | Insights screen | Month, year, financial year, quarter, and custom range views with monthly series. | P6-T06, P2-T03 | BUILT |
| P7-T09 | Empty and error states | Lists and the dashboard have loading, empty, and error states. | P7-T01 | BUILT |
| P7-T10 | Optional browser import | If a legacy `ledger.v1` payload exists in localStorage, the user can import it once with duplicate protection. If it does not exist, the UI says so and does not invent rows. | P2-T03 | BUILT |
| P8-T01 | Vitest rules | Tests cover the money rules, sign-in, permissions, and wording. | P6-T04, P5-T01 | VERIFIED |
| P8-T02 | Database tests | In-process Postgres runs the migration, RLS isolation, and SQL report invariants when the runner is installed. | P4-T03, P6-T05 | VERIFIED |
| P8-T03 | Hosted RLS script | `supabase/tests/rls_isolation.sql` is runnable against a configured project. | P4-T03 | BUILT |
| P8-T04 | Docs | README, `docs/SUPABASE_SETUP.md`, `docs/DATABASE_SCHEMA.md`, and `docs/SECURITY.md` match the implementation. | P3-T01, P5-T07 | VERIFIED |
| P8-T05 | Browser tests | `tests/browser` clicks through the app on every pull request. | P7-T01 | VERIFIED |
| P10-T01 | Card bills | The amount entered is the bill. Before the bill date it is the outstanding amount, and new purchases go on top. Rows say whether an amount was entered or added up. Tests: `statementUploads`, `billLines`, `cardBill.spec`. | P7-T04 | VERIFIED |
| P10-T02 | Statements | Card, account and loan statements are read from a PDF in the browser, or typed in. The file is never sent. Tests: `statementText`, `dataSafety`. | P7-T04 | VERIFIED |
| P10-T03 | Card EMIs and limits | A card EMI adds to each bill and takes from the available limit until it closes. Tests: `cardEmi`, `cardEmi.spec`. | P10-T01 | VERIFIED |
| P10-T04 | Card health | Share of the limit used, split into bills and EMIs, and whether the bill was paid on time. Tests: `cardHealth`, `cardEmi.spec`. | P7-T04 | VERIFIED |
| P10-T05 | Account types and transfers | Savings, overdraft, pocket, wallet and cash. A transfer changes two balances and no total. Tests: `accounts`, `transfers`, `accountTypes.spec`. | P6-T03 | VERIFIED |
| P10-T06 | Last 4 digits | Tell apart two cards, accounts or loans with the same name. Tests: `lastFour`, `lastFour.spec`. | P7-T07 | VERIFIED |
| P10-T07 | Recurring entries | Weekly to yearly, added to be confirmed. Tests: `recurring`, `ledgerScreen.spec`. | P7-T02 | VERIFIED |
| P10-T08 | Coming up | A list of expenses expected later that move to the ledger when they come. Tests: `comingUp`, `comingUp.spec`. | P7-T02 | VERIFIED |
| P10-T09 | Reminders | A bell with card bills and EMIs that are due. Tests: `reminders`. | P7-T04 | VERIFIED |
| P10-T10 | Investments and net worth | Holdings, their value, and net worth at each month end. Tests: `investments`, `netWorth`. | P6-T03 | VERIFIED |
| P10-T11 | Savings pots and guide | Goals that tag money and investments, and what suits each goal. Tests: `pots`, `guide`, `guide.spec`. | P10-T10 | VERIFIED |
| P10-T12 | Family | Two people share chosen items for chosen months. Tests: `family`, `familyMonth`, `loanMonths.spec`. | P4-T01 | VERIFIED |
| P10-T13 | Approval and the People screen | New accounts wait for approval. Whoever runs the ledger approves them and gives temporary passwords. Tests: `approval`, `people`, `accountHelp`, `people.spec`. | P5-T01 | VERIFIED |
| P10-T14 | Delete account | Someone can delete their account and every row in it. Tests: `people`, `people.spec`. | P10-T13 | VERIFIED |
| P10-T15 | “Not a robot” check | Optional Cloudflare check at sign-up. Tests: `robotCheck`, `robotCheck.spec`. | P5-T01 | VERIFIED |
| P10-T16 | Safe payments | A payment sent twice, or from two devices at once, is recorded once. Tests: `safePayments`. | P6-T03 | VERIFIED |
| P10-T17 | One request for each screen | The database gives one month and adds up the rest, with the same figures as reading everything. Tests: `screens`. | P6-T03 | VERIFIED |
| P10-T18 | Export | Entries as a CSV file for a chosen period. Tests: `exportData`. | P7-T02 | VERIFIED |
| P10-T19 | Database updates on publish | The workflow runs new database files and deploys the sign-in functions before it publishes. Tests: `databaseUpdates`. | P3-T01 | VERIFIED |
| P9-T01 | Production build | `npm run build` exits 0 on the final tree. | P1-T01 | VERIFIED |
| P9-T02 | Test suite | `npm test` exits 0. Results in this file match the command output. | P8-T01 | VERIFIED |
| P9-T03 | Configuration gate smoke | The dev server shows “Ledger is not available right now” when env vars are absent. | P1-T02 | BUILT |
| P9-T04 | Live project | Every database file has run, the functions are deployed, and `supabase/tests/rls_isolation.sql` passes on the live project. | P8-T03, P5-T06, P10-T19 | IN PROGRESS |

## Counts

- Total tasks: 67
- VERIFIED: 56
- BUILT: 10
- IN PROGRESS: 1
- BLOCKED: 0
- NOT STARTED: 0
- FAILED: 0

## Remaining notes

- P9-T04 needs the `SUPABASE_ACCESS_TOKEN` secret, or the files run by hand. See section 4 of `docs/SUPABASE_SETUP.md`. Until a file has run, the app hides what needs it.
- Paying part of an expense, and prepaying or foreclosing a loan, work in the database and have tests, but no screen offers them.
- Money borrowed from someone is a loan of type `other`. There is no second debt ledger, so an EMI is not also an expense.
- A prepayment or term change is refused while a partly paid EMI is open.
- A purchase that is already entered cannot be turned into a card EMI. Delete it first, or both count.
- A transfer cannot repeat or have a date in the future.
- The profile timezone is stored. Report dates are the dates entered and are not shifted by it.
- The Insights screen chooses the range of dates. Its totals come from `period_report` and `period_series`.

## Verification log

On `main` at `3636c07`, 2026-12-28:

- `npm test`: 401 tests in 45 files pass.
- `npm run lint` and `npm run build` pass.
- Browser tests: 21 tests in 12 files. They passed in the checks of pull requests 43 and 44, the last ones merged. They need Docker and were not run on this computer.
- Not run: anything against the live project.
