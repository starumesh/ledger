# Database schema

All user-owned rows carry `user_id` (or `profiles.id`) equal to `auth.users.id`. Money is `numeric(14,2)`. Bill and payment dates are `date`. Created and updated times are `timestamptz`.

## Tables

| Table | Purpose |
|---|---|
| `profiles` | Username (one account each, fixed after sign-up), email copy, display name, currency (INR), timezone (`Asia/Kolkata`). No password column. |
| `categories` | Income and expense categories. System rows can be disabled, not deleted. `merged_into` is set on one that was merged into another, and on the earlier name of a renamed one. Entries saved under it go to the category it points to. |
| `category_limits` | The monthly limit of a category from a month on, until a later row. A null amount means none. Never shared with Family. |
| `tags` | Who expenses were for, such as Child. `expenses.tag_id` and `recurring_rules.tag_id` point to it. Deleting one clears both. Never shared with Family. |
| `financial_accounts` | Savings, overdraft, pocket, wallet, cash and older UPI accounts, with an opening balance on an opening date. |
| `account_transfers` | Money moved between two accounts of one person. |
| `month_opening_balances` | An opening balance typed in for a month, used in place of the one worked out. |
| `credit_cards` | Limit (0 means not entered), statement day, due day. |
| `statement_uploads` | The figures of a card or account statement for a month, read from a PDF or typed in. For a card, `amount_due` is its bill. The PDF is never stored. |
| `card_statements` | What a card payment is saved against. It does not decide the size of a bill, and goes when its last payment is deleted. |
| `card_statement_payments` | Cash paid toward a statement. Not an expense. |
| `expenses` | One-time or generated bills, including card purchases. |
| `expense_payments` | Partial or full cash payments, dated, so a January bill paid in February stays in the right month. |
| `income_entries` | Expected and received credits. |
| `loans` | Home, personal, car, education, consumer, business, or other borrowing. `account_id` is the account chosen as its lender, and `lender` keeps a name for when there is none. |
| `loan_installments` | Reducing-balance rows: opening principal, principal, interest, EMI, closing principal. |
| `loan_installment_payments` | EMI, partial, prepayment, or foreclosure cash, split into principal and interest. |
| `people` | Names to choose from for entries. |
| `receivables` / `receivable_repayments` | Money lent and each amount paid back. |
| `investments` | One row for each holding: its kind, the amount invested and value as on a date, and its terms. `expenses.investment_id` and `income_entries.investment_id` link ledger entries to it. |
| `recurring_rules` | Weekly, monthly, quarterly, half-yearly, or yearly templates, with an optional end date. `add_recurring_entries` adds their entries. On a card EMI, `emi_left` is what was outstanding when `emi_months` were left. |
| `savings_pots` / `pot_moves` | Goals, and the money tagged for them. |
| `planned_expenses` | The Coming up list. |
| `dashboard_preferences` | Which parts of the screens show, the launch screen, and everyday spending. |
| `card_members` / `card_past` | Who uses each credit card and who pays its bill, and amounts left by someone who stopped. |
| `account_members` / `joint_invites` / `joint_notes` / `joint_past` | Who uses each account, invites to a joint one, what the bell says about it, and monthly amounts left by someone who stopped. |
| `family_links` / `family_shares` / `family_payments` | Two linked people, what each shares, and notes of what they paid towards it. |
| `account_approvals` | Whether each account may be used. |
| `account_admins` | The accounts that have the People screen. Only `make_admin`, in the SQL editor, adds one. |
| `account_tries` | Wrong passwords and new accounts, counted to limit both. Erased after a day. |
| `account_emails` | The contact email of each account. Not the sign-in address in `profiles.email`. |
| `help_requests` | Requests from people who cannot sign in, with the email saved on the account and a status. |
| `temporary_passwords` | A hash of each temporary password, and when it ends. |

`card_statements`, `card_statement_payments`, and `expense_payments` are extra tables. Statement settlement and partial or late payments cannot be stored honestly without them.

`financial_accounts`, `credit_cards` and `loans` have an optional `last_four`, the last 4 digits of the number, to tell apart two with the same name. A check allows exactly 4 digits, so a whole number cannot be stored. The app hides the field until `20270103090000_last_four_digits.sql` has run.

Composite foreign keys use `(id, user_id)` so a category, account, card, loan, or receivable from another user cannot be referenced. Inserts from a signed-in session force `user_id` to `auth.uid()`.

