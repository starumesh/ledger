# Security

## Authentication

Passwords are accepted by Supabase Auth and stored by GoTrue. There is no password column on `profiles` or any other app table.

Registration collects username, contact email, password, and confirmation. The form checks length, a letter, a number, and the confirmation before calling the server. The contact email goes to `account_emails` and is never used to sign in.

Supabase Auth still identifies a user by email. The app derives `normalized-username@users.ledger.invalid`. That address is not a mailbox, is never shown, and is not a public profile field the browser looks up. `profiles.email` stores the same internal address because the signup trigger copies `auth.users.email`. The display name defaults to the username.

`username-signup` runs with the service role only on the server. It creates the user with `email_confirm: true` and then signs in with the anon key. The browser stores the returned session. A response of “email not confirmed”, or any response without a session, is an error. The client does not show a confirmation success state.

`username-login` looks up the stored auth email with the service role and signs in. The browser never receives that address. An unknown username and a wrong password both return “Username or password is incorrect.” Duplicate username is reported only when creating an account. `username_available` is revoked from `anon` and `authenticated`, so a public read cannot probe whether a name exists.

Someone who cannot sign in asks for help, and the project owner emails them a temporary password by hand:

- `ask_for_help` is the only function open to people who are not signed in. It returns nothing whether or not the account exists or the request was kept. Each account keeps at most 3 requests in 24 hours.
- `account_emails`, `help_requests`, and `temporary_passwords` have no grants for a client. `my_account_email` returns only the caller's own email, with most of it hidden.
- Saving an email needs the account's password, so an unlocked phone is not enough to redirect the help.
- `temporary_password(username)` can be run only in the SQL editor. It returns the password once and stores a hash. The password has 80 random bits, lasts 24 hours, and is separate from the Supabase Auth password, which keeps working.
- Signing in with a temporary password gives no session. `username-login` accepts it only together with a new password. It is marked used before the change, so it cannot be used twice.
- Replacing the password ends every other session. An open device notices on its next screen or when it comes back into view. An access token someone copied out of a browser stays valid until it expires, one hour by default.

Sessions are persisted by the Supabase client and restored with `getSession`. App sections render only when a session has a user id. Sign-out calls `signOut`.

The unique index on `lower(username)` still rejects a second profile with the same name.

## Authorization

Row level security is enabled and forced. Policies allow `authenticated` users to read and write rows where `user_id = auth.uid()` (or `profiles.id = auth.uid()`). Inserts overwrite `user_id` with `auth.uid()` when a session exists. Composite foreign keys reject a category, account, card, loan, or receivable owned by someone else.

A new account can use nothing until it is approved. `account_approvals` has a row for each account, `approved` is false until the project owner changes it in the Table Editor, and no client can read or change that table.

- `account_approved()` says whether the caller is approved. Every other table has a restrictive policy, `approved_accounts_only`, that requires it as well as the own-row policy. A new table needs the same policy, and `tests/approval.test.ts` fails without it.
- Views and `security invoker` functions run as the caller, so the policy covers them. The Family functions do not, so `family_partner`, `family_status`, and a trigger on `family_links` check approval themselves. A new `security definer` function that a client can call needs its own check. The same test calls every function as an account that is not approved.
- The app asks before it keeps a session, so an account that is waiting is not left signed in. That is only for the screen: Supabase Auth still issues it a session, which can reach nothing.
- An invite sent to an account that is waiting is kept and shows once it is approved. The sender cannot tell.
- Setting `approved` back to false blocks the account and keeps its data. Someone it shares with still sees what was shared until either of them stops.

Family view is the only way one account sees anything of another, and it does not widen any policy. Two people link by an invite that one sends and the other accepts, and each then chooses what to share:

- `family_links` and `family_payments` have no table grants. `family_shares` is limited to a person's own rows.
- The other person's data is reached only through `security definer` functions (`family_view`, `add_family_entry`, `remove_family_entry`). Each call checks the caller, the link, the shared item, what they may do with it, and the shared months. Their helper functions cannot be called by a client.
- Entries outside the shared months are not returned. Balances are returned only when shared. A payment for something that is not shared is returned as "Other payment", without its note or name.
- `invite_family` gives the same answer whether the username exists, has not answered, or declined. One invite can be open at a time, with 10 a day at most, and each ends after 30 days.
- An entry the other person adds to a shared account or card belongs to the owner and records who added it. `set_user_id` lets only these functions name another owner.
- Either person can stop. That deletes both people's shares at once, and each keeps their own data.

`tests/family.test.ts` checks these limits as two users.

Unauthenticated requests have no table privileges. Reports are `security invoker` functions, so they run as the caller and see only that caller’s rows.

## Secrets

The website uses `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. The publishable key is public by design and is constrained by RLS. The service role key is read only inside `username-signup` and `username-login`. It is not in `src`, `.env.example`, or the Vite bundle.

`.gitignore` ignores `.env` and `.env.local`.

## Rate limiting

Supabase Auth applies its own limits to sign-up, sign-in, and token refresh. Configure them in the project’s Auth settings. This repository does not implement a client-side attempt counter and does not describe one as rate limiting.

Gap: `username-signup` and `username-login` call Auth from the function, so the Auth limits apply to `createUser` and `signInWithPassword`. They do not add a separate attempt counter. Supabase’s platform limits for edge functions are whatever the project has enabled. There is no additional limiter in this repo.

## Privacy and other limits

- A user who can sign in can read and change everything in their own ledger. There are no separate roles inside an account. Someone they share with in Family sees or adds only what was shared.
- `username_available` no longer has execute grants for `anon` or `authenticated`. Signup reports a taken username from the server function only.
- Dates are civil dates as entered. The profile timezone is stored and is not used to shift those dates.
- The publishable key can be extracted from the built site. RLS is what keeps other users’ rows private. A bug in a policy would be visible to anyone with the key.
- Hosted isolation was not executed against a live project in this workspace, because no project URL or key is configured. `tests/postgres.test.ts` runs the migrations and the user A / user B checks locally.
- Email delivery, leaked-password protection, and captcha depend on dashboard settings this repo cannot turn on for you.
- Deleting an auth user cascades the profile and ledger rows. The UI does not offer account deletion.
