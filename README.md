# Ledger

Personal finance for one household: monthly cash position, bills, credit cards, loans and EMIs, income, investments, and money lent to other people. Each signed-in user sees only their own rows, and what someone chose to share with them in Family.

The browser is a Vite + React + TypeScript client. PostgreSQL functions in Supabase are the source of the monthly and yearly figures. The client formats those figures and does not keep a second set of totals.

## What it does

| Screen | What is on it |
| --- | --- |
| Ledger | One month at a time: projected closing, a stack of credit cards, loans and accounts, what needs confirming, and every entry. Entries are added with +, and statements are read from a PDF or typed in. |
| Investments | What is held and what it is worth, net worth over time, savings pots for goals, and a guide to common ways to save. |
| Insights | Income, expenses and invested money for a month, quarter, year or a range of dates, together or by category, account, card, person and loan. A category can have a monthly limit. Categories can be filtered by tag, which says who an expense was for. |
| Settings | Accounts, credit cards, people, loans, categories, tags, recurring entries, sharing with Family, what each screen shows, downloads for a spreadsheet, and a full backup that can be imported again. |
| People | Only for whoever runs the ledger: approving accounts and helping people who cannot sign in. |

The bell lists card bills and EMIs that are due. The icon of Ledger in the top bar opens **Coming up**, a list of expenses expected later. A joint account is used by two people, who both see its balance and add to it. A credit card can be shared in the same way, with one limit and one bill, which one of them or a joint account pays. With Family, two people see one shared ledger, with a color for who entered each entry. Each shares everything or only some accounts, cards, loans and savings pots, and can mark any entry as private. Either can pay or confirm what the other has waiting, from their own accounts and cards only. Each person can switch back to their own ledger.

Features that need a newer database than the one connected are hidden, or say that they are not available, until its files have run. If something described here is missing on a live site, see section 4 of [docs/SUPABASE_SETUP.md](docs/SUPABASE_SETUP.md).

## Stack

- React 19, TypeScript, Vite
- Supabase Auth and Postgres, with row level security
- `@supabase/supabase-js` using the publishable key only
- `pdfjs-dist` to read statements in the browser
- Static hosting on GitHub Pages, Vercel, or Cloudflare Pages

## Local setup

1. Create a Supabase project. The intended region is Mumbai (`ap-south-1`). See [docs/SUPABASE_SETUP.md](docs/SUPABASE_SETUP.md).
2. Apply `supabase/migrations` in filename order, or let the publish workflow do it.
3. Copy `.env.example` to `.env.local` and set:

```
VITE_SUPABASE_URL=
VITE_SUPABASE_PUBLISHABLE_KEY=
```

4. Install and run:

```
npm install
npm run dev
```

Open the printed local URL. Without those two variables the app only says “Ledger is not available right now”, and the browser console says what is missing.

```
npm test
npm run build
```

`npm test` runs Vitest, including an in-process Postgres check of the migrations. It does not call a hosted Supabase project. The same tests run on every pull request and before each publish.

`npm run lint` looks for likely mistakes, such as a save that nothing waits for. It leaves formatting alone.

### Browser tests

`tests/browser` clicks through the real app: signing up, entries, credit card bills and EMIs, accounts and transfers, loans, Coming up, Family, and the People screen. They need Docker, and run against a Supabase on your own computer, never the live project:

```
npx supabase@3.8.0 start
export $(npx supabase@3.8.0 status -o env | tr -d '"' | grep -E '^(API_URL|PUBLISHABLE_KEY|SECRET_KEY)=')
npm run test:browser
npx supabase@3.8.0 stop
```

They run on every pull request too. Starting that Supabase also runs every file in `supabase/migrations` in order, so a database file that does not work is noticed there.

## GitHub Pages deployment

The `Deploy to GitHub Pages` workflow builds and publishes the site when changes reach `main`. It derives the asset path from the GitHub repository name, so project pages work under `/<repository>/`.

In the GitHub repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions**. Add repository Actions secrets named `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`; the workflow checks that both are present before building. The publishable key is intended for browser use. Never add the Supabase service role key to GitHub Actions or the frontend.

An optional `VITE_TURNSTILE_SITE_KEY` turns on a "not a robot" check at sign-up.

With the secret `SUPABASE_ACCESS_TOKEN`, the workflow also runs new database files and deploys the sign-in functions before it publishes. Without it, that is done by hand. See [docs/SUPABASE_SETUP.md](docs/SUPABASE_SETUP.md).

Add the deployed Pages URL to the Supabase Auth site's URL and redirect allow list. See [docs/SUPABASE_SETUP.md](docs/SUPABASE_SETUP.md) for setup details.

## Product rules

- A credit-card purchase is an expense and increases the card balance. Paying the statement is cash out and is not a second expense.
- The amount entered for a card bill, typed or read from a statement, is the bill. Its purchases stay as records, even when they add up to more. Without an entered amount, the bill is the total of its purchases.
- Before the bill date the entered amount is what is outstanding, and a purchase added after it goes on top. From the bill date on it is final.
- A card EMI is part of the card's bill each month. What is left on it takes from the card's available limit.
- A transfer between two of a person's own accounts is neither spending nor income.
- An overdraft can go below zero, which lowers cash and net worth. Its unused limit is never counted as money.
- Only credit cards are cards here. A debit card spends from its account.
- An EMI payment settles an installment. Principal reduces the loan balance. Interest is interest. The EMI is not also recorded as an expense.
- Outstanding principal is the original amount minus principal actually applied. It is not the original amount minus every rupee of EMI, and it is not the sum of unpaid EMIs.
- Lending money leaves cash and creates a receivable. A repayment returns cash and is not income.
- Indian financial year runs 1 April through 31 March. January belongs to the financial year that started the previous April.

## Layout

- `src/views` screens. The Ledger screen is a folder: `index.tsx` holds it together, and its parts are the entry form, the activity list, the cards at the top, and how a month's lines are worked out
- `src/services` Supabase client, errors, and `repository.ts`, which gathers what is read and written. The code is in `src/services/data`, a file for each feature
- `src/domain` the rules without any screen or request: card bills, balances for the month on screen, investments, pots, reminders, and dates. Most tests are about these
- `src/components` parts that several screens use
- `supabase/migrations` schema, functions, and RLS
- `supabase/functions/username-signup` and `username-login` server-side username accounts
- `mobile` the Android app, which shows the live site. See [mobile/README.md](mobile/README.md)
- `scripts` what the publish workflow runs to update the database
- `docs` setup, schema, and security notes

Sign-in is a username and password. Supabase Auth still stores an email, so each account gets a random one at `users.ledger.invalid`. That address is not a mailbox and is never shown. Wrong passwords and new accounts are limited, as described in `docs/SECURITY.md`. Account creation runs in `username-signup`, which marks the auth user confirmed and returns a session. A new account waits until whoever runs the ledger approves it on the People screen, as described in `docs/SUPABASE_SETUP.md`. There is no email confirmation step. Someone who cannot sign in uses "Ask for help", and whoever runs the ledger emails them a temporary password, also described there. The contact email asked for at sign-up is kept apart from the sign-in address and only used for that.

Passwords exist only in Supabase Auth. Do not put the service role key in `.env.local` or in `src`.
