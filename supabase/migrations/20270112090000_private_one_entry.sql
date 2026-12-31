-- Family: the lock on an entry that repeats is for that entry only. It no longer hides the other months.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless. What is private now stays private until its owner shares it.

do $$
begin
  if to_regprocedure('public.fill_family_pots(uuid)') is null then
    raise exception using message = 'Run this file before this one: 20270111090000_family_pots.sql';
  end if;
end $$;

-- recurring_rules.family_private now says only how new entries start. The days here are those of private entries that were
-- cleared to be added again, as when the rule is edited, so that they come back private.
alter table public.recurring_rules add column if not exists private_on date[] not null default '{}';

drop trigger if exists rules_keep_private on public.recurring_rules;

-- A private entry that starts to repeat gives its rule the mark. One that joins the entries of a rule does not.
create or replace function public.keep_bill_private()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  update public.recurring_rules r set family_private = true
  where r.id = new.recurring_rule_id and not r.family_private
    and not exists (select 1 from public.expenses e where e.recurring_rule_id = r.id and e.id <> new.id)
    and not exists (select 1 from public.income_entries i where i.recurring_rule_id = r.id and i.id <> new.id);
  return null;
end;
$fn$;
drop trigger if exists expenses_keep_private on public.expenses;
create trigger expenses_keep_private after update of recurring_rule_id on public.expenses
for each row when (new.family_private and new.recurring_rule_id is not null and new.recurring_rule_id is distinct from old.recurring_rule_id)
execute function public.keep_bill_private();
drop trigger if exists income_keep_private on public.income_entries;
create trigger income_keep_private after update of recurring_rule_id on public.income_entries
for each row when (new.family_private and new.recurring_rule_id is not null and new.recurring_rule_id is distinct from old.recurring_rule_id)
execute function public.keep_bill_private();

-- Same as the earlier definition, with the entries that come back. The day of one can have moved within its month or week.
create or replace function public.start_bill_private()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  new.family_private := new.family_private or exists (
    select 1 from public.recurring_rules r where r.id = new.recurring_rule_id and (r.family_private or exists (
      select 1 from unnest(r.private_on) as d (day)
      where case when r.cadence = 'weekly' then abs(d.day - new.recurring_on) <= 3 else date_trunc('month', d.day) = date_trunc('month', new.recurring_on) end)));
  return new;
end;
$fn$;

-- Runs with the owner's rights, because the sign-in service deletes entries too when an account is deleted.
create or replace function public.note_private_cleared()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  update public.recurring_rules set private_on = private_on || old.recurring_on
  where id = old.recurring_rule_id and old.recurring_on <> all (private_on);
  return null;
end;
$fn$;
drop trigger if exists expenses_private_cleared on public.expenses;
create trigger expenses_private_cleared after delete on public.expenses
for each row when (old.family_private and old.to_confirm and old.recurring_rule_id is not null and old.recurring_on is not null) execute function public.note_private_cleared();
drop trigger if exists income_private_cleared on public.income_entries;
create trigger income_private_cleared after delete on public.income_entries
for each row when (old.family_private and old.to_confirm and old.recurring_rule_id is not null and old.recurring_on is not null) execute function public.note_private_cleared();

revoke all on function public.note_private_cleared() from public, anon, authenticated;

notify pgrst, 'reload schema';
