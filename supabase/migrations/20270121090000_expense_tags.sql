-- Tags: who an expense was for, such as Child or Parents. Person / Vendor says who was paid.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless. No entry is changed, and none has a tag until someone chooses one.

do $$
begin
  if to_regprocedure('public.category_expenses(date, date, text[])') is null then
    raise exception using message = 'Run this file before this one: 20270120090000_category_spending.sql';
  end if;
end $$;

create table if not exists public.tags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create unique index if not exists tags_user_name on public.tags (user_id, lower(trim(name)));

drop trigger if exists tags_user on public.tags;
create trigger tags_user before insert on public.tags
for each row execute function public.set_user_id();
drop trigger if exists tags_touch on public.tags;
create trigger tags_touch before update on public.tags
for each row execute function public.touch_updated_at();

alter table public.tags enable row level security;
alter table public.tags force row level security;
drop policy if exists tags_own on public.tags;
create policy tags_own on public.tags for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists approved_accounts_only on public.tags;
create policy approved_accounts_only on public.tags as restrictive for all to authenticated
  using ((select public.account_approved())) with check ((select public.account_approved()));
revoke all on public.tags from public, anon;
grant select, insert, update, delete on public.tags to authenticated;

-- Deleting a tag takes it off its entries, which stay.
alter table public.expenses add column if not exists tag_id uuid;
alter table public.recurring_rules add column if not exists tag_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'expenses_tag_fkey') then
    alter table public.expenses add constraint expenses_tag_fkey
      foreign key (tag_id, user_id) references public.tags (id, user_id) on delete set null (tag_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'recurring_rules_tag_fkey') then
    alter table public.recurring_rules add constraint recurring_rules_tag_fkey
      foreign key (tag_id, user_id) references public.tags (id, user_id) on delete set null (tag_id);
  end if;
end $$;
create index if not exists expenses_tag_idx on public.expenses (tag_id, user_id) where tag_id is not null;
create index if not exists recurring_rules_tag_idx on public.recurring_rules (tag_id, user_id) where tag_id is not null;

-- An entry of a repeat starts with the tag of that repeat.
create or replace function public.start_with_tag()
returns trigger
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  if new.tag_id is null and new.recurring_rule_id is not null and (tg_op = 'INSERT' or new.recurring_rule_id is distinct from old.recurring_rule_id) then
    new.tag_id := (select r.tag_id from public.recurring_rules r where r.id = new.recurring_rule_id and r.user_id = new.user_id);
  end if;
  -- An entry that comes back from Family can name a tag that was deleted since. The entry matters more than its tag.
  if new.tag_id is not null and not exists (select 1 from public.tags t where t.id = new.tag_id and t.user_id = new.user_id) then
    new.tag_id := null;
  end if;
  return new;
end;
$fn$;
-- The name puts it after expenses_user, which fills in user_id. An import keeps each entry as it was saved.
drop trigger if exists expenses_with_tag on public.expenses;
create trigger expenses_with_tag before insert or update of tag_id, recurring_rule_id on public.expenses
for each row when (coalesce(current_setting('ledger.importing', true), '') <> 'on') execute function public.start_with_tag();

-- Changing the tag of a repeating entry also changes the repeat and its later entries that are still to be confirmed, if
-- they had the same tag until then. Earlier entries stay as they are.
create or replace function public.pass_tag_on()
returns trigger
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  if new.recurring_rule_id is distinct from old.recurring_rule_id then
    update public.recurring_rules set tag_id = new.tag_id
    where id = new.recurring_rule_id and user_id = new.user_id and tag_id is null and new.tag_id is not null;
    return null;
  end if;
  update public.recurring_rules set tag_id = new.tag_id
  where id = new.recurring_rule_id and user_id = new.user_id and tag_id is not distinct from old.tag_id;
  update public.expenses set tag_id = new.tag_id
  where recurring_rule_id = new.recurring_rule_id and user_id = new.user_id and to_confirm and recurring_on > new.recurring_on
    and tag_id is not distinct from old.tag_id;
  return null;
