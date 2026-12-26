-- Family view: two people who both agree can share chosen accounts, cards, loans, pots and bills.
-- Paste this into the Supabase SQL editor after 20261229090000_savings_pots.sql. Running it twice is harmless.
--
-- Every existing table keeps its own-row access rules, so one person still cannot read another person's tables.
-- What is shared is given out only by the functions below, which check on every call who is asking, whether the two are
-- still linked, whether the item is shared, and for which months.

do $$
begin
  if to_regprocedure('public.add_recurring_entries(date)') is null then
    raise exception 'Run 20261228090000_recurring_entries.sql before this file';
  end if;
  if to_regclass('public.savings_pots') is null then
    raise exception 'Run 20261229090000_savings_pots.sql before this file';
  end if;
end $$;

-- ---------------------------------------------------------------- Tables

-- Invites, and the link they become once accepted. There is no access to this table, not even to one's own rows, because
-- a row says whether the invited username exists.
create table if not exists public.family_links (
  id uuid primary key default gen_random_uuid(),
  inviter_id uuid not null references public.profiles (id) on delete cascade,
  -- Null when nobody has the username. The inviter is never told.
  invitee_id uuid references public.profiles (id) on delete cascade,
  -- As the inviter typed it.
  username text not null,
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  declined_at timestamptz,
  -- Cancelled, replaced, or no longer sharing.
  ended_at timestamptz,
  check (inviter_id is distinct from invitee_id)
);
create index if not exists family_links_inviter_idx on public.family_links (inviter_id) where ended_at is null;
create index if not exists family_links_invitee_idx on public.family_links (invitee_id) where ended_at is null;
alter table public.family_links enable row level security;
alter table public.family_links force row level security;
revoke all on public.family_links from public, anon, authenticated;

-- What a person shares, one row for each item. Only the owner can read or change it, and only for items of their own.
create table if not exists public.family_shares (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  account_id uuid unique,
  card_id uuid unique,
  loan_id uuid unique,
  pot_id uuid unique,
  rule_id uuid unique,
  access text not null default 'view' check (access in ('view', 'add')),
  -- The first and last month shared. Null from_month shares everything, and null to_month has no end.
  from_month date check (extract(day from from_month) = 1),
  to_month date check (extract(day from to_month) = 1),
  show_balance boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint family_shares_one_item check (num_nonnulls(account_id, card_id, loan_id, pot_id, rule_id) = 1),
  constraint family_shares_months check (to_month is null or (from_month is not null and to_month >= from_month)),
  constraint family_shares_account_fk foreign key (account_id, user_id) references public.financial_accounts (id, user_id) on delete cascade,
  constraint family_shares_card_fk foreign key (card_id, user_id) references public.credit_cards (id, user_id) on delete cascade,
  constraint family_shares_loan_fk foreign key (loan_id, user_id) references public.loans (id, user_id) on delete cascade,
  constraint family_shares_pot_fk foreign key (pot_id, user_id) references public.savings_pots (id, user_id) on delete cascade,
  constraint family_shares_rule_fk foreign key (rule_id, user_id) references public.recurring_rules (id, user_id) on delete cascade
);
create index if not exists family_shares_user_idx on public.family_shares (user_id);

drop trigger if exists family_shares_user on public.family_shares;
create trigger family_shares_user before insert on public.family_shares
for each row execute function public.set_user_id();
drop trigger if exists family_shares_touch on public.family_shares;
create trigger family_shares_touch before update on public.family_shares
for each row execute function public.touch_updated_at();

alter table public.family_shares enable row level security;
alter table public.family_shares force row level security;
drop policy if exists family_shares_own on public.family_shares;
create policy family_shares_own on public.family_shares for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.family_shares from public, anon;
grant select, insert, update, delete on public.family_shares to authenticated;

