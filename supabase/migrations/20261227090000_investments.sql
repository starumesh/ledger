-- Investments: what the person holds, the ledger entries that belong to each holding, and categories for them.
-- Paste this into the Supabase SQL editor after 20261226120000_statement_uploads.sql. Running it twice is harmless.

create table if not exists public.investments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('fd', 'rd', 'sip', 'stocks', 'crypto', 'bonds', 'nsc', 'ppf', 'epf', 'other')),
  -- The person's own section name, such as Gold. Only for kind 'other'.
  section text check (section is null or (kind = 'other' and char_length(trim(section)) > 0)),
  name text not null check (char_length(trim(name)) > 0),
  institution text,
  -- Both figures are as on valued_on. Later linked entries are added by the app and are not stored here.
  invested numeric(14,2) not null default 0 check (invested >= 0),
  -- Null means no value has been entered, so the holding counts at the amount invested.
  current_value numeric(14,2) check (current_value >= 0),
  valued_on date not null default current_date,
  -- When the figures above were last typed in. Set by the trigger below.
  valued_at timestamptz not null default now(),
  units numeric(20,8) check (units >= 0),
  annual_rate numeric(7,4) check (annual_rate between 0 and 100),
  monthly_amount numeric(14,2) check (monthly_amount >= 0),
  started_on date,
  matures_on date,
  maturity_amount numeric(14,2) check (maturity_amount >= 0),
  notes text,
  -- False once it has been sold, withdrawn or matured. It then leaves the Wealth figure.
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create index if not exists investments_user_idx on public.investments (user_id);

create or replace function public.stamp_investment_value()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  if tg_op = 'INSERT' then
    new.valued_at := now();
  elsif (new.invested, new.current_value, new.valued_on) is distinct from (old.invested, old.current_value, old.valued_on) then
    new.valued_at := now();
  else
    new.valued_at := old.valued_at;
  end if;
  return new;
end;
$fn$;

drop trigger if exists investments_user on public.investments;
create trigger investments_user before insert on public.investments
for each row execute function public.set_user_id();
drop trigger if exists investments_touch on public.investments;
create trigger investments_touch before update on public.investments
for each row execute function public.touch_updated_at();
drop trigger if exists investments_valued on public.investments;
create trigger investments_valued before insert or update on public.investments
for each row execute function public.stamp_investment_value();

alter table public.investments enable row level security;
alter table public.investments force row level security;
drop policy if exists investments_own on public.investments;
create policy investments_own on public.investments for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.investments from public, anon;
grant select, insert, update, delete on public.investments to authenticated;

-- Which holding an entry belongs to. Deleting a holding keeps its entries.
alter table public.expenses add column if not exists investment_id uuid;
alter table public.income_entries add column if not exists investment_id uuid;
-- True when the figures typed in for the holding already include this money, so it must not move the value again.
alter table public.expenses add column if not exists investment_included boolean not null default false;
alter table public.income_entries add column if not exists investment_included boolean not null default false;

alter table public.expenses drop constraint if exists expenses_investment_user_fk;
alter table public.expenses add constraint expenses_investment_user_fk
  foreign key (investment_id, user_id) references public.investments (id, user_id) on delete set null (investment_id);
alter table public.income_entries drop constraint if exists income_investment_user_fk;
alter table public.income_entries add constraint income_investment_user_fk
  foreign key (investment_id, user_id) references public.investments (id, user_id) on delete set null (investment_id);

create index if not exists expenses_investment_idx on public.expenses (investment_id) where investment_id is not null;
create index if not exists income_investment_idx on public.income_entries (investment_id) where investment_id is not null;

-- The names match INVESTMENT_ENTRY_KINDS in src/domain/investments.ts.
create or replace function public.add_investment_categories()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  insert into public.categories (user_id, name, kind, is_system)
  select new.id, c.name, c.kind, true
  from (values
    ('Fixed deposit (FD)', 'expense'), ('Recurring deposit (RD)', 'expense'), ('Mutual fund / SIP', 'expense'),
    ('Stocks / equity', 'expense'), ('Crypto', 'expense'), ('Bonds', 'expense'), ('NSC', 'expense'),
    ('PPF', 'expense'), ('EPF / PF', 'expense'), ('Other investment', 'expense'),
    ('Dividend', 'income'), ('Investment interest', 'income'), ('Investment withdrawal', 'income')
  ) as c (name, kind)
  where not exists (
    select 1 from public.categories x where x.user_id = new.id and x.kind = c.kind and lower(trim(x.name)) = lower(c.name)
  );
  return new;
end;
$fn$;
revoke all on function public.add_investment_categories() from public, anon, authenticated;

drop trigger if exists profiles_investment_categories on public.profiles;
create trigger profiles_investment_categories after insert on public.profiles
for each row execute function public.add_investment_categories();

-- The same categories for people who already have an account.
insert into public.categories (user_id, name, kind, is_system)
select p.id, c.name, c.kind, true
from public.profiles p
cross join (values
  ('Fixed deposit (FD)', 'expense'), ('Recurring deposit (RD)', 'expense'), ('Mutual fund / SIP', 'expense'),
  ('Stocks / equity', 'expense'), ('Crypto', 'expense'), ('Bonds', 'expense'), ('NSC', 'expense'),
  ('PPF', 'expense'), ('EPF / PF', 'expense'), ('Other investment', 'expense'),
  ('Dividend', 'income'), ('Investment interest', 'income'), ('Investment withdrawal', 'income')
) as c (name, kind)
where not exists (
  select 1 from public.categories x where x.user_id = p.id and x.kind = c.kind and lower(trim(x.name)) = lower(c.name)
);

notify pgrst, 'reload schema';
