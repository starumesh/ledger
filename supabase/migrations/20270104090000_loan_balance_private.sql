-- Family view never shows what is owed on a loan.
-- Paste this into the Supabase SQL editor after 20270103090000_last_four_digits.sql. Running it twice is harmless.
-- Loans stay shared as they were, with their EMIs. Only the outstanding amount stops showing.

update public.family_shares set show_balance = false where loan_id is not null and show_balance;

-- family_view gives a balance only where show_balance is true, so this keeps it out of what the other person can ask for.
alter table public.family_shares drop constraint if exists family_shares_loan_private;
alter table public.family_shares add constraint family_shares_loan_private check (loan_id is null or not show_balance);