-- What one person paid towards the other's loan or bill, or counts towards the other's goal. It is a note between the two
-- and changes neither ledger.
create table if not exists public.family_payments (
  id uuid primary key default gen_random_uuid(),
  -- Who paid.
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- Whose item it is.
  owner_id uuid not null references public.profiles (id) on delete cascade,
  loan_id uuid,
  pot_id uuid,
  rule_id uuid,
  amount numeric(14,2) not null check (amount > 0),
  paid_on date not null,
  notes text,
  created_at timestamptz not null default now(),
  constraint family_payments_one_item check (num_nonnulls(loan_id, pot_id, rule_id) = 1),
  constraint family_payments_loan_fk foreign key (loan_id, owner_id) references public.loans (id, user_id) on delete cascade,
  constraint family_payments_pot_fk foreign key (pot_id, owner_id) references public.savings_pots (id, user_id) on delete cascade,
  constraint family_payments_rule_fk foreign key (rule_id, owner_id) references public.recurring_rules (id, user_id) on delete cascade
);
create index if not exists family_payments_owner_idx on public.family_payments (owner_id, user_id);
create index if not exists family_payments_user_idx on public.family_payments (user_id);
alter table public.family_payments enable row level security;
alter table public.family_payments force row level security;
revoke all on public.family_payments from public, anon, authenticated;

-- Who added an entry, when it was not the owner. The name is kept so that it still reads well after sharing stops.
alter table public.expenses
  add column if not exists added_by uuid references public.profiles (id) on delete set null,
  add column if not exists added_by_name text;
alter table public.income_entries
  add column if not exists added_by uuid references public.profiles (id) on delete set null,
  add column if not exists added_by_name text;
create index if not exists expenses_added_by_idx on public.expenses (added_by) where added_by is not null;
create index if not exists income_added_by_idx on public.income_entries (added_by) where added_by is not null;

-- The same as before for anyone using the app: a new row is always their own. Only add_family_entry below, which runs as
-- the database owner after its checks, can name the person whose item it adds to.
create or replace function public.set_user_id()
returns trigger
language plpgsql
as $$
begin
  if auth.uid() is not null and (new.user_id is null or current_user in ('anon', 'authenticated')) then
    new.user_id := auth.uid();
  elsif new.user_id is null then
    raise exception 'Not authenticated';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------- Helpers, which nobody can call directly

create or replace function public.family_today()
returns date
language sql
stable
set search_path = public, pg_temp
as $fn$ select (now() at time zone 'Asia/Kolkata')::date $fn$;

create or replace function public.family_covers(p_from date, p_to date, p_day date)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select p_day is not null and (p_from is null or p_day >= p_from) and (p_to is null or p_day < (p_to + interval '1 month')::date);
$fn$;