## Loan math

`add_loan` saves a loan with its schedule. Without an end date, `run_until_repaid` adds EMIs until nothing is owed, and `until_repaid` is true. With one, `set_loan_end` adds ordinary EMIs up to it. A rate of 0 stands for not entered. `change_loan` applies a new EMI, rate or end date to unpaid EMIs from today on. `split_unpaid_emis` works out their interest and principal again without touching payments.

`delete_loan` removes a loan that has no payments. One with payments gets `removed_on`: its unpaid EMIs go, it no longer shows or owes anything, and its payments stay in every balance.

`create_loan` is the earlier way to build a schedule. For each month, interest is `round(opening * annual_rate / 100 / 12, 2)`. Principal is EMI minus interest, and the last row takes whatever principal remains so the principal parts sum to the original amount.

`record_installment_payment` applies cash to unpaid interest first, then principal. A partial interest payment does not reduce outstanding principal.

Outstanding principal is `original_amount - sum(principal_applied)` after the start date, and zero on or after `closed_on`, foreclosure or `removed_on`. It is not `original_amount - sum(EMI cash)`.

Unpaid EMI total is the sum of remaining scheduled EMI amounts, which still include future interest. The two numbers are stored and reported separately.

`pay_loan_extra` records a payment of kind `prepayment`, all of it off the principal, and gives the loan the EMI and end date the app worked out in `src/domain/loanExtra.ts`. With a rate that explains the months left, the EMIs then run until the loan is repaid. Without one, the rate is estimated from what is owed, the EMI and the months left, and an end date is set. A part-paid EMI must be cleared first.

`close_loan` records a payment of kind `foreclosure`, sets `closed_on`, and marks the unpaid EMIs `foreclosed`. What it is above the principal left is interest. It can be less, because the lender's figure decides. `foreclosure_date` is only for loans closed before `closed_on` existed: the reports leave out every EMI due from that date on, even one that was paid.

`remove_loan_payment` takes either one back. `terms` on the payment holds what the loan was before, and is used unless the loan's terms were changed since.

## Monthly report

`month_report(month)` and `period_report(start, end)` call `report_window`. The client renders the JSON. It does not recompute the closing balance.

For a window:

- Opening cash is the sum of account positions on the day before the window.
- An account contributes its opening balance once `as_of` is on or after the day before `opening_on`, then adds income received, receivable repayments, and subtracts cash expense payments, card statement payments, EMI and foreclosure payments, and amounts lent. Transfers move money from one account to the other. An account statement adds what its month shows beyond the entries.
- Expected income counts money received inside the window, otherwise the expected amount if it was not already received by the window’s end.
- Cash expense obligations are non-card expenses whose due date (or billing date) falls in the window. Card purchases are reported as `cardPurchases` by `purchase_date` (or `billing_date` for older rows without one) and are not cash.
- A payment whose bill was due outside the window is a late cash item, so a January bill paid in February hits February cash and stays a January obligation.
- EMI obligations are installment amounts due in the window. Loan principal is a separate balance-sheet figure.
- Card dues in the projection are card payments made in the window, plus card bills that are due in the window and still unpaid at its end. See Card bills below for how much a bill is.
- Lending in the window is cash out. Expected repayments are the remaining receivable for rows whose expected date is in the window. Repayments received are not added to income.

Projected closing is:

`opening + income - cash expenses - late expenses - EMIs due - other loan cash - card dues - late card payments - lending + expected repayments`

Actual available cash is the cash position on `as_of` (today, or the window end when that is earlier).

## Card bills

A card's bill for a month is the amount in `statement_uploads.amount_due`, or the total of its purchases when there is none. `src/domain/statements.ts` and these functions follow the same rules, so a change to one side has to be made on the other:

- `counted_card_purchases` counts purchases only up to the entered amount, the earliest first. `card_statement_remainders` is the part that no purchase explains. `card_purchase_balances` takes payments off, the oldest bill first.
- `entered_amount` and `entered_at` are what was entered, and when. The trigger `card_purchase_on_outstanding` adds a purchase to `amount_due` when it was added after that and before the bill date. Changing or deleting that purchase changes the bill, also later. Purchases added from the bill date on do not.
- An outstanding amount counts as owed from the day it was entered, before its bill date.
- A payment counts only towards bills dated on or before the payment.
- A purchase that waits to be confirmed (`to_confirm`, with a rule) is on no bill, and does not raise an entered amount until it is confirmed. `month_report` and `coming_up_outlook` ask the same functions with `p_planned`, which counts it. `projection.cardToConfirm` is that part of `cardDues`.

