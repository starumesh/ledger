-- Savings pots: money and investments the person already has, tagged with a goal to track its progress.
-- Nothing here is a payment or an entry, and no balance changes.
-- Paste this into the Supabase SQL editor after 20261227090000_investments.sql. Running it twice is harmless.

do $$
begin
  if to_regclass('public.investments') is null then
    raise exception 'Run 20261227090000_investments.sql before this file';
  end if;
end $$;

create table if not exists public.savings_pots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(trim(name)) > 0),
  icon text not null default 'target' check (char_length(icon) between 1 and 30),
  target numeric(14,2) not null check (target > 0),
  target_date date,
  status text not null default 'saving' check (status in ('saving', 'achieved', 'closed')),
  -- True once the person chose to go on saving past the target.
  keep_saving boolean not null default false,
  -- When it was marked as achieved, or closed.
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create index if not exists savings_pots_user_idx on public.savings_pots (user_id);

-- A pot's history. What a pot holds from an account is the sum of its amounts.
create table if not exists public.pot_moves (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  pot_id uuid not null,
  kind text not null check (kind in ('in', 'out', 'reduced', 'moved', 'linked', 'unlinked')),
  account_id uuid,
  -- Above zero when money goes into the pot, below zero when it leaves.
  amount numeric(14,2) not null default 0,
  -- The pot on the other side of a move between two pots.
  other_pot_id uuid,
  -- Kept as text, so that the history still reads well after the investment is gone.
  investment_name text,
  created_at timestamptz not null default clock_timestamp(),
  constraint pot_moves_pot_user_fk foreign key (pot_id, user_id) references public.savings_pots (id, user_id) on delete cascade,
  constraint pot_moves_other_user_fk foreign key (other_pot_id, user_id)
    references public.savings_pots (id, user_id) on delete set null (other_pot_id),
  constraint pot_moves_account_user_fk foreign key (account_id, user_id) references public.financial_accounts (id, user_id),
  constraint pot_moves_amount_kind check (
    case when kind in ('in', 'out', 'reduced', 'moved') then account_id is not null and amount <> 0 else account_id is null and amount = 0 end
  )
);
create index if not exists pot_moves_user_idx on public.pot_moves (user_id);
create index if not exists pot_moves_account_idx on public.pot_moves (account_id);
create index if not exists pot_moves_other_idx on public.pot_moves (other_pot_id) where other_pot_id is not null;

drop trigger if exists savings_pots_user on public.savings_pots;
create trigger savings_pots_user before insert on public.savings_pots
for each row execute function public.set_user_id();
drop trigger if exists savings_pots_touch on public.savings_pots;
create trigger savings_pots_touch before update on public.savings_pots
for each row execute function public.touch_updated_at();
drop trigger if exists pot_moves_user on public.pot_moves;
create trigger pot_moves_user before insert on public.pot_moves
for each row execute function public.set_user_id();

-- An earlier version of this file also had monthly amounts. These lines clear them where it was run, and do nothing otherwise.
drop function if exists public.skip_pot_month(uuid, date);
drop function if exists public.undo_pot_month(uuid, date);
drop function if exists public.set_aside(uuid, uuid, numeric, date);
delete from public.pot_moves where kind = 'skipped';
alter table public.pot_moves drop constraint if exists pot_moves_kind_check;
alter table public.pot_moves add constraint pot_moves_kind_check check (kind in ('in', 'out', 'reduced', 'moved', 'linked', 'unlinked'));
alter table public.pot_moves drop column if exists for_month;
alter table public.savings_pots
  drop column if exists monthly_amount, drop column if exists monthly_day, drop column if exists monthly_account_id, drop column if exists monthly_from;

alter table public.savings_pots enable row level security;
alter table public.savings_pots force row level security;
drop policy if exists savings_pots_own on public.savings_pots;
create policy savings_pots_own on public.savings_pots for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.savings_pots from public, anon;
grant select, insert, update, delete on public.savings_pots to authenticated;

alter table public.pot_moves enable row level security;
alter table public.pot_moves force row level security;
drop policy if exists pot_moves_own on public.pot_moves;
create policy pot_moves_own on public.pot_moves for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.pot_moves from public, anon;
grant select, insert, delete on public.pot_moves to authenticated;

-- The one pot an investment counts towards. Deleting a pot keeps the investment.
alter table public.investments add column if not exists pot_id uuid;
alter table public.investments drop constraint if exists investments_pot_user_fk;
alter table public.investments add constraint investments_pot_user_fk
  foreign key (pot_id, user_id) references public.savings_pots (id, user_id) on delete set null (pot_id);