-- The one person that someone shares with right now, or null.
create or replace function public.family_partner(p_user uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select case when l.inviter_id = p_user then l.invitee_id else l.inviter_id end
  from public.family_links l
  where l.accepted_at is not null and l.ended_at is null and p_user in (l.inviter_id, l.invitee_id)
  limit 1;
$fn$;

-- True when a card bill can hold purchases from before the shared months, whether or not it does.
create or replace function public.family_bill_reaches_back(p_from date, p_bill date, p_billing_day integer)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select p_from is not null and public.month_day((date_trunc('month', p_bill) - interval '1 month')::date, p_billing_day) + 1 < p_from;
$fn$;

-- What an account holds on a day. Follows the same rules as cash_position_base and account_statement_gaps.
create or replace function public.family_account_balance(p_account uuid, p_as_of date)
returns numeric
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with acct as (
    select * from public.financial_accounts where id = p_account
  ), moves as (
    select -p.amount as amount, p.payment_date as day from public.expense_payments p
      join public.expenses e on e.id = p.expense_id where p.account_id = p_account and e.payment_method <> 'credit_card'
    union all select -p.amount, p.payment_date from public.card_statement_payments p where p.account_id = p_account
    union all select -p.amount, p.payment_date from public.loan_installment_payments p where p.account_id = p_account
    union all select -r.amount_lent, r.date_lent from public.receivables r where r.account_id = p_account
    union all select i.actual_amount, i.actual_date from public.income_entries i where i.account_id = p_account and i.status = 'received'
    union all select r.amount, r.payment_date from public.receivable_repayments r where r.account_id = p_account
  ), gaps as (
    select greatest(u.received - coalesce(sum(m.amount) filter (where m.amount > 0), 0), 0)
      - greatest(u.spent + coalesce(sum(m.amount) filter (where m.amount < 0), 0), 0) as amount, d.last_day as day
    from public.statement_uploads u
    cross join acct a
    cross join lateral (select (u.month + interval '1 month - 1 day')::date as last_day) d
    left join moves m on m.day between greatest(u.month, a.opening_on) and d.last_day
    where u.account_id = p_account
    group by u.id, u.received, u.spent, d.last_day
  )
  select case when p_as_of >= a.opening_on - 1 then round(a.opening_balance + coalesce((
    select sum(x.amount) from (select * from moves union all select * from gaps) x where x.day between a.opening_on and p_as_of
  ), 0), 2) end
  from acct a;
$fn$;

-- What is owed on a card on a day, billed or not.
create or replace function public.family_card_owed(p_card uuid, p_as_of date)
returns numeric
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  return greatest(coalesce((
    select sum(e.amount) from public.expenses e
    where e.card_id = p_card and e.payment_method = 'credit_card' and coalesce(e.purchase_date, e.billing_date) <= p_as_of
  ), 0) + coalesce((
    -- The part of an uploaded bill that no saved purchase explains.
    select sum(greatest(u.amount_due - coalesce((
      select sum(e.amount) from public.expenses e
      where e.card_id = p_card and e.payment_method = 'credit_card' and date_trunc('month', coalesce(e.due_date, e.billing_date))::date = u.month
    ), 0), 0)) from public.statement_uploads u where u.card_id = p_card and u.statement_date <= p_as_of
  ), 0) - coalesce((
    select sum(p.amount) from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id
    where s.card_id = p_card and p.payment_date <= p_as_of
  ), 0), 0);
end;
$fn$;

-- What is left on a loan on a day. Follows the same rules as loan_outstanding. Null when the loan has no amount.
create or replace function public.family_loan_left(p_loan uuid, p_as_of date)
returns numeric
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select case
    when p_as_of < l.start_date or l.foreclosure_date <= p_as_of then 0
    when l.statement_outstanding is not null and p_as_of >= l.statement_on then greatest(l.statement_outstanding - coalesce((
      select sum(p.principal_applied) from public.loan_installment_payments p where p.loan_id = l.id and p.payment_date > l.statement_on and p.payment_date <= p_as_of
    ), 0), 0)
    else greatest(l.original_amount - coalesce((
      select sum(p.principal_applied) from public.loan_installment_payments p where p.loan_id = l.id and p.payment_date <= p_as_of
    ), 0), 0)
  end
  from public.loans l where l.id = p_loan;
$fn$;

-- What a pot holds today: money set aside, its open investments, and what the partner noted as paid in.
-- The value of an investment follows holdingFigures in src/domain/investments.ts.
create or replace function public.family_pot_saved(p_pot uuid)
returns numeric
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select coalesce((select sum(m.amount) from public.pot_moves m where m.pot_id = p_pot), 0)
    + coalesce((
      select sum(greatest(coalesce(v.current_value, v.invested) + coalesce((
        select sum(p.amount) from public.expenses e
        join public.expense_payments p on p.expense_id = e.id
        cross join lateral (select least(p.payment_date, e.billing_date) as day) d
        where e.investment_id = v.id and not e.investment_included and e.payment_method <> 'credit_card'
          and (d.day > v.valued_on or (p.created_at > v.valued_at and (d.day = v.valued_on or (not e.to_confirm and e.created_at < v.valued_at))))
      ), 0) - coalesce((
        select sum(i.actual_amount) from public.income_entries i
        left join public.categories c on c.id = i.category_id
        where i.investment_id = v.id and not i.investment_included and i.status = 'received'
          and 'investment withdrawal' in (lower(trim(i.source)), lower(trim(c.name)))
          and (i.actual_date > v.valued_on or (i.actual_date = v.valued_on and i.updated_at > v.valued_at))
      ), 0), 0))
      from public.investments v where v.pot_id = p_pot and v.enabled
    ), 0)
    + coalesce((
      select sum(f.amount) from public.family_payments f
      where f.pot_id = p_pot and f.user_id = public.family_partner(f.owner_id)
    ), 0);
$fn$;

-- ---------------------------------------------------------------- Inviting, accepting and stopping

create or replace function public.family_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  v_partner := public.family_partner(v_me);
  return jsonb_build_object(
    'partner', (select jsonb_build_object('name', coalesce(nullif(trim(p.display_name), ''), p.username), 'username', p.username) from public.profiles p where p.id = v_partner),
    -- Looks the same whether the username exists, the invite is unanswered, or it was declined.
    'sent', (select jsonb_build_object('id', l.id, 'username', l.username) from public.family_links l
      where l.inviter_id = v_me and l.accepted_at is null and l.ended_at is null and l.created_at > now() - interval '30 days' limit 1),
    'received', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'name', coalesce(nullif(trim(p.display_name), ''), p.username), 'username', p.username) order by l.created_at)
      from public.family_links l join public.profiles p on p.id = l.inviter_id
      where l.invitee_id = v_me and l.accepted_at is null and l.declined_at is null and l.ended_at is null and l.created_at > now() - interval '30 days'), '[]'::jsonb)
  );
