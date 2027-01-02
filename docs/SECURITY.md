# Security

## Authentication

Passwords are accepted by Supabase Auth and stored by GoTrue. There is no password column on `profiles` or any other app table.

Registration collects username, contact email, password, and confirmation. The form checks length, a letter, a number, and the confirmation before calling the server. The contact email goes to `account_emails` and is never used to sign in.

Supabase Auth still identifies a user by email. Each account has a random address at `users.ledger.invalid`. It is not a mailbox and is never shown. It is random because Supabase Auth can be called directly with the public key: an address worked out from the username would let anyone guess passwords there, past the limits below. `profiles.email` stores the same address because a trigger copies `auth.users.email`, and `username-login` reads it from there. The display name defaults to the username.

Older accounts have `username@users.ledger.invalid`. `username-login` replaces it with a random one the next time the person signs in, and keeps their sessions. Until then, only the limits of Supabase Auth protect that address.

`username-signup` runs with the service role only on the server. It creates the user with `email_confirm: true` and then signs in with the anon key. The browser stores the returned session. A response of “email not confirmed”, or any response without a session, is an error. The client does not show a confirmation success state.

`username-login` looks up the stored auth email with the service role and signs in. The browser never receives that address. An unknown username and a wrong password both return “Username or password is incorrect.” Duplicate username is reported only when creating an account. `username_available` is revoked from `anon` and `authenticated`, so a public read cannot probe whether a name exists.

Someone who cannot sign in asks for help, and whoever runs the ledger emails them a temporary password by hand:

- `ask_for_help` is the only function open to people who are not signed in. It returns nothing whether or not the account exists or the request was kept. Each account keeps at most 3 requests in 24 hours.
- `account_emails`, `help_requests`, and `temporary_passwords` have no grants for a client. `my_account_email` returns only the caller's own email, with most of it hidden.
- Saving an email needs the account's password, so an unlocked phone is not enough to redirect the help.
- `temporary_password(username)` can be run only in the SQL editor, or by `username-login` for the People screen, described below. It returns the password once and stores a hash. The password has 80 random bits, lasts 24 hours, and is separate from the Supabase Auth password, which keeps working.
- Signing in with a temporary password gives no session. `username-login` accepts it only together with a new password. It is marked used before the change, so it cannot be used twice.
- Replacing the password ends every other session. An open device notices on its next screen or when it comes back into view. An access token someone copied out of a browser stays valid until it expires, one hour by default.

Sessions are persisted by the Supabase client and restored with `getSession`. App sections render only when a session has a user id. Sign-out calls `signOut`.

The unique index on `lower(username)` still rejects a second profile with the same name, also when two people sign up at the same moment.

A username cannot be changed after sign-up. Settings only shows it, and the trigger `profiles_keep_username` refuses a change from `authenticated`. Whoever runs the ledger can correct one in the SQL editor.

## Authorization

Row level security is enabled and forced. Policies allow `authenticated` users to read and write rows where `user_id = auth.uid()` (or `profiles.id = auth.uid()`). The policies ask for it as `(select auth.uid())`. Written without the `select`, a table that also has `approved_accounts_only` cannot use its indexes, and every request reads the rows of all accounts. `tests/dataSafety.test.ts` fails for a new policy without it. Inserts overwrite `user_id` with `auth.uid()` when a session exists. Composite foreign keys reject a category, account, card, loan, or receivable owned by someone else.

A new account can use nothing until it is approved. `account_approvals` has a row for each account, `approved` is false until whoever runs the ledger approves it, and no client can read or change that table directly.

- `account_approved()` says whether the caller is approved. Every other table has a restrictive policy, `approved_accounts_only`, that requires it as well as the own-row policy. A new table needs the same policy, and `tests/approval.test.ts` fails without it.
- Views and `security invoker` functions run as the caller, so the policy covers them. The Family functions do not, so `family_partner`, `family_status`, and a trigger on `family_links` check approval themselves. A new `security definer` function that a client can call needs its own check. The same test calls every function as an account that is not approved.
- The app asks before it keeps a session, so an account that is waiting is not left signed in. That is only for the screen: Supabase Auth still issues it a session, which can reach nothing.
- An invite sent to an account that is waiting is kept and shows once it is approved. The sender cannot tell.
- Setting `approved` back to false blocks the account and keeps its data. Someone it shares with still sees what was shared until either of them stops.

The People screen is for accounts in `account_admins`. Only `make_admin`, in the SQL editor, adds one. No client can read or change that table.

- `people_screen`, `set_account_approved`, `decline_account`, and `close_help_request` each refuse a caller who is not in it, or whose own approval was taken away. `people_waiting` returns null to them. Hiding the screen is not what protects it.
- It shows usernames, dates, and what people wrote when they asked for help, with their saved email. It never shows anyone's entries.
- Making a temporary password asks for the admin's own password in `username-login`, so an unlocked phone is not enough to get into someone's account. It works only for an open request for help, and never for another admin.
- An admin cannot be blocked from the app. `decline_account` deletes only an account that was never approved and has no entries.
- There is no record of which admin did what.

