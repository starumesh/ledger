-- Spending by category: what each category comes to over any dates, a limit for a month, and renaming and merging categories.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless. No entry is changed until someone merges a category or sorts their entries.

do $$
begin
  if to_regprocedure('public.item_insights(date, date, date, text[])') is null then
    raise exception using message = 'Run this file before this one: 20270114090000_item_insights.sql';
  end if;
end $$;

-- A category that was merged into another, or an earlier name of a renamed one. It stays so that an entry saved under that
-- name goes to the category it became. It is switched off, and no entry belongs to it.
alter table public.categories add column if not exists merged_into uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'categories_merged_into_fkey') then
    alter table public.categories add constraint categories_merged_into_fkey
      foreign key (merged_into, user_id) references public.categories (id, user_id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'categories_merged_elsewhere') then
    alter table public.categories add constraint categories_merged_elsewhere check (merged_into <> id);
  end if;
end $$;
create index if not exists categories_merged_idx on public.categories (merged_into, user_id) where merged_into is not null;

-- The limit of a category from a month on, until a later row. A null amount means that there is none from then on.
create table if not exists public.category_limits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  category_id uuid not null,
  from_month date not null check (extract(day from from_month) = 1),
  amount numeric(14,2) check (amount > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (category_id, from_month),
  foreign key (category_id, user_id) references public.categories (id, user_id) on delete cascade
);
create index if not exists category_limits_user_idx on public.category_limits (user_id, category_id, from_month);

drop trigger if exists category_limits_user on public.category_limits;
create trigger category_limits_user before insert on public.category_limits
for each row execute function public.set_user_id();
drop trigger if exists category_limits_touch on public.category_limits;
create trigger category_limits_touch before update on public.category_limits
for each row execute function public.touch_updated_at();

alter table public.category_limits enable row level security;
alter table public.category_limits force row level security;
drop policy if exists category_limits_own on public.category_limits;
create policy category_limits_own on public.category_limits for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists approved_accounts_only on public.category_limits;
create policy approved_accounts_only on public.category_limits as restrictive for all to authenticated
  using ((select public.account_approved())) with check ((select public.account_approved()));
revoke all on public.category_limits from public, anon;
grant select, insert, update, delete on public.category_limits to authenticated;

-- An entry saved under a merged category goes to the one it was merged into, whichever way it is saved.
create or replace function public.follow_merged_category()
returns trigger
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  new.category_id := coalesce((select c.merged_into from public.categories c where c.id = new.category_id), new.category_id);
  return new;
end;
$fn$;
drop trigger if exists expenses_merged_category on public.expenses;
create trigger expenses_merged_category before insert or update of category_id on public.expenses
for each row when (new.category_id is not null) execute function public.follow_merged_category();
drop trigger if exists income_merged_category on public.income_entries;
create trigger income_merged_category before insert or update of category_id on public.income_entries
for each row when (new.category_id is not null) execute function public.follow_merged_category();
drop trigger if exists rules_merged_category on public.recurring_rules;
create trigger rules_merged_category before insert or update of category_id on public.recurring_rules
for each row when (new.category_id is not null) execute function public.follow_merged_category();

