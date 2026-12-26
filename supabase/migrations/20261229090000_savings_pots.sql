-- Savings pots: money the person already has, set aside for a goal. Nothing here moves money or changes a balance.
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
  -- The amount to ask about each month. It is only set aside once the person confirms it.
  monthly_amount numeric(14,2) check (monthly_amount > 0),
  monthly_day integer check (monthly_day between 1 and 31),
  monthly_account_id uuid,
  -- The first day to ask about.
  monthly_from date,
  status text not null default 'saving' check (status in ('saving', 'achieved', 'closed')),
  -- True once the person chose to go on saving past the target.
  keep_saving boolean not null default false,
  -- When it was marked as achieved, or closed.
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  constraint pots_account_user_fk foreign key (monthly_account_id, user_id)
    references public.financial_accounts (id, user_id) on delete set null (monthly_account_id),
  constraint pots_monthly_complete check (monthly_amount is null or (monthly_day is not null and monthly_from is not null))
);
create index if not exists savings_pots_user_idx on public.savings_pots (user_id);

-- A pot's history. What a pot holds from an account is the sum of its amounts.
create table if not exists public.pot_moves (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  pot_id uuid not null,
  kind text not null check (kind in ('in', 'out', 'reduced', 'moved', 'skipped', 'linked', 'unlinked')),
  account_id uuid,
  -- Above zero when money goes into the pot, below zero when it leaves.
  amount numeric(14,2) not null default 0,
  -- The pot on the other side of a move between two pots.
  other_pot_id uuid,
  -- Kept as text, so that the history still reads well after the investment is gone.
  investment_name text,
  -- The first day of the month that a monthly amount was confirmed or skipped for.
  for_month date check (extract(day from for_month) = 1),
  created_at timestamptz not null default clock_timestamp(),
  unique (pot_id, for_month),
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

-- Sets money aside. The app checks that the account has it free, because an account's balance is worked out there.
create or replace function public.set_aside(p_pot uuid, p_account uuid, p_amount numeric, p_month date default null)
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
  if exists (select 1 from public.pot_moves where pot_id = p_pot and for_month = p_month) then
    raise exception 'This month is already answered for the pot';
  end if;
  insert into public.pot_moves (pot_id, kind, account_id, amount, for_month) values (p_pot, 'in', p_account, p_amount, p_month);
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

create or replace function public.skip_pot_month(p_pot uuid, p_month date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  perform public.lock_pot(p_pot);
  if exists (select 1 from public.pot_moves where pot_id = p_pot and for_month = p_month) then
    raise exception 'This month is already answered for the pot';
  end if;
  insert into public.pot_moves (pot_id, kind, for_month) values (p_pot, 'skipped', p_month);
end;
$fn$;

-- Takes back the answer for a month, so that the app asks again.
create or replace function public.undo_pot_month(p_pot uuid, p_month date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_move public.pot_moves%rowtype;
begin
  perform public.lock_pot(p_pot);
  select * into v_move from public.pot_moves where pot_id = p_pot and for_month = p_month;
  if not found then
    return;
  end if;
  if v_move.amount > 0 and v_move.amount > (select sum(amount) from public.pot_moves where pot_id = p_pot and account_id = v_move.account_id) then
    raise exception 'The pot does not hold that much from this account';
  end if;
  delete from public.pot_moves where id = v_move.id;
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

revoke all on function public.lock_pot(uuid), public.set_aside(uuid, uuid, numeric, date), public.take_from_pot(uuid, uuid, numeric, uuid, boolean),
  public.skip_pot_month(uuid, date), public.undo_pot_month(uuid, date), public.close_pot(uuid) from public, anon;
grant execute on function public.lock_pot(uuid), public.set_aside(uuid, uuid, numeric, date), public.take_from_pot(uuid, uuid, numeric, uuid, boolean),
  public.skip_pot_month(uuid, date), public.undo_pot_month(uuid, date), public.close_pot(uuid) to authenticated;

notify pgrst, 'reload schema';