create index if not exists investments_pot_idx on public.investments (pot_id) where pot_id is not null;

-- Notes in the history of a pot that an investment was linked to it, or left it. A pot that is being deleted gets no note.
create or replace function public.note_pot_investment()
returns trigger
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  if tg_op <> 'INSERT' and old.pot_id is not null and (tg_op = 'DELETE' or new.pot_id is distinct from old.pot_id)
    and exists (select 1 from public.savings_pots p join public.profiles u on u.id = p.user_id where p.id = old.pot_id) then
    insert into public.pot_moves (user_id, pot_id, kind, investment_name) values (old.user_id, old.pot_id, 'unlinked', old.name);
  end if;
  if tg_op <> 'DELETE' and new.pot_id is not null and (tg_op = 'INSERT' or new.pot_id is distinct from old.pot_id) then
    insert into public.pot_moves (user_id, pot_id, kind, investment_name) values (new.user_id, new.pot_id, 'linked', new.name);
  end if;
  return null;
end;
$fn$;
revoke all on function public.note_pot_investment() from public, anon, authenticated;
drop trigger if exists investments_pot_note on public.investments;
create trigger investments_pot_note after insert or delete or update of pot_id on public.investments
for each row execute function public.note_pot_investment();

-- Locks a pot, so that two changes at once cannot take the same money out of it.
create or replace function public.lock_pot(p_pot uuid)
returns public.savings_pots
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_pot public.savings_pots%rowtype;
begin
  select * into v_pot from public.savings_pots where id = p_pot and user_id = auth.uid() for update;
  if not found then
    raise exception 'Savings pot not found';
  end if;
  if v_pot.status = 'closed' then
    raise exception 'This pot is closed';
  end if;
  return v_pot;
end;
$fn$;

-- Tags money with a pot. The app checks that the account holds it, because an account's balance is worked out there.
create or replace function public.set_aside(p_pot uuid, p_account uuid, p_amount numeric)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  perform public.lock_pot(p_pot);
  if p_amount is null or p_amount <= 0 then
    raise exception 'Payment must be positive';
  end if;
  insert into public.pot_moves (pot_id, kind, account_id, amount) values (p_pot, 'in', p_account, p_amount);
end;
$fn$;

-- Takes money out of a pot, or moves it to another one. p_reduced marks money taken out because the account ran short.
create or replace function public.take_from_pot(p_pot uuid, p_account uuid, p_amount numeric, p_to uuid default null, p_reduced boolean default false)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_first uuid := least(p_pot, p_to);
  v_second uuid := greatest(p_pot, p_to);
begin
  -- Always locked in the same order, so that two moves in opposite directions cannot block each other.
  perform public.lock_pot(v_first);
  if v_second <> v_first then
    perform public.lock_pot(v_second);
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Payment must be positive';
  end if;
  if p_to = p_pot then
    raise exception 'Choose a different pot';
  end if;
  if p_amount > (select coalesce(sum(amount), 0) from public.pot_moves where pot_id = p_pot and account_id = p_account) then
    raise exception 'The pot does not hold that much from this account';
  end if;
  insert into public.pot_moves (pot_id, kind, account_id, amount, other_pot_id)
  values (p_pot, case when p_to is not null then 'moved' when p_reduced then 'reduced' else 'out' end, p_account, -p_amount, p_to);
  if p_to is not null then
    insert into public.pot_moves (pot_id, kind, account_id, amount, other_pot_id) values (p_to, 'moved', p_account, p_amount, p_pot);
  end if;
end;
$fn$;

-- Frees everything in a pot and keeps its history.
create or replace function public.close_pot(p_pot uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  perform public.lock_pot(p_pot);
  insert into public.pot_moves (pot_id, kind, account_id, amount)
  select p_pot, 'out', account_id, -sum(amount) from public.pot_moves
  where pot_id = p_pot and account_id is not null group by account_id having sum(amount) > 0;
  update public.investments set pot_id = null where pot_id = p_pot;
  update public.savings_pots set status = 'closed', ended_at = now() where id = p_pot;
end;
$fn$;

revoke all on function public.lock_pot(uuid), public.set_aside(uuid, uuid, numeric), public.take_from_pot(uuid, uuid, numeric, uuid, boolean),
  public.close_pot(uuid) from public, anon;
grant execute on function public.lock_pot(uuid), public.set_aside(uuid, uuid, numeric), public.take_from_pot(uuid, uuid, numeric, uuid, boolean),
  public.close_pot(uuid) to authenticated;

notify pgrst, 'reload schema';