## Card EMIs

A card EMI is a rule in `recurring_rules` with a card, an end date, `emi_left` and `emi_months`. Its monthly entry is an ordinary purchase on the card. What is left falls evenly with each bill, and `src/domain/cardEmi.ts` works it out. The available limit is the limit, less what is owed on the card, less what is left on its EMIs. When a statement gave the whole outstanding amount, that is used instead, because it has the EMIs in it.

## Recurring entries

The ledger calls `add_recurring_entries(today)` when it opens. Each enabled rule adds its entries through the end of next month, and never after its `end_date`.

- An added entry has `to_confirm` set. It is an ordinary unpaid expense or expected income, so it counts once in projected closing before and after it is confirmed. A card purchase joins its card bill only when it is confirmed.
- Confirming a cash entry records its payment, and confirming income marks it received. A card purchase has no payment of its own, so confirming it only clears `to_confirm`.
- `added_through` remembers how far a rule has got. An entry that is deleted, or skipped, is not added again.
- An entry already typed in for the same thing in the same month becomes the rule's own instead of a second one being added. A looser match is pointed out on the screen.
- Every cadence but weekly steps in whole months from `start_date` and falls on `day_of_month`, or the last day of a shorter month. `change_recurring_every` moves a rule to another cadence or next date, and `repeat_entry_every` starts one from an entry.
- `change_recurring` replaces unconfirmed entries from today on. Confirmed ones stay.
- Subscriptions in Settings are rules named `Subscription`, with the service in `notes`.
- Rules that belong to an investment, or have an investment type, are set up in the investment itself on the Investments screen. A closed or deleted investment stops adding entries.
- Loan EMIs come from `loan_installments`, not from rules. `set_loan_end` trims the unpaid schedule or carries it on to a new end date.

## Investments

Wealth is the sum of the active holdings. It leaves out account balances, loans, and card dues. `src/domain/investments.ts` works it out:

- A holding starts from the invested amount and value typed in, both as on `valued_on`. Without a value it counts at the amount invested.
- Linked entries that are paid after that date are added, and withdrawals are taken off. An entry dated on or before it is taken as already included, unless it was saved but still unpaid when the figures were typed in (`valued_at`).
- `investment_included` marks an entry whose money was already typed in for the holding, such as a deposit added on the Investments screen first. It never moves the value, but it is still cash out or in.
- An entry without a holding is listed on the screen but never changes Wealth, so the same money is not counted twice.
- A dividend or interest entry is a return. It is cash in an account, not part of a holding's value.

An investment entry is still cash out in the monthly report. Insights takes it out of expenses on screen and shows it as Invested, by payment date; balances and closing figures do not change.

## Net worth

Net worth is accounts plus investments, minus card dues and loan principal. Money lent to people is left out. It has a point for each month end, and one for today.

- `net_worth_balances(p_from, p_today)` works out past account, card, and loan balances from the dated entries. Account balances are `cash_position`, the same figure as available cash.
- `loan_owed` is the outstanding principal. A loan saved without its amount counts at the EMIs still to be paid.
- `investment_values` keeps the figures typed in for each holding, one row for each day, through a trigger on `investments`. Linked entries are added on top in `src/domain/netWorth.ts`, as for Wealth. `investments.closed_on` keeps a sold holding in the months before.
- Values from before this table existed were not saved, so they are never guessed. The line starts at the first saved value, or the first account opening date if that is later. A holding or account added after that is named on the point where it is first counted.

## Savings pots

A pot tracks progress towards a goal by tagging money and investments the person already has. It lives only on the Investments screen and is never an entry or a payment. No balance, report, Wealth or net worth figure reads these tables, so nothing is counted twice. `src/domain/pots.ts` works out the figures:

- What a pot holds from an account is the sum of its `pot_moves`. A linked investment (`investments.pot_id`) adds its latest value while it is still held.
- An account's money can be tagged up to its balance today. The app checks this, because the balance is worked out there. The database checks that a pot never gives out more than it holds.
- An account that later holds less than what is tagged is pointed out, and the app asks which pot to reduce.
- `close_pot` takes the tags off and keeps the history. Deleting a pot removes its history too.

## Coming up