end;
$fn$;

create or replace function public.invite_family(p_username text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_name text := lower(trim(coalesce(p_username, '')));
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  -- One at a time for each person, so that two taps cannot send two invites.
  perform 1 from public.profiles where id = v_me for update;
  if v_name !~ '^[a-z0-9_]{3,30}$' then
    raise exception 'Enter a valid username';
  end if;
  if exists (select 1 from public.profiles where id = v_me and lower(username) = v_name) then
    raise exception 'You cannot invite yourself';
  end if;
  if public.family_partner(v_me) is not null then
    raise exception 'You are already sharing with someone';
  end if;
  update public.family_links set ended_at = now()
  where inviter_id = v_me and accepted_at is null and ended_at is null and created_at <= now() - interval '30 days';
  if exists (select 1 from public.family_links where inviter_id = v_me and ended_at is null) then
    raise exception 'Cancel your earlier invite first';
  end if;
  if (select count(*) from public.family_links where inviter_id = v_me and created_at > now() - interval '1 day') >= 10 then
    raise exception 'Too many invites today';
  end if;
  insert into public.family_links (inviter_id, invitee_id, username)
  values (v_me, (select id from public.profiles where lower(username) = v_name), v_name);
end;
$fn$;

create or replace function public.cancel_family_invite(p_invite uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  update public.family_links set ended_at = now()
  where id = p_invite and inviter_id = auth.uid() and accepted_at is null and ended_at is null;
end;
$fn$;

create or replace function public.answer_family_invite(p_invite uuid, p_accept boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_inviter uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  select inviter_id into v_inviter from public.family_links where id = p_invite and invitee_id = v_me;
  -- Both people are locked in the same order, so that neither can end up linked to two others.
  perform 1 from public.profiles where id in (v_me, v_inviter) order by id for update;
  perform 1 from public.family_links
  where id = p_invite and invitee_id = v_me and accepted_at is null and declined_at is null and ended_at is null and created_at > now() - interval '30 days'
  for update;
  if not found then
    raise exception 'This invite is no longer open';
  end if;
  if not coalesce(p_accept, false) then
    update public.family_links set declined_at = now() where id = p_invite;
    return;
  end if;
  if public.family_partner(v_me) is not null then
    raise exception 'You are already sharing with someone';
  end if;
  if public.family_partner(v_inviter) is not null then
    raise exception 'This invite is no longer open';
  end if;
  -- Both start with nothing shared.
  delete from public.family_shares where user_id in (v_me, v_inviter);
  update public.family_links set accepted_at = now() where id = p_invite;
  update public.family_links set ended_at = now()
  where id <> p_invite and inviter_id in (v_me, v_inviter) and accepted_at is null and ended_at is null;
end;
$fn$;

-- Either person can stop. What was shared is forgotten on both sides, and each keeps their own ledger.
create or replace function public.stop_family()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  v_partner := public.family_partner(v_me);
  perform 1 from public.profiles where id in (v_me, v_partner) order by id for update;
  if v_partner is null or public.family_partner(v_me) is distinct from v_partner then
    return;
  end if;
  update public.family_links set ended_at = now()
  where accepted_at is not null and ended_at is null and v_me in (inviter_id, invitee_id);
  delete from public.family_shares where user_id in (v_me, v_partner);
end;
$fn$;

-- ---------------------------------------------------------------- What is shared, for one month

-- Gives back the items both people share for a month, and nothing about any other item. The same limits apply to the
-- caller's own items, so both see the same screen. Null when the caller is not linked to anyone.
create or replace function public.family_view(p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid;
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_today date := public.family_today();
  v_as_of date := least(public.family_today(), (date_trunc('month', p_month) + interval '1 month - 1 day')::date);
  v_share public.family_shares%rowtype;
  v_card public.credit_cards%rowtype;
  v_bill date;
  v_item jsonb;
  v_items jsonb := '[]'::jsonb;
  v_balance boolean;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  v_partner := public.family_partner(v_me);
  if v_partner is null then
    return null;
  end if;

  for v_share in
    select * from public.family_shares s
    where s.user_id in (v_me, v_partner) and public.family_covers(s.from_month, s.to_month, v_start)
    order by s.created_at, s.id
  loop
    v_item := null;
    -- A balance is only for a day inside the shared months.
    v_balance := v_share.show_balance and public.family_covers(v_share.from_month, v_share.to_month, v_as_of);

    if v_share.account_id is not null then
      select jsonb_build_object('kind', 'account', 'name', a.name, 'open', a.enabled,
        'balance', case when v_balance then public.money_text(public.family_account_balance(a.id, v_as_of)) end,
        -- Money that moved in the month. A payment for something that is not shared does not say what it was for.
        'entries', coalesce((
          select jsonb_agg(jsonb_build_object('id', x.id, 'type', x.type, 'note', coalesce(x.note, ''), 'amount', public.money_text(x.amount), 'on', x.day,
            'income', x.income, 'covered', x.covered, 'addedBy', coalesce(x.added_by_name, ''), 'removable', x.removable, 'removeId', x.remove_id) order by x.day desc, x.id)
          from (
            select p.id, e.name as type, e.notes as note, p.amount, p.payment_date as day, false as income, false as covered, e.added_by_name,
              v_share.user_id <> v_me and e.added_by is not distinct from v_me and e.recurring_rule_id is null and e.investment_id is null as removable, case when e.added_by = v_me then e.id end as remove_id
            from public.expense_payments p join public.expenses e on e.id = p.expense_id
            where p.account_id = a.id and e.payment_method <> 'credit_card'
            union all
            select i.id, i.source, i.notes, i.actual_amount, i.actual_date, true, false, i.added_by_name,
              v_share.user_id <> v_me and i.added_by is not distinct from v_me and i.recurring_rule_id is null and i.investment_id is null, case when i.added_by = v_me then i.id end
            from public.income_entries i where i.account_id = a.id and i.status = 'received'
            union all
            select p.id, case when k.name is null then 'Other payment' else k.name || ' bill' end, null, p.amount, p.payment_date, false, k.name is not null, null, false, null
            from public.card_statement_payments p
            join public.card_statements s on s.id = p.statement_id
            left join lateral (select c.name from public.credit_cards c join public.family_shares f on f.card_id = c.id
              where c.id = s.card_id and public.family_covers(f.from_month, f.to_month, p.payment_date)) k on true
            where p.account_id = a.id
            union all
            select p.id, case when k.name is null then 'Other payment' else k.name || ' EMI' end, null, p.amount, p.payment_date, false, false, null, false, null
            from public.loan_installment_payments p
            left join lateral (select l.name from public.loans l join public.family_shares f on f.loan_id = l.id
              where l.id = p.loan_id and public.family_covers(f.from_month, f.to_month, p.payment_date)) k on true
            where p.account_id = a.id
            union all
            select r.id, 'Other payment', null, r.amount_lent, r.date_lent, false, false, null, false, null from public.receivables r where r.account_id = a.id
            union all
            select r.id, 'Other money in', null, r.amount, r.payment_date, true, false, null, false, null from public.receivable_repayments r where r.account_id = a.id
          ) x where x.day between v_start and v_end
        ), '[]'::jsonb))
      into v_item from public.financial_accounts a where a.id = v_share.account_id;

    elsif v_share.card_id is not null then
      select * into v_card from public.credit_cards where id = v_share.card_id;
      -- The bill date behind the bill due this month.
      v_bill := public.month_day(case when coalesce(v_card.due_day, 1) <= coalesce(v_card.billing_day, 1) then (v_start - interval '1 month')::date else v_start end, v_card.billing_day);
      v_item := jsonb_build_object('kind', 'card', 'name', v_card.name, 'open', v_card.enabled,
        'balance', case when v_balance then public.money_text(public.family_card_owed(v_card.id, v_as_of)) end,
        'dueDate', public.month_day(v_start, v_card.due_day),
        -- This bill can hold purchases from before the shared months, so its amount stays hidden.
        'billHidden', public.family_bill_reaches_back(v_share.from_month, v_bill, v_card.billing_day) or exists (
          select 1 from public.expenses e where e.card_id = v_card.id and e.payment_method = 'credit_card' and coalesce(e.due_date, e.billing_date) between v_start and v_end
            and not public.family_covers(v_share.from_month, v_share.to_month, coalesce(e.purchase_date, e.billing_date))),
        'purchases', coalesce((
          select jsonb_agg(jsonb_build_object('id', e.id, 'type', e.name, 'note', coalesce(e.notes, ''), 'amount', public.money_text(e.amount),
            'purchaseDate', coalesce(e.purchase_date, e.billing_date), 'billingDate', e.billing_date, 'dueDate', coalesce(e.due_date, e.billing_date), 'waiting', e.to_confirm,
            'addedBy', coalesce(e.added_by_name, ''), 'removable', v_share.user_id <> v_me and e.added_by is not distinct from v_me and e.recurring_rule_id is null) order by coalesce(e.purchase_date, e.billing_date) desc, e.id)
          from public.expenses e
          where e.card_id = v_card.id and e.payment_method = 'credit_card' and public.family_covers(v_share.from_month, v_share.to_month, coalesce(e.purchase_date, e.billing_date))
        ), '[]'::jsonb),
        'payments', coalesce((
          select jsonb_agg(jsonb_build_object('amount', public.money_text(p.amount), 'on', p.payment_date))
          from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id
          where s.card_id = v_card.id and public.family_covers(v_share.from_month, v_share.to_month, p.payment_date)
        ), '[]'::jsonb),
        'statements', coalesce((
          select jsonb_agg(jsonb_build_object('id', u.id, 'month', u.month, 'statementDate', u.statement_date, 'dueDate', u.due_date, 'amountDue', public.money_text(u.amount_due)))
          from public.statement_uploads u
          where u.card_id = v_card.id and public.family_covers(v_share.from_month, v_share.to_month, u.statement_date)
            and public.family_covers(v_share.from_month, v_share.to_month, u.due_date)
            and not public.family_bill_reaches_back(v_share.from_month, u.statement_date, v_card.billing_day)
        ), '[]'::jsonb));

    elsif v_share.loan_id is not null then
      select jsonb_build_object('kind', 'loan', 'name', l.name, 'open', l.status = 'active',
        'balance', case when v_balance then public.money_text(public.family_loan_left(l.id, v_as_of)) end,
        'dues', coalesce((
          select jsonb_agg(jsonb_build_object('id', i.id, 'dueDate', i.due_date, 'amount', public.money_text(i.emi_amount), 'paid', public.money_text(coalesce((
              select sum(p.amount) from public.loan_installment_payments p where p.installment_id = i.id and public.family_covers(v_share.from_month, v_share.to_month, p.payment_date)
            ), 0)),
            -- A closed loan owes nothing, and a loan statement settles the months before the EMI it asks for.
            'settled', l.status <> 'active' or (l.statement_due is not null and i.due_date < date_trunc('month', l.statement_due))) order by i.due_date)
          from public.loan_installments i where i.loan_id = l.id and i.status <> 'foreclosed' and i.due_date between v_start and v_end
        ), '[]'::jsonb),
        'payments', coalesce((
          select jsonb_agg(jsonb_build_object('id', p.id, 'amount', public.money_text(p.amount), 'on', p.payment_date) order by p.payment_date desc)
          from public.loan_installment_payments p where p.loan_id = l.id and p.payment_date between v_start and v_end
        ), '[]'::jsonb))
      into v_item from public.loans l where l.id = v_share.loan_id;

    elsif v_share.pot_id is not null then
      select jsonb_build_object('kind', 'pot', 'name', p.name, 'icon', p.icon, 'open', true, 'target', public.money_text(p.target), 'targetDate', p.target_date,
        -- A pot only tracks a goal, so it has progress and no payments. Investments are valued as of today, so an earlier month has no figure.
        'balance', case when v_balance and v_as_of = v_today then public.money_text(public.family_pot_saved(p.id)) end)
      into v_item from public.savings_pots p where p.id = v_share.pot_id and p.status <> 'closed';

    else
      select jsonb_build_object('kind', 'bill', 'name', coalesce(nullif(trim(r.notes), ''), r.name), 'type', r.name, 'open', r.enabled, 'balance', null,
        'dues', coalesce((
          select jsonb_agg(jsonb_build_object('id', e.id, 'dueDate', d.day, 'amount', public.money_text(e.amount), 'paid', public.money_text(coalesce((
              select sum(p.amount) from public.expense_payments p where p.expense_id = e.id and public.family_covers(v_share.from_month, v_share.to_month, p.payment_date)
            ), 0)),
            -- Once confirmed, a bill charged to a card needs no payment of its own.
            'settled', e.payment_method = 'credit_card' and not e.to_confirm) order by d.day)
          from public.expenses e cross join lateral (select case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else coalesce(e.due_date, e.billing_date) end as day) d
          where e.recurring_rule_id = r.id and d.day between v_start and v_end
        ), '[]'::jsonb),
        'payments', coalesce((
          select jsonb_agg(jsonb_build_object('id', x.id, 'amount', public.money_text(x.amount), 'on', x.day) order by x.day desc)
          from (
            select p.id, p.amount, p.payment_date as day from public.expense_payments p join public.expenses e on e.id = p.expense_id where e.recurring_rule_id = r.id
            union all
            select e.id, e.amount, coalesce(e.purchase_date, e.billing_date) from public.expenses e where e.recurring_rule_id = r.id and e.payment_method = 'credit_card' and not e.to_confirm
          ) x where x.day between v_start and v_end
        ), '[]'::jsonb))
      into v_item from public.recurring_rules r where r.id = v_share.rule_id and r.kind = 'expense' and r.investment_id is null;
    end if;

    if v_item is not null then
      v_items := v_items || jsonb_build_array(v_item || jsonb_build_object(
        'share', v_share.id, 'mine', v_share.user_id = v_me, 'balanceOn', v_as_of,
        'canAdd', v_share.user_id <> v_me and v_share.access = 'add',
        'addFrom', v_share.from_month, 'addTo', least(v_today, (v_share.to_month + interval '1 month - 1 day')::date),
        'fromPartner', coalesce((
          select jsonb_agg(jsonb_build_object('id', f.id, 'amount', public.money_text(f.amount), 'on', f.paid_on, 'note', coalesce(f.notes, '')) order by f.paid_on desc, f.id)
          from public.family_payments f
          where f.owner_id = v_share.user_id and f.user_id = case when v_share.user_id = v_me then v_partner else v_me end
            and coalesce(f.loan_id, f.pot_id, f.rule_id) = coalesce(v_share.loan_id, v_share.pot_id, v_share.rule_id) and f.paid_on between v_start and v_end
        ), '[]'::jsonb)));
    end if;
  end loop;
  return jsonb_build_object('items', v_items);
end;
$fn$;

-- ---------------------------------------------------------------- Adding to an item the other person shares

-- On an account or a card this adds an entry to its owner's ledger. On a loan or bill it only notes who paid, and on a
-- pot it only counts towards the goal.
create or replace function public.add_family_entry(p_share uuid, p_income boolean, p_type text, p_note text, p_amount numeric, p_on date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_share public.family_shares%rowtype;
  v_account public.financial_accounts%rowtype;
  v_card public.credit_cards%rowtype;
  v_type text := trim(coalesce(p_type, ''));
  v_note text := nullif(left(trim(coalesce(p_note, '')), 200), '');
  v_amount numeric(14,2);
  v_name text;
  v_category uuid;
  v_id uuid;
  v_bill date;
  v_due date;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  -- Locked, so that access taken away at the same moment is taken away.
  select * into v_share from public.family_shares where id = p_share and user_id = public.family_partner(v_me) and access = 'add' for update;
  if not found then
    raise exception 'You can no longer add to this';
  end if;
  if p_amount is null or p_amount < 0.01 or p_amount >= 1000000000000 then
    raise exception 'Payment must be positive';
  end if;
  v_amount := round(p_amount, 2);
  if p_on is null or p_on > public.family_today() then
    raise exception 'Choose a date up to today';
  end if;
  if not public.family_covers(v_share.from_month, v_share.to_month, p_on) then
    raise exception 'That date is outside the months shared with you';
  end if;

  if v_share.account_id is null and v_share.card_id is null then
    insert into public.family_payments (user_id, owner_id, loan_id, pot_id, rule_id, amount, paid_on, notes)
    values (v_me, v_share.user_id, v_share.loan_id, v_share.pot_id, v_share.rule_id, v_amount, p_on, v_note);
    return;
  end if;

  if char_length(v_type) not between 1 and 60 then
    raise exception 'Enter what this is for';
  end if;
  select coalesce(nullif(trim(display_name), ''), username) into v_name from public.profiles where id = v_me;

  if v_share.card_id is not null then
    select * into v_card from public.credit_cards where id = v_share.card_id and enabled;
    if not found then
      raise exception 'You can no longer add to this';
    end if;
    select d.bill_date, d.due_date into v_bill, v_due from public.card_bill_dates(p_on, v_card.billing_day, v_card.due_day) d;
    insert into public.expenses (user_id, card_id, name, amount, payment_method, purchase_date, billing_date, due_date, notes, added_by, added_by_name)
    values (v_share.user_id, v_card.id, v_type, v_amount, 'credit_card', p_on, v_bill, v_due, v_note, v_me, v_name);
    return;
  end if;

  select * into v_account from public.financial_accounts where id = v_share.account_id and enabled;
  if not found then
    raise exception 'You can no longer add to this';
  end if;
  select c.id into v_category from public.categories c
  where c.user_id = v_share.user_id and c.kind = case when p_income then 'income' else 'expense' end and lower(trim(c.name)) = lower(v_type) limit 1;
  if p_income then
    insert into public.income_entries (user_id, category_id, account_id, source, description, expected_amount, actual_amount, expected_date, actual_date, status, notes, added_by, added_by_name)
    values (v_share.user_id, v_category, v_account.id, v_type, v_note, v_amount, v_amount, p_on, p_on, 'received', v_note, v_me, v_name);
  else
    insert into public.expenses (user_id, category_id, account_id, name, amount, payment_method, billing_date, due_date, notes, added_by, added_by_name)
    values (v_share.user_id, v_category, v_account.id, v_type, v_amount, v_account.kind, p_on, p_on, v_note, v_me, v_name)
    returning id into v_id;
    insert into public.expense_payments (user_id, expense_id, account_id, amount, payment_date)
    values (v_share.user_id, v_id, v_account.id, v_amount, p_on);
  end if;
end;
$fn$;

-- Takes back something the caller added themselves, while they can still add to that item. The owner of a loan, pot or
-- bill can also remove what was noted on it.
create or replace function public.remove_family_entry(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid := public.family_partner(auth.uid());
  v_gone integer;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  delete from public.family_payments f
  where f.id = p_id and ((f.owner_id = v_me and f.user_id = v_partner) or (f.user_id = v_me and exists (
    select 1 from public.family_shares s where s.user_id = f.owner_id and s.user_id = v_partner and s.access = 'add'
      and coalesce(s.loan_id, s.pot_id, s.rule_id) = coalesce(f.loan_id, f.pot_id, f.rule_id) and public.family_covers(s.from_month, s.to_month, f.paid_on))));
  get diagnostics v_gone = row_count;
  if v_gone > 0 then return; end if;

  delete from public.expenses e
  where e.id = p_id and e.added_by = v_me and e.user_id = v_partner and e.recurring_rule_id is null and e.investment_id is null and exists (
    select 1 from public.family_shares s where s.user_id = v_partner and s.access = 'add' and (s.account_id = e.account_id or s.card_id = e.card_id)
      and public.family_covers(s.from_month, s.to_month, coalesce(e.purchase_date, e.billing_date)));
  get diagnostics v_gone = row_count;
  if v_gone > 0 then return; end if;

  delete from public.income_entries i
  where i.id = p_id and i.added_by = v_me and i.user_id = v_partner and i.recurring_rule_id is null and i.investment_id is null and exists (
    select 1 from public.family_shares s where s.user_id = v_partner and s.access = 'add' and s.account_id = i.account_id
      and public.family_covers(s.from_month, s.to_month, coalesce(i.actual_date, i.expected_date)));
  get diagnostics v_gone = row_count;
  if v_gone = 0 then
    raise exception 'You can no longer remove this';
  end if;
end;
$fn$;

-- ---------------------------------------------------------------- Who may call what

revoke all on function public.family_today(), public.family_covers(date, date, date), public.family_partner(uuid), public.family_bill_reaches_back(date, date, integer),
  public.family_account_balance(uuid, date), public.family_card_owed(uuid, date), public.family_loan_left(uuid, date), public.family_pot_saved(uuid) from public, anon, authenticated;
revoke all on function public.family_status(), public.invite_family(text), public.cancel_family_invite(uuid), public.answer_family_invite(uuid, boolean), public.stop_family(),
  public.family_view(date), public.add_family_entry(uuid, boolean, text, text, numeric, date), public.remove_family_entry(uuid) from public, anon;
grant execute on function public.family_status(), public.invite_family(text), public.cancel_family_invite(uuid), public.answer_family_invite(uuid, boolean), public.stop_family(),
  public.family_view(date), public.add_family_entry(uuid, boolean, text, text, numeric, date), public.remove_family_entry(uuid) to authenticated;

notify pgrst, 'reload schema';