end;
$fn$;
-- Only for a change someone makes, not for the changes above or for a tag that is deleted.
drop trigger if exists expenses_pass_tag_on on public.expenses;
create trigger expenses_pass_tag_on after update on public.expenses
for each row when (pg_trigger_depth() = 0 and new.recurring_rule_id is not null
  and (new.tag_id is distinct from old.tag_id or new.recurring_rule_id is distinct from old.recurring_rule_id))
execute function public.pass_tag_on();

-- Same as the earlier definition, with the tag.
create or replace function public.save_expense(p_id uuid, p_new boolean, p_entry jsonb, p_paid_on date, p_account_id uuid)
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_row public.expenses%rowtype;
  v_left numeric(14,2);
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  select * into v_row from public.expenses where id = p_id and user_id = auth.uid() for update;
  if found then
    v_row := jsonb_populate_record(v_row, p_entry);
    update public.expenses set
      name = v_row.name, category_id = v_row.category_id, account_id = v_row.account_id, card_id = v_row.card_id,
      person_name = v_row.person_name, amount = v_row.amount, payment_method = v_row.payment_method,
      purchase_date = v_row.purchase_date, billing_date = v_row.billing_date, due_date = v_row.due_date, notes = v_row.notes,
      investment_id = v_row.investment_id, investment_included = v_row.investment_included, family_private = coalesce(v_row.family_private, false),
      tag_id = v_row.tag_id
    where id = p_id;
  elsif p_new then
    v_row := jsonb_populate_record(null::public.expenses, p_entry);
    insert into public.expenses (id, name, category_id, account_id, card_id, person_name, amount, payment_method,
      purchase_date, billing_date, due_date, notes, investment_id, investment_included, family_private, tag_id)
    values (p_id, v_row.name, v_row.category_id, v_row.account_id, v_row.card_id, v_row.person_name, v_row.amount, v_row.payment_method,
      v_row.purchase_date, v_row.billing_date, v_row.due_date, v_row.notes, v_row.investment_id, coalesce(v_row.investment_included, false), coalesce(v_row.family_private, false), v_row.tag_id);
  else
    raise exception 'Expense not found';
  end if;
  if p_paid_on is not null then
    select e.amount - coalesce((select sum(p.amount) from public.expense_payments p where p.expense_id = e.id), 0) into v_left
    from public.expenses e where e.id = p_id;
    if v_left > 0 then
      perform public.record_expense_payment(p_id, v_left, p_paid_on, p_account_id);
    end if;
  end if;
  return p_id;
end;
$fn$;

-- Same as the earlier definition, with the tag of each entry.
create or replace function public.category_spending(p_start date, p_end date, p_paid_in text[])
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select jsonb_build_object(
    'entries', (select coalesce(jsonb_agg(to_jsonb(e) || jsonb_build_object('tag_id', x.tag_id) order by e.day desc, e.id), '[]'::jsonb)
      from public.category_expenses(p_start, p_end, p_paid_in) e join public.expenses x on x.id = e.id),
    'unlisted', (
      select coalesce(jsonb_agg(jsonb_build_object('day', u.day, 'amount', u.amount) order by u.day), '[]'::jsonb) from (
        select g.month_end as day, g.spent_missing as amount from public.account_statement_gaps() g where g.spent_missing > 0
        union all
        -- Dated as in item_insights: the bill date, or the day the amount was entered when that is sooner.
        select least(s.statement_date, (s.entered_at at time zone 'Asia/Kolkata')::date), r.missing
        from public.card_statement_remainders(false) r join public.statement_uploads s on s.id = r.upload_id
      ) u where u.day between p_start and p_end
    )
  );
$fn$;

revoke all on function public.start_with_tag(), public.pass_tag_on() from public, anon, authenticated;

notify pgrst, 'reload schema';