`planned_expenses` is a plain list of expenses the person expects later. A row needs only a note and a month. The day, category and amount can be empty. It is never an entry, so no report, balance or spreadsheet export reads it. Family shows the ones that are shared. `src/domain/comingUp.ts` has the rules:

- A row shows under To confirm from its day, or from the 1st when only the month is known. It leaves when its month ends, and never sooner than 7 days after its date. `put_off` keeps it out of To confirm.
- `add_planned_expense(p_plan, p_id, p_entry, p_paid_on, p_account_id)` saves the expense with `save_expense` and deletes the row in one step. Trying again with the same `p_id` adds nothing, and a second device is refused.
- `coming_up_outlook(p_today)` gives this month's projected closing, unpaid bills from earlier months, what `month_report` adds in each of the next six months, and the repeating rules. The app carries each month into the next and works out repeating entries after `added_through`, because those are not entries yet.
- `dashboard_preferences.everyday_spending` is what the person says they spend in a usual month. It is taken off from next month on. Null means that they have not been asked yet.

## Family

Two people can link and share chosen items. It needs the recurring entries and savings pots migrations first.

- `family_links` holds invites and the one accepted link between two people.
- `family_shares` has a row for each shared account, card, loan and savings pot. An account, card or loan is shared whole. So is a pot, but one shared by an earlier version of the app can still be view only or have a first and last shared month, until it is switched off and on. `show_balance` is separate. What is owed on a loan is never shared, and a check refuses it.
- `family_links.inviter_agreed_on` and `invitee_agreed_on` hold the month each person agreed to share one ledger. Until both are set, `family_ledger` gives out nothing.
- `family_links.inviter_shares_all` and `invitee_shares_all` say who shares everything. Each account, card and loan then has a row in `family_shares` with `by_switch`, and those rows go when it is turned off. `inviter_shares_pots` and `invitee_shares_pots` say whether that includes savings pots, which it does for everyone who chose it since `20270111090000_family_pots.sql`.
- `family_links.inviter_shares_bills` and `invitee_shares_bills` say who shares their bills without sharing everything. Accepting an invite starts with it off.
- `family_confirms` holds what someone paid or confirmed from their own account when it was the other person's, or was set up with another account, with what it was before, so that it can be put back. `shared_with` is who saw it then, and only they go on seeing it.
- `family_links.inviter_shares_plans` and `invitee_shares_plans` share Coming up on its own. `family_plans()` returns what the other person shares of it.
- `family_payments` holds what one person put towards the other's bill, EMI or pot. These are notes: they change neither ledger, and count only in Family. New ones are only for pots.
- `family_ledger(p_month)` returns the entries of both people in one list, with who entered each, the shared accounts, cards and loans, and what each spent. `src/domain/familyLedger.ts` and `src/views/ledger/familyLines.ts` turn it into the lines of the Ledger. No other report reads it, so neither person's own figures include the other's money.
- `confirmed_by` on `expenses` and `income_entries` is no longer set. Earlier it was the other person, when they confirmed an entry in its owner's ledger.
- `family_goals(p_month)` returns the shared savings pots. It takes them from the older `family_view`, which clients can no longer call.

A bill is an expense that repeats, or that was added before it was paid, and is not an investment. `expenses.paid_when_added` marks one that was paid as it was added. Taking back everything paid clears the mark, so what is then still to pay is a bill. Bills are shared from the month their owner agreed. `family_private` on `expenses`, `income_entries`, `receivables`, `account_transfers`, `card_statement_payments`, `planned_expenses`, `loans` keeps it out. Each repeat of an entry has its own. On `recurring_rules` it says whether new entries start private, and `private_on` keeps the days of private ones that are cleared to be added again.

The access rules are in `SECURITY.md`.

## Recording payments

Every function that records a payment locks what is being paid first, so a second payment sent at the same moment sees what is really left and is refused if that is too little.

- `save_expense(p_id, p_new, p_entry, p_paid_on, p_account_id)` saves an expense and pays what is left of it in one step. The app picks the id of a new expense once, so trying again after a lost connection does not add it twice.
- `pay_card_bill(p_id, p_card_id, p_amount, p_date, p_account_id)` records a card bill payment, with an id used the same way.

## Loading a screen

Each screen makes one request for its entries, from `src/services/screens.ts`. The database gives the entries of the month on screen and adds up the rest.

