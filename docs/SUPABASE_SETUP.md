# Supabase setup

No project URL or key is stored in this repository. The app is not connected to a hosted project until you complete these steps. For a project that is already running, section 4 keeps it up to date.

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

**"Not a robot" check, optional.** Creating an account can ask for Cloudflare Turnstile, which is free. Do this in order, because the second key makes the check compulsory:

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/?to=/:account/turnstile), add a Turnstile widget. Use the site's domain as its hostname, without a path, and choose **Managed**.
2. In GitHub, add its site key as an Actions secret named `VITE_TURNSTILE_SITE_KEY`, and run **Deploy to GitHub Pages**. The check now shows on the screen for creating an account.
3. In Supabase, open Edge Functions → Secrets, and add its secret key as `TURNSTILE_SECRET_KEY`. `username-signup` must be deployed. From now on it refuses an account without the check.

To turn it off, remove the Supabase secret first.

Accounts created before this username-only flow used a real email. Those Auth users have no `users.ledger.invalid` address, so they need a new account created with the functions below.

## 3. Environment

From Project Settings → API, copy:

- Project URL → `VITE_SUPABASE_URL`
- Publishable (anon) key → `VITE_SUPABASE_PUBLISHABLE_KEY`

Put them in `.env.local` in the repo root. That file is gitignored. Never paste the service role key into a `VITE_` variable.

Restart `npm run dev` after changing env vars.

## 4. Migrations

`Deploy to GitHub Pages` brings the database and the functions up to date before each publish, once it has an access token. For a project with real data, first check that there is a recent backup under Database → Backups, or export the entries from Settings in the app.

