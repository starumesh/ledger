# Supabase setup

No project URL or key is stored in this repository. The app is not connected to a hosted project until you complete these steps.

## 1. Create the project

1. In the Supabase dashboard, create a project.
2. Choose region **Mumbai (`ap-south-1`)** if it is available on your plan. Region is chosen when the project is created and is not set by this repo.
3. Wait until the database is ready.

## 2. Authentication

In Authentication → Providers → Email:

- Keep the Email provider on. The contact email someone enters is not used here. Each account gets a random internal address at `users.ledger.invalid`. That domain is reserved and is not a mailbox. The address is stored as the Auth identifier and is not shown in the interface.
- Turn **Allow new users to sign up** off. Accounts are created by `username-signup`, which does not need it. Leaving it on lets anyone create accounts directly, past the app's limits. Do this only after `username-signup` is deployed.
- Turn **Confirm email** off. This app does not send a confirmation message and does not wait for one. Account creation also sets `email_confirm: true` on the server, so a new user is confirmed even if that toggle was left on, but the project should not require confirmation.
- Set the site URL to your local or deployed origin, for example `http://localhost:5173`.
- Add that origin to the redirect allow list. This app has no password-reset link.
- Set the minimum password length to at least 8. The form also requires a letter and a number. Supabase’s own policy is what the API enforces if someone calls it directly.

Wrong passwords and new accounts are limited by the sign-in functions and `20261231160000_sign_in_limits.sql`, on top of the limits in the Auth settings. See [SECURITY.md](SECURITY.md).

Accounts created before this username-only flow used a real email. Those Auth users have no `users.ledger.invalid` address, so they need a new account created with the functions below.

## 3. Environment

From Project Settings → API, copy:

- Project URL → `VITE_SUPABASE_URL`
- Publishable (anon) key → `VITE_SUPABASE_PUBLISHABLE_KEY`

Put them in `.env.local` in the repo root. That file is gitignored. Never paste the service role key into a `VITE_` variable.

Restart `npm run dev` after changing env vars.

## 4. Migrations

Run these files in the SQL editor, in order, as the database owner:

1. Apply every file in `supabase/migrations` in filename order, including the ledger, people, and expense-person migrations.

`supabase/seed.sql` is intentionally empty. Do not load sample finances into the project.

With the Supabase CLI linked to the project, `supabase db push` applies the same `supabase/migrations` folder.

## 5. Username accounts

Both create and sign-in go through edge functions so the browser never reads a username-to-email map and never holds the service role key. Deploy them from the project directory:

```
supabase functions deploy username-signup
supabase functions deploy username-login
```

Both functions read `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` from the function environment Supabase provides. `username-signup` creates the user with `email_confirm: true`, then signs in and returns a session. `username-login` reads the stored auth email with the service role and signs in with the anon key. `username-login` also saves the contact email and swaps a temporary password for a new one. The email is not returned to the browser. Deploy both again whenever their files change, because merging does not do it. Those secrets are not bundled into the website. Until the functions are deployed, the screens say so. There is no email sign-in form.

## 6. Approve new accounts

A new account sees "Your account has been sent for approval" and cannot use the app yet. In the Table Editor, open `account_approvals`, find the username, and set `approved` to true. They can then sign in. Set it back to false to block them again. There is no alert when someone signs up.

Accounts that existed when `20261231090000_account_approval.sql` first ran are already approved.

## 7. Help someone who cannot sign in

1. In the Table Editor, open `help_requests`. It shows the username, what they wrote, and the email saved on the account.
2. In the SQL editor, run `select * from temporary_password('their_username');`.
3. Email the password to the address in `send_to`, never to one written in the request. If no email is saved, make sure it is really them first, for example by phone.

If they were refused after too many wrong passwords, `delete from account_tries where username = 'their_username';` lets them try again at once. A temporary password works even without that.

The password is shown only that once, and works for 24 hours. They sign in with it and must choose a new one. Their old password keeps working until then. The status changes to `password created`, then to `done`. There is no alert when a request comes in.

## 8. Confirm isolation

Create two users through the app and approve them. Then run `supabase/tests/rls_isolation.sql` with their user ids, or rely on `tests/postgres.test.ts`, which already runs the same rules on an in-process database. A hosted run is still required before you treat production isolation as checked against your project.

## 9. Host the website

`npm run build` writes `dist`. For GitHub Pages, the `Deploy to GitHub Pages` workflow builds and publishes the site on pushes to `main`. In the repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions**, then add Actions secrets `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. The workflow fails before building if either value is missing. It sets the correct asset base for project pages automatically.

Add the deployed Pages URL as the Supabase Auth site URL and to the redirect allow list. The Pages site is public, so only use the Supabase publishable key in its frontend build; never use the service role key. Alternatively, point Vercel or Cloudflare Pages at the `dist` output and set the same two `VITE_` variables in the host’s build environment.