Someone can delete their own account in Settings. `username-login` checks the password first, with the same limits as signing in, and a temporary password does not count. Deleting the auth user takes the profile and every row with it. `tests/people.test.ts` checks every table. An admin account is refused, so that the ledger is not left with nobody to run it. Copies in Supabase's own backups last until those expire.

Family view is the only way one account sees anything of another's money, and it does not widen any policy. Two people link by an invite that one sends and the other accepts. Both must also agree to share one ledger. The app shows what that means before an invite is sent or accepted, and asks people who were linked earlier:

- `family_links`, `family_payments` and `family_confirms` have no table grants. `family_shares` is limited to a person's own rows.
- The other person's data is reached only through `security definer` functions (`family_ledger`, `family_goals`, `family_plans`, `add_family_entry`, `add_family_plan`, `remove_family_entry`, `confirm_from_own`, `undo_confirm_from_own`, `set_family_everything`, `my_family_everything`, `set_family_plans`, `my_family_plans`, `set_family_bills`, `my_family_bills`, `remove_family_payment`). Each call checks the caller, the link, that the item is shared, and what they may do with it. Their helper functions cannot be called by a client.
- Balances are returned only when shared, and what is owed on a loan never is. A transfer is returned without its note, and without the other account unless that is shared too. A payment for something that is not shared, and money lent, is returned as "Other payment", without its note or name. A repayment is "Other money in".
- `invite_family` gives the same answer whether the username exists, has not answered, or declined. One invite can be open at a time, with 10 a day at most, and each ends after 30 days.
- An entry the other person adds to a shared account or card belongs to the owner and records who added it. `set_user_id` lets only these functions name another owner.
- Either person can stop. That deletes both people's shares at once, and each keeps their own data.
- Someone who turns on "Share everything" shares every entry of every month and all accounts, cards and loans, also ones added later, and Coming up. Since `20270111090000_family_pots.sql` it includes savings pots, with what each holds, and the other person can note amounts towards them. A pot switched off stays off. People who chose it before that file share no pot until they switch one on, or turn "Share everything" off and on. The choice is made by whoever sends an invite. Accepting one shares nothing back, not even bills, until the person chooses to share everything or some items. The choice is kept with the link, and ends with it. People who agreed before it existed do not share everything until they turn it on. Turning it off goes back to what they chose one by one.
- Anything can be private: expenses, income, transfers, money lent, card bill payments, items in Coming up, and a loan with its EMIs. It is not given out at all, whatever else is shared. For an entry that repeats, the lock is for that entry only (`20270112090000_private_one_entry.sql`). One that was private when it was set to repeat starts its new entries private too, which can be changed under Recurring entries, and editing a repeat keeps the locks of the entries it adds again. A shared balance or card bill still counts it, and the private purchases of a card bill are given as one sum.
- With "Share everything" off, bills are shared from the month their owner agreed, unless they are switched off (`set_family_bills`), as they are for someone who accepts an invite. Not shared: a bill marked private, an expense paid when it was added (until that payment is taken back, which the app says), investments, and accounts and cards that are not selected. `family_ledger` never names those.
- Either person can pay or confirm what the other has waiting or still to pay, but only from an account or card of their own. `confirm_from_own` and `add_family_plan` check that, and refuse a private item, an investment and a card EMI. The bill, income or item of Coming up then moves to the ledger of whoever paid, and nothing is written to the other person's accounts or cards. Undoing it, or deleting it there, gives it back while the two share. Its owner can take it back at any time with `take_back_entry`, also after they stopped sharing, and whoever paid cannot mark it private. The EMI of a shared loan stays with the loan, and what the other person paid is an entry of their own.
- Nobody can add to an account or card of the other person, apart from a joint account or a shared card (below). `add_family_entry` only notes amounts towards a savings pot.
- Each person can remove only what they entered, which includes what they added to the other's account before that was closed, apart from notes of what one paid for the other, which either can remove.

`tests/family.test.ts` and `tests/familyLedger.test.ts` check these limits as two users.

### Joint accounts

Two people can use one account. No policy is widened for it: each entry stays a row of whoever added it, and only they can change or delete it.

- `account_members` says who uses an account. Clients cannot read or write it, or `joint_invites` and `joint_notes`. Every foreign key from an entry to an account goes through it, so an entry can only be on an account its owner uses. Savings pots, statements, loans and shares stay limited to the account's owner.
- Someone is added only by accepting an invite for that account (`answer_joint_invite`). `invite_joint` has the limits of `invite_family`, and also never says whether a username exists. When the two are not linked in Family, accepting links them with everything else switched off.
- The other person's entries are reached only through `security definer` functions that check approval and membership: `my_accounts`, `joint_moves`, `joint_outlook`, `joint_half`, `joint_entries`, `joint_same_entry`, `joint_status` and `joint_totals`. They give out nothing from before the month that someone joined, except as one opening balance.
- A private entry on a joint account gives its amount and date, never what it was for. The card, loan or person that a payment was for is never given out.
- `stop_joint`, `stop_family` and deleting a profile all end it through `end_joint`. The owner then keeps what the other person moved as monthly amounts in `joint_past`, without details.