-- Moves every entry and repeat of p_from to p_into. The limit of p_into stays as it is, and that of p_from goes.
create or replace function public.merge_category(p_from uuid, p_into uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  perform 1 from public.categories c where c.user_id = auth.uid() and c.id in (p_from, p_into) order by c.id for update;
  if p_from = p_into or not exists (
    select 1 from public.categories f join public.categories t on t.kind = f.kind and t.user_id = f.user_id
    where f.user_id = auth.uid() and f.id = p_from and t.id = p_into and f.merged_into is null and t.merged_into is null
  ) then
    raise exception 'Category not found';
  end if;
  update public.categories set merged_into = p_into where user_id = auth.uid() and merged_into = p_from;
  update public.categories set merged_into = p_into, enabled = false where id = p_from;
  update public.categories set enabled = true where id = p_into and not enabled;
  update public.expenses set category_id = p_into where user_id = auth.uid() and category_id = p_from;
  update public.income_entries set category_id = p_into where user_id = auth.uid() and category_id = p_from;
  update public.recurring_rules set category_id = p_into where user_id = auth.uid() and category_id = p_from;
  delete from public.category_limits where user_id = auth.uid() and category_id = p_from;
end;
$fn$;

-- The earlier name is kept as a merged category, so that an entry type with that name still goes to this one.
create or replace function public.rename_category(p_id uuid, p_name text)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_old public.categories;
  v_name text := trim(p_name);
begin
  select * into v_old from public.categories c where c.user_id = auth.uid() and c.id = p_id and c.merged_into is null for update;
  if not found then
    raise exception 'Category not found';
  end if;
  if v_old.name = v_name then
    return;
  end if;
  -- Going back to an earlier name of the same category.
  delete from public.categories c where c.user_id = auth.uid() and c.merged_into = p_id and c.kind = v_old.kind and lower(trim(c.name)) = lower(v_name);
  if exists (select 1 from public.categories c where c.user_id = auth.uid() and c.kind = v_old.kind and c.id <> p_id and lower(trim(c.name)) = lower(v_name)) then
    raise exception 'Category name is taken';
  end if;
  update public.categories set name = v_name where id = p_id;
  if lower(trim(v_old.name)) <> lower(v_name) then
    insert into public.categories (name, kind, enabled, merged_into) values (v_old.name, v_old.kind, false, p_id);
  end if;
end;
$fn$;

-- Sorts entries into a category. A repeat that had none takes it too, so that its next entries are sorted already.
create or replace function public.set_entry_category(p_ids uuid[], p_category uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  if not exists (select 1 from public.categories c where c.user_id = auth.uid() and c.id = p_category and c.kind = 'expense') then
    raise exception 'Category not found';
  end if;
  update public.recurring_rules r set category_id = p_category
  where r.user_id = auth.uid() and r.category_id is null
    and r.id in (select e.recurring_rule_id from public.expenses e where e.user_id = auth.uid() and e.id = any (p_ids));
  update public.expenses e set category_id = p_category where e.user_id = auth.uid() and e.id = any (p_ids);
end;
$fn$;

-- Every expense that counts as spending from p_start to p_end, whole and once. One from an account or cash counts on its own
-- date, paid or not, and a card purchase on the day it was bought. Money invested does not count, nor does a repeating entry
-- that is still to be confirmed.
create or replace function public.category_expenses(p_start date, p_end date, p_paid_in text[])
returns table (id uuid, day date, amount numeric, name text, notes text, category_id uuid, person text, account_id uuid, card_id uuid)
language sql
stable
security invoker
set search_path = public
as $fn$
  select e.id, d.day, e.amount::numeric, e.name, e.notes, e.category_id, nullif(trim(e.person_name), ''), e.account_id, e.card_id
  from public.expenses e
  left join public.categories c on c.id = e.category_id
  cross join lateral (select case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else e.billing_date end as day) d
  where e.user_id = auth.uid() and d.day between p_start and p_end
    and not (e.to_confirm and e.recurring_rule_id is not null)
    -- The same rule as item_insights.
    and not (e.payment_method <> 'credit_card' and (e.investment_id is not null or lower(trim(e.name)) = any (p_paid_in) or coalesce(lower(trim(c.name)) = any (p_paid_in), false)));
$fn$;

-- Those entries, and what statements show beyond all entries, which belongs to no category.
create or replace function public.category_spending(p_start date, p_end date, p_paid_in text[])
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select jsonb_build_object(
    'entries', (select coalesce(jsonb_agg(to_jsonb(e) order by e.day desc, e.id), '[]'::jsonb) from public.category_expenses(p_start, p_end, p_paid_in) e),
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

-- The categories with a limit in a month, and what was spent in each. p_without leaves out an entry that is being edited.
-- names has the earlier names too, so that the entry form can tell which category a type belongs to.
create or replace function public.category_limit_status(p_month date, p_paid_in text[], p_without uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  with limits as (
    select distinct on (l.category_id) l.category_id, l.amount
    from public.category_limits l
    where l.user_id = auth.uid() and l.from_month <= date_trunc('month', p_month)::date
    order by l.category_id, l.from_month desc
  ), spent as (
    select e.category_id, sum(e.amount) as amount
    from public.category_expenses(date_trunc('month', p_month)::date, (date_trunc('month', p_month) + interval '1 month - 1 day')::date, p_paid_in) e
    where p_without is null or e.id <> p_without
    group by e.category_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id, 'name', c.name, 'limit', l.amount, 'spent', coalesce(s.amount, 0),
    'names', (select jsonb_agg(n.name) from public.categories n where n.user_id = auth.uid() and (n.id = c.id or n.merged_into = c.id))
  ) order by c.name), '[]'::jsonb)
  from limits l join public.categories c on c.id = l.category_id left join spent s on s.category_id = c.id
  where l.amount is not null;
$fn$;

-- The category last chosen for each person or vendor.
create or replace function public.person_categories(p_paid_in text[])
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_object_agg(t.person, t.name), '{}'::jsonb) from (
    select distinct on (lower(trim(e.person_name))) lower(trim(e.person_name)) as person, c.name
    from public.expenses e join public.categories c on c.id = e.category_id
    where e.user_id = auth.uid() and trim(e.person_name) <> '' and c.enabled and e.investment_id is null and not lower(trim(c.name)) = any (p_paid_in)
    order by lower(trim(e.person_name)), coalesce(e.purchase_date, e.billing_date) desc, e.created_at desc
  ) t;
$fn$;

revoke all on function public.follow_merged_category() from public, anon, authenticated;
revoke all on function public.merge_category(uuid, uuid) from public, anon;
revoke all on function public.rename_category(uuid, text) from public, anon;
revoke all on function public.set_entry_category(uuid[], uuid) from public, anon;
revoke all on function public.category_expenses(date, date, text[]) from public, anon;
revoke all on function public.category_spending(date, date, text[]) from public, anon;
revoke all on function public.category_limit_status(date, text[], uuid) from public, anon;
revoke all on function public.person_categories(text[]) from public, anon;
grant execute on function public.merge_category(uuid, uuid), public.rename_category(uuid, text), public.set_entry_category(uuid[], uuid),
  public.category_expenses(date, date, text[]), public.category_spending(date, date, text[]), public.category_limit_status(date, text[], uuid),
  public.person_categories(text[]) to authenticated;

notify pgrst, 'reload schema';