| Function | Screen |
| --- | --- |
| `ledger_screen(p_month, p_today, p_through)` | Ledger |
| `reminder_activity(p_today, p_through)` | The bell, on the other screens |
| `balance_activity(p_today)` | What the accounts hold, for savings pots |
| `investment_activity(p_paid_in, p_returns)` | Investments |
| `insights_activity(p_start, p_end, p_paid_in)` | Insights breakdowns |
| `item_insights(p_start, p_end, p_today, p_paid_in)` | Insights by account, card, person and loan |
| `category_spending(p_start, p_end, p_paid_in)` | Every expense that counts as spending, and what statements show beyond the entries |
| `category_limit_status(p_month, p_paid_in, p_without)` | The categories with a limit in a month, and what was spent in each |
| `person_categories(p_paid_in)` | The category last used with each person or vendor |
| `set_entry_category(p_ids, p_category)` | Sorts entries into a category, and their repeats that had none |
| `rename_category(p_id, p_name)`, `merge_category(p_from, p_into)` | Rename a category, or move all of one into another |

- Card purchases come one by one for the bills that touch the month, and as one total for each other bill. Account movements come as one total for each account and month. The same code in `src/domain` then works out balances, bills and card health from them.
- `tests/screens.test.ts` loads every screen this way and by reading every entry, from the same random entries, and compares what they show. A change to one side has to be made on the other.
- Until `20261231180000_lighter_loading.sql` has been run, the app reads every entry as before.
- The Ledger keeps the months already looked at until something changes, so that going back to one shows it at once. It then checks for newer entries.

A request returns at most 1,000 rows. Lists that keep growing are read with `everyRow` in `src/services/data/client.ts`, which asks until it has them all.

## Analytics

The screen chooses a start and end date:

- Calendar year: 1 January–31 December
- Indian financial year: 1 April–31 March
- Calendar quarters and financial quarters (Q4 is January–March of the next calendar year)
- A custom range

`period_report` and `period_series` use the same window function as the month dashboard.

By account, card, person and loan, `item_insights` gives every entry of the range and what each stands at on its last day, or today when that is sooner. `src/domain/itemInsights.ts` adds them up for the ones picked:

- Totals agree with the breakdowns under Overall, except that an account leaves out money from before it opened and counts what its statement shows beyond the entries, as its balance does.
- Money moved between two picked accounts is neither in nor out.
- What was spent with a person is an expense on its own date, paid or not. Money lent to them is separate.
- Until `20270114090000_item_insights.sql` has run, these four pages say that they are not available yet.

By category, `category_expenses` decides what counts as spending, for the page and the limits alike:

- An expense counts whole on its own date, paid or not, and a card purchase on the day it was bought. So a total can differ from cash expenses paid under Overall, which go by the day of the payment.
- Card bill payments, EMIs, investments, transfers, money lent and repeats still to be confirmed do not count.
- What a statement shows beyond the entries has no category. It is shown apart, outside the total.
- A limit is for one calendar month. It warns from 80% and never stops an entry.
- Until `20270120090000_category_spending.sql` has run, the page says that it is not available yet, and no category can be renamed or merged.

A tag says who an expense was for. `person_name` says who was paid. An expense has one tag at most, so tags add up to the total.

- Only what counts as spending takes one (`canHaveTag`). It shows in the entry form, the Categories page, Settings and the export, and not on the Ledger.
- An entry that a repeat adds starts with the tag of that repeat. Changing the tag of an entry also changes its repeat and the later entries still to be confirmed, if they had the same tag until then (`pass_tag_on`).
- An entry saved with a tag that is gone is saved without one (`start_with_tag`).
- Limits are hidden while a tag is picked, because a limit is for the whole category.
- Until `20270121090000_expense_tags.sql` has run, the icon in the entry form, the filter and the list in Settings are left out.

## Accounts and transfers

- `financial_accounts.kind` is `bank` (shown as Savings), `overdraft`, `pocket`, `wallet`, `cash` or `upi`. `upi` is only kept for accounts that already have it.
- An overdraft can have a negative `opening_balance`. `overdraft_limit` is only shown. It never counts as money.
- `account_transfers` holds money moved between two accounts that one person uses. It changes what each account holds, and is neither spending nor income. `cash_position_base`, `account_statement_gaps`, `account_activity` and `family_account_balance` all count it, as `accountMovements` does in the app.

## Joint accounts