1. In Supabase, open [Access tokens](https://supabase.com/dashboard/account/tokens) and generate a new one. Limit it to this project, and give it **Database** (read and write), **Edge Functions** (read and write) and **Project settings** (read only).
2. In GitHub, open Settings → Secrets and variables → Actions, and add it as a repository secret named `SUPABASE_ACCESS_TOKEN`.
3. In Actions, open **Deploy to GitHub Pages** and choose **Run workflow**. Its `supabase` job lists the files it found already in the database and the ones it ran.

**If a feature is missing on the live site,** its database file has probably not run. Without the token the publish still succeeds and the site gets the new code, but the `supabase` job skips **Update the database** and leaves a warning. The app then hides what it cannot store, such as Enter bill, transfers, the newer account types, and Coming up. Add the token and run the workflow again.

The token can change everything in the database, so it goes nowhere else. Only a push to `main` or a run started by hand uses it, never a pull request.

`scripts/updateDatabase.mjs` runs each file in `supabase/migrations` once, in filename order. It writes each one down in `supabase_migrations.schema_migrations`, the table the Supabase CLI uses. Files that were run by hand before that are recognised and only written down. A file that fails leaves nothing behind, and the site is not published until it works. A new file needs a number higher than every earlier one, also those in pull requests that will be merged first. Two files with the same number, or a lower one that arrives after a higher one has run, stop the update.

If the job says that a file has not run but newer ones have, nothing was changed. Read the note at the top of that file. If it is safe to run late, run it in the SQL editor. If the database already has what it adds, only write it down: `insert into supabase_migrations.schema_migrations (version) values ('its number');`. Then run the workflow again.

**By hand:** without the token, run every new file in the SQL editor in filename order, as the database owner. Running an earlier file again puts back older versions of functions, so run every later file again after it.

`supabase/seed.sql` is intentionally empty. Do not load sample finances into the project.

## 5. Username accounts

Both create and sign-in go through edge functions so the browser never reads a username-to-email map and never holds the service role key. The workflow above deploys them. By hand, from the project directory:

```
supabase functions deploy username-signup
supabase functions deploy username-login
```

Both functions read `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` from the function environment Supabase provides. `username-signup` creates the user with `email_confirm: true`, then signs in and returns a session. `username-login` reads the stored auth email with the service role and signs in with the anon key. `username-login` also saves the contact email and swaps a temporary password for a new one. The email is not returned to the browser. Without the access token, deploy both again whenever their files change, because merging does not do it. Those secrets are not bundled into the website. Until the functions are deployed, the screens say so. There is no email sign-in form.

## 6. Approve new accounts

A new account sees "Your account has been sent for approval" and cannot use the app yet. Whoever runs the ledger approves it on the People screen. To get that screen, run this once in the SQL editor with your own username:

```sql
select make_admin('your_username');
```

Then open the app again. Settings has a People card, and the bell counts accounts to approve and requests for help. The count is checked when the app opens or comes back into view. No email is sent.

- **Approve** lets someone in. **Decline** deletes an account that never got in.
- **Block** stops an account and keeps its entries. **Unblock** lets it back in.

To take the screen away from someone, run `delete from account_admins where user_id = (select id from profiles where username = 'their_username');`. An account that has the screen cannot be blocked or deleted from the app. Without the screen, change `approved` in the `account_approvals` table instead.

Accounts that existed when `20261231090000_account_approval.sql` first ran are already approved.

## 7. Help someone who cannot sign in

1. On the People screen, find them under **Asked for help**. It shows what they wrote and the email saved on the account.
2. Choose **Temporary password** and enter your own password.
3. Email it to the saved address, never to one written in the request. **Write the email** opens it in your mail app. If no email is saved, make sure it is really them first, for example by phone.

For someone else who runs the ledger, or without the screen, run `select * from temporary_password('their_username');` in the SQL editor and send it to the address in `send_to`.

If they were refused after too many wrong passwords, `delete from account_tries where username = 'their_username';` lets them try again at once. A temporary password works even without that.

The password is shown only that once, and works for 24 hours. They sign in with it and must choose a new one. Their old password keeps working until then. The status changes to `password created`, then to `done`.

## 8. Confirm isolation

Create two users through the app and approve them. Then run `supabase/tests/rls_isolation.sql` with their user ids, or rely on `tests/postgres.test.ts`, which already runs the same rules on an in-process database. A hosted run is still required before you treat production isolation as checked against your project.

## 9. Host the website

`npm run build` writes `dist`. For GitHub Pages, the `Deploy to GitHub Pages` workflow builds and publishes the site on pushes to `main`. In the repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions**, then add Actions secrets `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. The workflow fails before building if either value is missing. It sets the correct asset base for project pages automatically.

Add the deployed Pages URL as the Supabase Auth site URL and to the redirect allow list. The Pages site is public, so only use the Supabase publishable key in its frontend build; never use the service role key. Alternatively, point Vercel or Cloudflare Pages at the `dist` output and set the same two `VITE_` variables in the host’s build environment.

## 10. Keep a free project awake

Supabase pauses a project on the free plan after about a week with little use. The `Keep Ledger awake` workflow reads from the database every three days and opens the site. It uses the two `VITE_` secrets above and needs nothing else. This makes a pause less likely, but only a paid plan rules it out. Supabase says that a few requests a day are typically enough, so if it still sends a pause warning, make the `cron` line in `.github/workflows/keep-awake.yml` run more often.

- If the database or the site does not answer several times in a row, the run fails and GitHub gets an issue called "Ledger is not answering". The next check that works closes it. Trouble between two checks can go unnoticed for up to three days.
- If the database is paused, open the project in the [Supabase dashboard](https://supabase.com/dashboard/projects) and choose **Resume project**. Nothing in it is lost. A project can be resumed for up to a year.
- GitHub turns schedules off after 60 days without activity in the repository. Each run renews this one, so that should not happen. GitHub does not promise that this works, but it emails a warning before it turns a schedule off. To turn it back on, open **Actions → Keep Ledger awake** and choose **Enable workflow**.
- To check at once, choose **Run workflow** there.

While Ledger cannot be reached, the app says "Ledger is resting" and that nothing saved is removed. It cannot tell a pause from another outage, so the text has to stay true of both. Someone whose own connection is the trouble is told that instead.