`tests/jointAccounts.test.ts` checks this as two partners, a stranger and an account that is not approved.

### Shared credit cards

These follow the rules of joint accounts.

- Clients cannot read or write `card_members`. Every foreign key from an entry to a card goes through it. Only the owner can change the card, enter its bill or say who pays it.
- The other person's entries are reached only through `security definer` functions that check approval and membership: `my_cards`, `shared_card_dues`, `shared_card_unpaid`, `shared_card_purchases`, `shared_card_payments`, `shared_card_bills`, `shared_card_gaps`, `card_entries`, `card_same_entry`, `joint_status` and `card_totals`. Someone who joins gets amounts only for anything from before their first month.
- A private purchase gives its amount and dates, never what it was for.
- `stop_card`, `stop_family` and deleting a profile all end it through `end_card`.

`tests/sharedCards.test.ts` checks this as two partners, a stranger and an account that is not approved.

These also run by themselves with the owner's rights, and nobody can call them directly: `note_payment_changed` clears the marks of an expense when its payment changes, `share_new_item` shares a new account, card or loan of someone who shares everything, `share_new_pot` does so for a savings pot, `note_private_cleared` notes the day of a deleted private repeat on its own rule, and `give_entry_back` returns something when whoever paid it deletes it.

One other `security definer` function changes rows by itself. `card_purchase_on_outstanding` is a trigger on `expenses` that adjusts the entered bill of the card a purchase is on. It has the owner's rights because someone in Family can add a purchase to a card that is not theirs. It only touches the row of that card and its owner, and nobody can call it directly. `tests/dataSafety.test.ts` lists every such function and fails for a new one.

Unauthenticated requests have no table privileges. Reports are `security invoker` functions, so they run as the caller and see only that caller’s rows.

## Secrets

The website uses `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. The publishable key is public by design and is constrained by RLS. The service role key is read only inside `username-signup` and `username-login`. It is not in `src`, `.env.example`, or the Vite bundle.

`.gitignore` ignores `.env` and `.env.local`.

## Rate limiting

`20261231160000_sign_in_limits.sql` counts tries in `account_tries`, which no client can read or change. Only the sign-in functions can call `start_sign_in`, `sign_in_worked`, and `start_sign_up`.

| What | Limit |
| --- | --- |
| Wrong passwords for one username from one address | 10 in 15 minutes |
| Wrong passwords for one username from everywhere | 40 an hour |
| Wrong passwords from one address | 100 an hour |
| New accounts from one address | 20 an hour |
| New accounts in all | 300 an hour |

- A try is counted before the password is checked, so many sent at once are all counted. A refused try is not counted, so waiting always works.
- An unknown username is counted and answered in the same way as a real one. Sign-up still says when a username is taken.
- Someone can use up the 40 tries for a username they do not own, which stops new sign-ins for that username for up to an hour at a time. Open sessions carry on, and a temporary password still works.
- The address is the one Supabase's network reports, and only the first half of an IPv6 address is used. Tries, with their addresses, are erased after a day at the next try. If a caller could fake its address, the limits for one username and for all new accounts would still hold.
- If the functions are deployed before the file is run, sign-in works without these limits.

With `TURNSTILE_SECRET_KEY`, `username-signup` also asks Cloudflare whether the person passed its "not a robot" check, before the try is counted. If Cloudflare cannot be reached, no account is created. The secret stays in the function. The check loads a script from Cloudflare, on the screen for creating an account and nowhere else. Signing in does not have it.

Supabase Auth has its own limits for each address. Sign-ins reach it from the functions, so many people can share one of those limits. If people are refused at busy times while `account_tries` is nearly empty, raise the sign-in limit in the Auth settings.

Turn off **Allow new users to sign up** in the Auth settings. Otherwise accounts can be created at Supabase Auth directly, past the limits here. `username-signup` still works, because it creates accounts as an administrator.

## Privacy and other limits

- A user who can sign in can read and change everything in their own ledger. There are no separate roles inside an account. Someone they share with in Family sees or adds only what was shared.
- `username_available` no longer has execute grants for `anon` or `authenticated`. Signup reports a taken username from the server function only.
- Statements are read inside the browser. The PDF and its password are not sent or stored, only the figures the person saves.
- Cards, accounts and loans can keep the last 4 digits of their number. The database refuses more than that. Family never shows them, and `family_ledger` does not give them out.
- Dates are civil dates as entered. The profile timezone is stored and does not shift them.
- The publishable key can be extracted from the built site. RLS is what keeps other users’ rows private. A bug in a policy would be visible to anyone with the key.
- `tests/postgres.test.ts` runs the migrations and the user A / user B checks locally, and the browser tests run against a Supabase made for each run. `supabase/tests/rls_isolation.sql` still has to be run on a live project to check that one.
- Email delivery and leaked-password protection depend on dashboard settings this repo cannot turn on for you.