Two people can use one account (`20270122090000_joint_accounts.sql`). The account is a row of whoever made it. Each entry is a row of whoever added it, so spending, limits and Insights need no change.

- `account_members` has a row for each person on an account. `from_month` is null for the owner. Anyone else counts from the first day of the month they joined, and everything before it is their opening balance (`my_accounts`).
- `joint_moves()` gives what the other person moved. `cash_position_base`, `account_activity`, `account_statement_gaps` and `item_insights` add it to the balance. `joint_outlook()` adds it to the projected closing, with their bills and expected income on the account, as `projection.joint`.
- Net worth counts half (`joint_half`). Family lists the account once, with `joint`.
- `note_joint_entry` is a trigger on each table of entries. It writes what the bell shows the other person. Changes to an entry that has not been seen yet are folded into one note. A repeating entry is only told about once it is confirmed.
- When it ends, the owner keeps the other person's entries as one amount in and one out for each month in `joint_past`. The other person gets a closed account of the same name (`joint_from`) that holds their own entries.
- In a backup, a joint account of someone else comes back as a closed account of the same name, and `joint_history` holds what the other person had moved on one's own.
- Until the file has run, nothing about joint accounts shows in the app.

## Shared credit cards

Two people can use one credit card (`20270124090000_shared_cards.sql`). It works like a joint account: the card is a row of whoever made it, and each purchase and payment is a row of whoever added it.

- `card_members` has one row for the owner and one for the partner, with the month they joined and who pays the bill (`payer`, and `pay_account` for a joint account). `my_cards()` gives the cards someone can use.
- `card_walk()` works out what is owed on each bill from the entries of both, the entered bills and the payments, oldest bill first. Every figure of a shared card comes from it: `card_activity`, `card_overview`, the projected closing, Coming up, net worth and Family.
- The bill counts for whoever pays it, and for both when a joint account pays. Net worth counts half for each in that case. A bill due before the card was shared stays with the owner.
- `check_shared_card_payment` is a trigger on payments. It locks the card, then refuses a payment of more than what is left, so that two people cannot both pay one bill.
- `invite_card`, `set_card_payer` and `stop_card` change the sharing. Invites and notes are in `joint_invites` and `joint_notes`, with `card_id`.
- When it ends, the owner keeps the other person's purchases and payments as amounts in `card_past`, so the amount owed stays the same. The other person gets a closed card of the same name (`joint_from`) that holds their own entries.
- Until the file has run, nothing about shared cards shows in the app.

## Backups

Settings can download everything in a ledger as one JSON file (`ledger_backup`) and add such a file to a ledger (`import_backup`). Both need `20270118090000_backup.sql`, and are not offered until it has run. The CSV downloads beside them are for spreadsheets and cannot be imported.

- `backup_sections()` lists the tables, in the order they are put back. **A new table with a person's own data has to be added there.** `tests/backup.test.ts` fails until it is listed or left out on purpose. New columns need nothing. A table that a later file adds can be listed already: it is left out until it is there, as `category_limits` and `tags` are.
- Importing only adds. A row that is there already is never changed, and what belongs to it, such as the payments of an expense, is not added either.
- A file from the same ledger matches by id, so what was deleted since comes back. A file from another ledger gets ids made from its own and the person's, so importing it twice adds nothing the second time. Only categories, tags and people are matched by name.
- A category that has been merged here since counts as the one it was merged into. Limits are only added to a category that has none here.
- An entry is skipped when one just like it was typed in again after the original was deleted. So is an entry to confirm whose recurring entry is still there, because that adds its own.
- `p_save` false does the whole import and takes it back, which is what the preview shows. Any failure adds nothing.
- Triggers that date or work out something when a row is added have a `when` that skips them while `ledger.importing` is on.
- Left out: Family and what is shared with it, sign-in details, the contact email, the profile, and which parts of the screens show.

## Row level security

RLS is enabled and forced on every user table. `authenticated` can select, insert, update, and delete only its own rows. `account_approvals` lists every account, whether it is approved, and when it first was, and every other table also requires approval. `family_links`, `family_payments`, `family_confirms`, `account_approvals`, and `account_admins` have no grants and are reached only through functions. `anon` has no table grants. `username_available` remains in the database but execute is revoked from `anon` and `authenticated`, so clients cannot probe usernames. Profile creation runs from the auth signup trigger and stores the internal Auth email. That address is not shown. The display name defaults to the username.
