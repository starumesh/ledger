-- Card EMIs: a monthly card entry that also knows what is left to pay on it.
-- Paste this into the Supabase SQL editor after 20270104090000_loan_balance_private.sql. Running it twice is harmless.
-- It adds two empty columns. No saved entry is changed.

alter table public.recurring_rules
  -- What was outstanding when emi_months EMIs were left. It falls evenly with each one. Both are empty on everything else.
  add column if not exists emi_left numeric(14,2),
  add column if not exists emi_months integer;

alter table public.recurring_rules drop constraint if exists recurring_rules_emi;
alter table public.recurring_rules add constraint recurring_rules_emi check (
  (emi_left is null and emi_months is null)
  or (emi_left is not null and emi_months is not null and emi_left > 0 and emi_months between 1 and 600
    and kind = 'expense' and cadence = 'monthly' and card_id is not null and end_date is not null)
);

notify pgrst, 'reload schema';
