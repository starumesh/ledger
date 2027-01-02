-- Joint accounts: one account that two people use. Each entry stays in the ledger of whoever added it, and the balance counts both.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless. Nothing changes for an account until its owner invites someone and they accept.

do $$
begin
  if to_regprocedure('public.category_limit_status(date, text[], uuid)') is null then
    raise exception using message = 'Run this file before this one: 20270120090000_category_spending.sql';
  end if;
  if to_regprocedure('public.ledger_backup()') is null then
    raise exception using message = 'Run this file before this one: 20270118090000_backup.sql';
  end if;
end $$;

-- Who can use each account: its owner, and the person it is shared with. There is no access to this table.
create table if not exists public.account_members (
  account_id uuid not null references public.financial_accounts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- Null for the owner. The other person sees entries from this month on, and one amount for everything before it.
  from_month date check (extract(day from from_month) = 1),
  joined_at timestamptz not null default now(),
  primary key (account_id, user_id)
);
create unique index if not exists account_members_owner_idx on public.account_members (account_id) where from_month is null;
-- Two people only.
create unique index if not exists account_members_partner_idx on public.account_members (account_id) where from_month is not null;
create index if not exists account_members_user_idx on public.account_members (user_id);

create or replace function public.add_account_owner()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  insert into public.account_members (account_id, user_id) values (new.id, new.user_id) on conflict do nothing;
  return null;
end;
$fn$;
-- Named to run before the trigger that shares a new account in Family.
drop trigger if exists accounts_a_owner on public.financial_accounts;
create trigger accounts_a_owner after insert on public.financial_accounts
for each row execute function public.add_account_owner();
insert into public.account_members (account_id, user_id) select id, user_id from public.financial_accounts on conflict do nothing;

-- The joint account that a closed one was made from, for the person who left it. Their own entries moved here.
alter table public.financial_accounts add column if not exists joint_from uuid;

-- Entries name a member of the account, where they used to name its owner.
do $$
declare
  v record;
begin
  for v in select * from (values
    ('recurring_rules', 'recurring_account_user_fk', 'account_id'),
    ('expenses', 'expenses_account_user_fk', 'account_id'),
    ('expense_payments', 'expense_payments_account_user_fk', 'account_id'),
    ('income_entries', 'income_account_user_fk', 'account_id'),
    ('loan_installment_payments', 'loan_payments_account_user_fk', 'account_id'),
    ('receivables', 'receivables_account_user_fk', 'account_id'),
    ('receivable_repayments', 'repayment_account_user_fk', 'account_id'),
    ('card_statement_payments', 'card_pay_account_user_fk', 'account_id'),
    ('account_transfers', 'account_transfers_from_fk', 'from_account_id'),
    ('account_transfers', 'account_transfers_to_fk', 'to_account_id')
  ) as f (tab, name, col) loop
    if exists (select 1 from pg_constraint where conname = v.name and conrelid = ('public.' || v.tab)::regclass and confrelid <> 'public.account_members'::regclass) then
      execute format('alter table public.%I drop constraint %I', v.tab, v.name);
      execute format('alter table public.%I add constraint %I foreign key (%I, user_id) references public.account_members (account_id, user_id)', v.tab, v.name, v.col);
    end if;
  end loop;
end $$;

-- What someone who no longer shares an account moved on it, as one amount in and one out for each month.
create table if not exists public.joint_past (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  account_id uuid not null,
  name text,
  kind text not null check (kind in ('received', 'spent')),
  amount numeric(14,2) not null check (amount > 0),
  day date not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, user_id) references public.financial_accounts (id, user_id) on delete cascade
);
create index if not exists joint_past_account_idx on public.joint_past (account_id, day);
create index if not exists joint_past_user_idx on public.joint_past (user_id);
drop trigger if exists joint_past_user on public.joint_past;
create trigger joint_past_user before insert on public.joint_past
for each row execute function public.set_user_id();

-- Invites to one account. There is no access to this table, because a row says whether the invited username exists.
create table if not exists public.joint_invites (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.financial_accounts (id) on delete cascade,
  inviter_id uuid not null references public.profiles (id) on delete cascade,
  -- Null when nobody has the username. The inviter is never told.
  invitee_id uuid references public.profiles (id) on delete cascade,
  username text not null,
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  declined_at timestamptz,
  ended_at timestamptz,
  check (inviter_id is distinct from invitee_id)
);
create index if not exists joint_invites_inviter_idx on public.joint_invites (inviter_id, created_at);
create index if not exists joint_invites_invitee_idx on public.joint_invites (invitee_id) where ended_at is null;
create index if not exists joint_invites_account_idx on public.joint_invites (account_id);

-- What the other person did on a joint account, for the bell.
create table if not exists public.joint_notes (
  id uuid primary key default gen_random_uuid(),
  -- Who is told, and who did it.
  user_id uuid not null references public.profiles (id) on delete cascade,
  actor_id uuid not null references public.profiles (id) on delete cascade,
  account_id uuid references public.financial_accounts (id) on delete cascade,
  account_name text not null,
  entry_id uuid,
  action text not null check (action in ('added', 'changed', 'deleted', 'joined', 'stopped')),
  kind text,
  -- Null for a private entry.
  name text,
  amount numeric(14,2),
  was numeric(14,2),
  private boolean not null default false,
  day date,
  at timestamptz not null default now(),
  seen_at timestamptz
);
create index if not exists joint_notes_user_idx on public.joint_notes (user_id, at);
create index if not exists joint_notes_entry_idx on public.joint_notes (entry_id);
create index if not exists joint_notes_account_idx on public.joint_notes (account_id);
create index if not exists joint_notes_actor_idx on public.joint_notes (actor_id);

do $$
declare
  v_table text;
begin
  foreach v_table in array array['account_members', 'joint_past', 'joint_invites', 'joint_notes'] loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('alter table public.%I force row level security', v_table);
    execute format('revoke all on public.%I from public, anon, authenticated', v_table);
    execute format('drop policy if exists approved_accounts_only on public.%I', v_table);
    execute format('create policy approved_accounts_only on public.%I as restrictive for all to authenticated using ((select public.account_approved())) with check ((select public.account_approved()))', v_table);
  end loop;
end $$;
-- A backup holds these amounts, so their owner can read them and add them back.
drop policy if exists joint_past_own on public.joint_past;
create policy joint_past_own on public.joint_past for all to authenticated
using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert on public.joint_past to authenticated;

-- What one person moved on one account.
create or replace function public.account_user_moves(p_account uuid, p_user uuid)
returns table (entry_id uuid, kind text, amount numeric, day date)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select p.id, 'spent', p.amount, p.payment_date from public.expense_payments p join public.expenses e on e.id = p.expense_id
    where p.account_id = p_account and p.user_id = p_user and e.payment_method <> 'credit_card'
  union all select p.id, 'spent', p.amount, p.payment_date from public.card_statement_payments p where p.account_id = p_account and p.user_id = p_user
  union all select p.id, 'spent', p.amount, p.payment_date from public.loan_installment_payments p where p.account_id = p_account and p.user_id = p_user
  union all select r.id, 'lent', r.amount_lent, r.date_lent from public.receivables r where r.account_id = p_account and r.user_id = p_user
  union all select i.id, 'received', i.actual_amount, i.actual_date from public.income_entries i where i.account_id = p_account and i.user_id = p_user and i.status = 'received'
  union all select r.id, 'received', r.amount, r.payment_date from public.receivable_repayments r where r.account_id = p_account and r.user_id = p_user
  union all select t.id, 'moved-out', t.amount, t.moved_on from public.account_transfers t where t.from_account_id = p_account and t.user_id = p_user
  union all select t.id, 'moved-in', t.amount, t.moved_on from public.account_transfers t where t.to_account_id = p_account and t.user_id = p_user;
$fn$;

-- The balance of an account on a day, whoever added its entries.
create or replace function public.family_account_balance(p_account uuid, p_as_of date)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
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
    union all select -t.amount, t.moved_on from public.account_transfers t where t.from_account_id = p_account
    union all select t.amount, t.moved_on from public.account_transfers t where t.to_account_id = p_account
    union all select case when h.kind = 'received' then h.amount else -h.amount end, h.day from public.joint_past h where h.account_id = p_account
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

-- The accounts the caller can use. Someone who joined one sees what it held before their first month as its opening balance.
create or replace function public.my_accounts()
returns table (id uuid, user_id uuid, name text, kind text, opening_balance numeric, opening_on date, enabled boolean, last_four text, overdraft_limit numeric,
  joint_from uuid, partner uuid, partner_name text, joint_since date)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select a.id, a.user_id, a.name, a.kind,
    case when m.from_month > a.opening_on then public.family_account_balance(a.id, m.from_month - 1) else a.opening_balance end,
    greatest(a.opening_on, m.from_month), a.enabled, a.last_four, a.overdraft_limit, a.joint_from,
    o.user_id, coalesce(nullif(trim(p.display_name), ''), p.username), coalesce(m.from_month, o.from_month)
  from public.account_members m
  join public.financial_accounts a on a.id = m.account_id
  left join public.account_members o on o.account_id = m.account_id and o.user_id <> m.user_id
  left join public.profiles p on p.id = o.user_id
  where m.user_id = auth.uid() and public.account_approved();
$fn$;

-- What an account's bank statements show beyond everyone's entries, on the last day of each month.
create or replace function public.account_gaps(p_account uuid)
returns table (kind text, amount numeric, month_end date)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with moves as (
    select x.kind, x.amount, x.day from public.account_members m cross join lateral public.account_user_moves(p_account, m.user_id) x where m.account_id = p_account
    union all select p.kind, p.amount, p.day from public.joint_past p where p.account_id = p_account
  ), found as (
    select d.last_day,
      u.spent - coalesce(sum(m.amount) filter (where m.kind in ('spent', 'lent', 'moved-out')), 0) as spent,
      u.received - coalesce(sum(m.amount) filter (where m.kind in ('received', 'moved-in')), 0) as received
    from public.statement_uploads u
    join public.financial_accounts a on a.id = u.account_id
    cross join lateral (select (u.month + interval '1 month - 1 day')::date as last_day) d
    left join moves m on m.day between greatest(u.month, a.opening_on) and d.last_day
    where u.account_id = p_account
    group by u.id, u.spent, u.received, d.last_day
  )
  select 'spent', f.spent, f.last_day from found f where f.spent > 0
  union all select 'received', f.received, f.last_day from found f where f.received > 0;
$fn$;

-- What the caller's joint accounts moved other than by the caller: the other person's entries, what someone who left had
-- moved, and for someone who joined, what the owner's bank statements show beyond the entries.
create or replace function public.joint_moves()
returns table (account_id uuid, entry_id uuid, kind text, amount numeric, day date, statement boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with mine as (
    select m.account_id, m.from_month, o.user_id as partner
    from public.account_members m left join public.account_members o on o.account_id = m.account_id and o.user_id <> m.user_id
    where m.user_id = auth.uid() and public.account_approved()
  )
  select j.account_id, x.entry_id, x.kind, x.amount, x.day, false
  from mine j cross join lateral public.account_user_moves(j.account_id, j.partner) x
  where j.partner is not null and (j.from_month is null or x.day >= j.from_month)
  union all
  select j.account_id, null, p.kind, p.amount, p.day, false
  from mine j join public.joint_past p on p.account_id = j.account_id
  where j.from_month is null or p.day >= j.from_month
  union all
  select j.account_id, null, g.kind, g.amount, g.month_end, true
  from mine j cross join lateral public.account_gaps(j.account_id) g
  where g.month_end >= j.from_month;
$fn$;

-- What the other person's entries on joint accounts add to a projected closing: money already moved, and their bills and
-- expected income set to those accounts. Null without a joint account.
create or replace function public.joint_outlook(p_start date, p_end date)
returns table (moved numeric, pending_out numeric, pending_in numeric, statement_out numeric, statement_in numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with open as (
    select a.id, a.partner, a.opening_on, a.joint_since from public.my_accounts() a where a.enabled and (a.partner is not null or exists (select 1 from public.joint_past p where p.account_id = a.id))
  ), moves as (
    select m.statement, case when m.kind in ('received', 'moved-in') then m.amount else -m.amount end as amount
    from public.joint_moves() m join open a on a.id = m.account_id
    where m.day between greatest(p_start, a.opening_on) and p_end
  )
  select coalesce((select sum(m.amount) from moves m where not m.statement), 0),
    coalesce((
      select sum(greatest(e.amount - coalesce((select sum(p.amount) from public.expense_payments p where p.expense_id = e.id and p.payment_date <= p_end), 0), 0))
      from open a join public.expenses e on e.user_id = a.partner and e.account_id = a.id
      where e.payment_method <> 'credit_card' and coalesce(e.due_date, e.billing_date) between greatest(p_start, a.joint_since) and p_end
    ), 0),
    coalesce((
      select sum(i.expected_amount)
      from open a join public.income_entries i on i.user_id = a.partner and i.account_id = a.id
      where i.expected_date between greatest(p_start, a.joint_since) and p_end and not (i.status = 'received' and i.actual_date <= p_end)
    ), 0),
    coalesce((select -sum(m.amount) from moves m where m.statement and m.amount < 0), 0),
    coalesce((select sum(m.amount) from moves m where m.statement and m.amount > 0), 0)
  where exists (select 1 from open);
$fn$;

-- Half of what the joint accounts hold on a day, which is the other person's share of them in net worth.
create or replace function public.joint_half(p_day date)
returns numeric
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select coalesce(round(sum(public.family_account_balance(a.id, p_day)) / 2, 2), 0)
  from public.my_accounts() a where a.enabled and a.partner is not null and p_day >= a.joint_since;
$fn$;

-- Everything on a joint account in a month, by both people, newest first. Only its owner sees what a private entry was for.
create or replace function public.joint_entries(p_account uuid, p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_from date;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  select coalesce(m.from_month, '-infinity') into v_from from public.account_members m where m.account_id = p_account and m.user_id = v_me;
  if not found then
    raise exception 'You can no longer open this account';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'mine', r.user_id = v_me, 'by', case when r.user_id is null then r.by_name else coalesce(nullif(trim(p.display_name), ''), p.username) end, 'kind', r.kind,
      'name', case when r.private and r.user_id <> v_me then '' else coalesce(r.name, '') end,
      'note', case when r.private and r.user_id <> v_me then '' else coalesce(r.note, '') end,
      'amount', public.money_text(r.amount), 'on', r.day, 'income', r.income, 'waiting', r.waiting, 'private', coalesce(r.private, false)
    ) order by r.day desc, r.at desc, r.id)
    from (
      select p.id, p.user_id, null::text as by_name, 'spent' as kind, e.name, e.notes as note, p.amount, p.payment_date as day, false as income, false as waiting, e.family_private as private, p.created_at as at
      from public.expense_payments p join public.expenses e on e.id = p.expense_id where p.account_id = p_account and e.payment_method <> 'credit_card'
      union all
      -- What is left of a bill set to this account.
      select e.id, e.user_id, null, 'bill', e.name, e.notes, e.amount - t.paid, coalesce(e.due_date, e.billing_date), false, true, e.family_private, e.created_at
      from public.expenses e cross join lateral (select coalesce(sum(p.amount), 0) as paid from public.expense_payments p where p.expense_id = e.id) t
      where e.account_id = p_account and e.payment_method <> 'credit_card' and e.amount > t.paid
      union all
      select i.id, i.user_id, null, case when i.status = 'received' then 'received' else 'expected' end, i.source, i.notes, case when i.status = 'received' then i.actual_amount else i.expected_amount end,
        case when i.status = 'received' then i.actual_date else i.expected_date end, true, i.status <> 'received', i.family_private, i.created_at
      from public.income_entries i where i.account_id = p_account
      union all
      -- Whose card, loan or person it was for stays with the one who paid.
      select p.id, p.user_id, null, 'card-bill', case when p.user_id = v_me then c.name end, null, p.amount, p.payment_date, false, false, p.family_private, p.created_at
      from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id join public.credit_cards c on c.id = s.card_id where p.account_id = p_account
      union all
      select p.id, p.user_id, null, 'emi', case when p.user_id = v_me then l.name end, null, p.amount, p.payment_date, false, false, l.family_private, p.created_at
      from public.loan_installment_payments p join public.loans l on l.id = p.loan_id where p.account_id = p_account
      union all
      select r.id, r.user_id, null, 'lent', case when r.user_id = v_me then r.person_name end, case when r.user_id = v_me then r.notes end, r.amount_lent, r.date_lent, false, false, r.family_private, r.created_at
      from public.receivables r where r.account_id = p_account
      union all
      select r.id, r.user_id, null, 'repaid', case when r.user_id = v_me then v.person_name end, case when r.user_id = v_me then r.notes end, r.amount, r.payment_date, true, false, v.family_private, r.created_at
      from public.receivable_repayments r join public.receivables v on v.id = r.receivable_id where r.account_id = p_account
      union all
      select t.id, t.user_id, null, case when t.to_account_id = p_account then 'moved-in' else 'moved-out' end, null, t.notes, t.amount, t.moved_on, t.to_account_id = p_account, false, t.family_private, t.created_at
      from public.account_transfers t where p_account in (t.from_account_id, t.to_account_id)
      union all
      select h.id, null, h.name, 'past', null, null, h.amount, h.day, h.kind = 'received', false, false, h.created_at from public.joint_past h where h.account_id = p_account
      union all
      select md5(p_account::text || g.kind || g.month_end::text)::uuid, null, null, 'statement', null, null, g.amount, g.month_end, g.kind = 'received', false, false, g.month_end::timestamptz from public.account_gaps(p_account) g
    ) r left join public.profiles p on p.id = r.user_id
    where r.day between greatest(v_start, v_from) and v_end
  ), '[]'::jsonb);
end;
$fn$;

-- An entry of the other person on a joint account for the same amount, on the same day or the one before or after.
create or replace function public.joint_same_entry(p_account uuid, p_amount numeric, p_on date, p_income boolean)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select jsonb_build_object('by', a.partner_name, 'amount', public.money_text(m.amount), 'on', m.day)
  from public.my_accounts() a cross join lateral public.account_user_moves(a.id, a.partner) m
  where a.id = p_account and a.partner is not null and m.amount = p_amount and m.day between p_on - 1 and p_on + 1 and m.day >= a.joint_since
    and (m.kind in ('received', 'moved-in')) = coalesce(p_income, false)
  order by abs(m.day - p_on), m.entry_id limit 1;
$fn$;

-- The bell. A note is one thing the other person did. Until it has been seen, later changes to the same entry are folded into it.
create or replace function public.joint_tell(p_account uuid, p_actor uuid, p_entry uuid, p_old jsonb, p_new jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_to uuid;
  v_from date;
  v_name text;
  v_note public.joint_notes%rowtype;
  v_now jsonb;
begin
  select m.user_id, m.from_month, a.name into v_to, v_from, v_name
  from public.account_members m join public.financial_accounts a on a.id = m.account_id
  where m.account_id = p_account and m.user_id <> p_actor and exists (select 1 from public.account_members o where o.account_id = p_account and o.user_id = p_actor);
  -- Nobody is told about what they did themselves.
  if v_to is null or v_to is not distinct from auth.uid() then
    return;
  end if;
  if (p_old ->> 'day')::date < v_from then p_old := null; end if;
  if (p_new ->> 'day')::date < v_from then p_new := null; end if;
  if coalesce((p_new ->> 'private')::boolean, false) then
    update public.joint_notes set name = null, private = true where entry_id = p_entry and not private;
  end if;
  if (p_old is null and p_new is null) or (p_old is not null and p_new is not null
    and p_old - 'private' - 'name' = p_new - 'private' - 'name' and (p_old ->> 'name' = p_new ->> 'name' or p_old ->> 'name' is null or p_new ->> 'name' is null)) then
    return;
  end if;
  v_now := coalesce(p_new, p_old);
  delete from public.joint_notes where user_id = v_to and at < now() - interval '60 days';
  select * into v_note from public.joint_notes where user_id = v_to and account_id = p_account and entry_id = p_entry and seen_at is null order by at desc limit 1 for update;
  if found and v_note.action = 'added' and p_new is null then
    delete from public.joint_notes where id = v_note.id;
  elsif found then
    update public.joint_notes set at = now(), action = case when p_new is null then 'deleted' when v_note.action = 'added' then 'added' else 'changed' end,
      kind = v_now ->> 'kind', name = v_now ->> 'name', amount = (v_now ->> 'amount')::numeric, private = coalesce((v_now ->> 'private')::boolean, false), day = (v_now ->> 'day')::date
    where id = v_note.id;
  else
    insert into public.joint_notes (user_id, actor_id, account_id, account_name, entry_id, action, kind, name, amount, was, private, day)
    values (v_to, p_actor, p_account, v_name, p_entry, case when p_new is null then 'deleted' when p_old is null then 'added' else 'changed' end,
      v_now ->> 'kind', v_now ->> 'name', (v_now ->> 'amount')::numeric, case when p_new is not null and p_old ->> 'amount' <> p_new ->> 'amount' then (p_old ->> 'amount')::numeric end,
      coalesce((v_now ->> 'private')::boolean, false), (v_now ->> 'day')::date);
  end if;
end;
$fn$;

-- What an entry says on each account it touches, as {"<account id>": {...}}. A repeating one says nothing until it is confirmed.
create or replace function public.joint_entry_state(p_table text, p_row jsonb, p_payments jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $fn$
declare
  v_private boolean := coalesce((p_row ->> 'family_private')::boolean, false);
  v_waits boolean := coalesce((p_row ->> 'to_confirm')::boolean, false) and p_row ->> 'recurring_rule_id' is not null;
  v_name text;
begin
  if p_row is null then
    return '{}';
  end if;
  if p_table = 'expenses' then
    if p_row ->> 'payment_method' = 'credit_card' then return '{}'; end if;
    v_name := case when not v_private then p_row ->> 'name' end;
    if p_payments <> '[]' then
      return (select jsonb_object_agg(t.account, jsonb_build_object('kind', 'spent', 'name', v_name, 'amount', t.amount, 'day', t.day, 'private', v_private))
        from (select p ->> 'account_id' as account, sum((p ->> 'amount')::numeric) as amount, max((p ->> 'payment_date')::date) as day from jsonb_array_elements(p_payments) p group by 1) t);
    end if;
    if p_row ->> 'account_id' is null or v_waits then return '{}'; end if;
    return jsonb_build_object(p_row ->> 'account_id', jsonb_build_object('kind', 'bill', 'name', v_name, 'amount', (p_row ->> 'amount')::numeric, 'day', coalesce(p_row ->> 'due_date', p_row ->> 'billing_date'), 'private', v_private));
  elsif p_table = 'income_entries' then
    if p_row ->> 'account_id' is null or (v_waits and p_row ->> 'status' <> 'received') then return '{}'; end if;
    return jsonb_build_object(p_row ->> 'account_id', jsonb_build_object('name', case when not v_private then p_row ->> 'source' end, 'private', v_private) || case when p_row ->> 'status' = 'received'
      then jsonb_build_object('kind', 'received', 'amount', (p_row ->> 'actual_amount')::numeric, 'day', p_row ->> 'actual_date')
      else jsonb_build_object('kind', 'expected', 'amount', (p_row ->> 'expected_amount')::numeric, 'day', p_row ->> 'expected_date') end);
  elsif p_table = 'account_transfers' then
    return jsonb_build_object(
      p_row ->> 'from_account_id', jsonb_build_object('kind', 'moved-out', 'name', null, 'amount', (p_row ->> 'amount')::numeric, 'day', p_row ->> 'moved_on', 'private', v_private),
      p_row ->> 'to_account_id', jsonb_build_object('kind', 'moved-in', 'name', null, 'amount', (p_row ->> 'amount')::numeric, 'day', p_row ->> 'moved_on', 'private', v_private));
  end if;
  return jsonb_build_object(p_row ->> 'account_id', jsonb_build_object(
    'kind', case p_table when 'card_statement_payments' then 'card-bill' when 'loan_installment_payments' then 'emi' when 'receivables' then 'lent' else 'repaid' end, 'name', null,
    'amount', (coalesce(p_row ->> 'amount', p_row ->> 'amount_lent'))::numeric, 'day', coalesce(p_row ->> 'payment_date', p_row ->> 'date_lent'), 'private', v_private));
end;
$fn$;

create or replace function public.note_joint_entry()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_table text := tg_table_name;
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_user uuid := (coalesce(v_new, v_old) ->> 'user_id')::uuid;
  v_entry uuid := (coalesce(v_new, v_old) ->> 'id')::uuid;
  v_before jsonb := '[]';
  v_after jsonb := '[]';
  v_account text;
begin
  if coalesce(current_setting('ledger.importing', true), '') = 'on' or coalesce(current_setting('ledger.joint_quiet', true), '') = 'on'
    or not exists (select 1 from public.account_members m join public.account_members o on o.account_id = m.account_id and o.user_id <> m.user_id where m.user_id = v_user) then
    return coalesce(new, old);
  end if;
  if v_table in ('expenses', 'expense_payments') then
    if v_table = 'expense_payments' then
      v_entry := (coalesce(v_new, v_old) ->> 'expense_id')::uuid;
    end if;
    select coalesce(jsonb_agg(to_jsonb(p)), '[]') into v_after from public.expense_payments p where p.expense_id = v_entry;
    v_before := v_after;
    if v_table = 'expense_payments' then
      select coalesce(jsonb_agg(p), '[]') into v_before from jsonb_array_elements(v_after) p where p ->> 'id' is distinct from v_new ->> 'id';
      if v_old is not null then v_before := v_before || v_old; end if;
      -- Gone with its expense, which has told of it already.
      select to_jsonb(e) into v_new from public.expenses e where e.id = v_entry;
      if v_new is null then return null; end if;
      v_old := v_new;
      v_table := 'expenses';
    end if;
  end if;
  v_old := public.joint_entry_state(v_table, v_old, v_before);
  v_new := public.joint_entry_state(v_table, v_new, v_after);
  for v_account in select jsonb_object_keys(v_old || v_new) loop
    perform public.joint_tell(v_account::uuid, v_user, v_entry, v_old -> v_account, v_new -> v_account);
  end loop;
  return coalesce(new, old);
end;
$fn$;
do $$
declare
  v_table text;
begin
  foreach v_table in array array['expenses', 'expense_payments', 'income_entries', 'card_statement_payments', 'loan_installment_payments', 'receivables', 'receivable_repayments', 'account_transfers'] loop
    execute format('drop trigger if exists joint_entry_noted on public.%I', v_table);
    execute format('create trigger joint_entry_noted after insert or update%s on public.%I for each row execute function public.note_joint_entry()', case when v_table <> 'expenses' then ' or delete' else '' end, v_table);
  end loop;
end $$;
-- Before, because its payments go with it.
drop trigger if exists joint_entry_going on public.expenses;
create trigger joint_entry_going before delete on public.expenses
for each row execute function public.note_joint_entry();

-- Invites. The same limits as an invite to Family, and never a word on whether a username exists.
create or replace function public.invite_joint(p_account uuid, p_username text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_name text := lower(trim(coalesce(p_username, '')));
  v_partner uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  perform 1 from public.profiles where id = v_me for update;
  if not exists (select 1 from public.financial_accounts where id = p_account and user_id = v_me and enabled) then
    raise exception 'Choose an open account of your own';
  end if;
  if exists (select 1 from public.account_members where account_id = p_account and user_id <> v_me) then
    raise exception 'This account is joint already';
  end if;
  if (select coalesce(sum(amount), 0) from public.pot_moves where account_id = p_account) > 0 then
    raise exception 'A savings pot holds money from this account';
  end if;
  if v_name !~ '^[a-z0-9_]{3,30}$' then
    raise exception 'Enter a valid username';
  end if;
  if exists (select 1 from public.profiles where id = v_me and lower(username) = v_name) then
    raise exception 'You cannot invite yourself';
  end if;
  v_partner := public.family_partner(v_me);
  if v_partner is not null and not exists (select 1 from public.profiles where id = v_partner and lower(username) = v_name) then
    raise exception 'Joint accounts are for your Family partner';
  end if;
  update public.joint_invites set ended_at = now()
  where inviter_id = v_me and accepted_at is null and ended_at is null and created_at <= now() - interval '30 days';
  if exists (select 1 from public.joint_invites where account_id = p_account and accepted_at is null and ended_at is null) then
    raise exception 'Cancel your earlier invite first';
  end if;
  if (select count(*) from public.joint_invites where inviter_id = v_me and created_at > now() - interval '1 day') >= 10 then
    raise exception 'Too many invites today';
  end if;
  insert into public.joint_invites (account_id, inviter_id, invitee_id, username)
  values (p_account, v_me, (select id from public.profiles where lower(username) = v_name), v_name);
end;
$fn$;

create or replace function public.cancel_joint_invite(p_invite uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  update public.joint_invites set ended_at = now() where id = p_invite and inviter_id = auth.uid() and accepted_at is null and ended_at is null;
end;
$fn$;

create or replace function public.answer_joint_invite(p_invite uuid, p_accept boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
  v_month date := date_trunc('month', public.family_today())::date;
  v_invite public.joint_invites%rowtype;
  v_account public.financial_accounts%rowtype;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  select * into v_invite from public.joint_invites where id = p_invite and invitee_id = v_me;
  -- Both people are locked in the same order, as for an invite to Family.
  perform 1 from public.profiles where id in (v_me, v_invite.inviter_id) order by id for update;
  perform 1 from public.joint_invites
  where id = p_invite and invitee_id = v_me and accepted_at is null and declined_at is null and ended_at is null and created_at > now() - interval '30 days'
  for update;
  if not found then
    raise exception 'This invite is no longer open';
  end if;
  if not coalesce(p_accept, false) then
    update public.joint_invites set declined_at = now() where id = p_invite;
    return;
  end if;
  select * into v_account from public.financial_accounts where id = v_invite.account_id and user_id = v_invite.inviter_id and enabled for update;
  if not found or not exists (select 1 from public.account_approvals where user_id = v_invite.inviter_id and approved)
    or exists (select 1 from public.account_members where account_id = v_invite.account_id and user_id <> v_invite.inviter_id)
    or (select coalesce(sum(amount), 0) from public.pot_moves where account_id = v_invite.account_id) > 0 then
    raise exception 'This invite is no longer open';
  end if;
  if coalesce(public.family_partner(v_me), v_invite.inviter_id) <> v_invite.inviter_id then
    raise exception 'You are already sharing with someone';
  end if;
  if coalesce(public.family_partner(v_invite.inviter_id), v_me) <> v_me then
    raise exception 'This invite is no longer open';
  end if;
  if public.family_partner(v_me) is null then
    -- It also links the two in Family, where they share this account and nothing else until they choose more.
    delete from public.family_shares where user_id in (v_me, v_invite.inviter_id);
    update public.family_links set ended_at = now() where (inviter_id in (v_me, v_invite.inviter_id)) and accepted_at is null and ended_at is null;
    insert into public.family_links (inviter_id, invitee_id, username, accepted_at, inviter_agreed_on, invitee_agreed_on,
      inviter_shares_all, invitee_shares_all, inviter_shares_plans, invitee_shares_plans, inviter_shares_pots, invitee_shares_pots, inviter_shares_bills, invitee_shares_bills)
    values (v_invite.inviter_id, v_me, v_invite.username, now(), v_month, v_month, false, false, false, false, false, false, false, false);
  end if;
  insert into public.account_members (account_id, user_id, from_month) values (v_invite.account_id, v_me, v_month);
  update public.joint_invites set accepted_at = now() where id = p_invite;
  -- An opening balance typed in for a month is for every account together, so it now takes in this one.
  update public.month_opening_balances o set opening_balance = o.opening_balance + coalesce(public.family_account_balance(v_invite.account_id, o.month_start - 1), 0)
  where o.user_id = v_me and o.month_start >= greatest(v_month, v_account.opening_on);
  insert into public.joint_notes (user_id, actor_id, account_id, account_name, action) values (v_invite.inviter_id, v_me, v_invite.account_id, v_account.name, 'joined');
end;
$fn$;

-- Ends one joint account. The owner keeps it, with the other person's entries as one amount in and one out for each month.
-- The other person keeps their own entries, on a closed account of their own.
create or replace function public.end_joint(p_account uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_account public.financial_accounts%rowtype;
  v_member public.account_members%rowtype;
  v_today date := public.family_today();
  v_quiet text := coalesce(current_setting('ledger.joint_quiet', true), '');
  v_new uuid;
  v_first date;
begin
  select * into v_account from public.financial_accounts where id = p_account for update;
  -- Waits for an entry being saved on it, and makes a later one fail instead of counting for nobody.
  select * into v_member from public.account_members where account_id = p_account and from_month is not null for update;
  if not found then
    return;
  end if;
  perform set_config('ledger.joint_quiet', 'on', true);
  update public.month_opening_balances o set opening_balance = o.opening_balance - coalesce(public.family_account_balance(p_account, o.month_start - 1), 0)
  where o.user_id = v_member.user_id and o.month_start >= greatest(v_member.from_month, v_account.opening_on) and v_account.enabled;

  insert into public.joint_past (user_id, account_id, name, kind, amount, day)
  select v_account.user_id, p_account, (select coalesce(nullif(trim(p.display_name), ''), p.username) from public.profiles p where p.id = v_member.user_id),
    case when m.kind in ('received', 'moved-in') then 'received' else 'spent' end, sum(m.amount), max(m.day)
  from public.account_user_moves(p_account, v_member.user_id) m
  where m.amount > 0 and m.day >= v_account.opening_on
  group by 4, date_trunc('month', m.day), m.day <= v_today;

  select min(m.day) into v_first from public.account_user_moves(p_account, v_member.user_id) m;
  insert into public.financial_accounts (user_id, name, kind, opening_balance, opening_on, enabled, last_four, joint_from)
  values (v_member.user_id, v_account.name, v_account.kind, 0, least(v_first, v_member.from_month), false, v_account.last_four, p_account)
  returning id into v_new;
  update public.expense_payments set account_id = v_new where account_id = p_account and user_id = v_member.user_id;
  update public.card_statement_payments set account_id = v_new where account_id = p_account and user_id = v_member.user_id;
  update public.loan_installment_payments set account_id = v_new where account_id = p_account and user_id = v_member.user_id;
  update public.receivables set account_id = v_new where account_id = p_account and user_id = v_member.user_id;
  update public.receivable_repayments set account_id = v_new where account_id = p_account and user_id = v_member.user_id;
  update public.account_transfers set from_account_id = v_new where from_account_id = p_account and user_id = v_member.user_id;
  update public.account_transfers set to_account_id = v_new where to_account_id = p_account and user_id = v_member.user_id;
  -- What is still to be paid or received needs another account.
  update public.expenses e set account_id = case when exists (select 1 from public.expense_payments p where p.expense_id = e.id and p.account_id = v_new) then v_new end
  where e.account_id = p_account and e.user_id = v_member.user_id;
  update public.income_entries set account_id = case when status = 'received' then v_new end where account_id = p_account and user_id = v_member.user_id;
  update public.recurring_rules set account_id = null where account_id = p_account and user_id = v_member.user_id;

  delete from public.joint_notes where account_id = p_account;
  delete from public.account_members where account_id = p_account and user_id = v_member.user_id;
  update public.joint_invites set ended_at = now() where account_id = p_account and ended_at is null;
  if p_actor is not null then
    insert into public.joint_notes (user_id, actor_id, account_id, account_name, action)
    select t.who, p_actor, t.item, v_account.name, 'stopped' from (values (v_account.user_id, p_account), (v_member.user_id, v_new)) as t (who, item) where t.who <> p_actor;
  end if;
  perform set_config('ledger.joint_quiet', v_quiet, true);
end;
$fn$;

create or replace function public.stop_joint(p_account uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  if not exists (select 1 from public.account_members where account_id = p_account and user_id = v_me) then
    raise exception 'You can no longer change this';
  end if;
  perform public.end_joint(p_account, v_me);
end;
$fn$;

-- Someone who deletes their account leaves the other person's ledger right.
create or replace function public.leave_joint_accounts()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  perform public.end_joint(m.account_id, null) from public.account_members m
  where m.from_month is not null and (m.user_id = old.id or exists (select 1 from public.account_members o where o.account_id = m.account_id and o.user_id = old.id));
  return old;
end;
$fn$;
drop trigger if exists profiles_leave_joint on public.profiles;
create trigger profiles_leave_joint before delete on public.profiles
for each row execute function public.leave_joint_accounts();

-- An account that is joint cannot be deleted, and a savings pot cannot hold money from it.
create or replace function public.keep_joint_account()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_account uuid := case when tg_table_name = 'pot_moves' then (to_jsonb(new) ->> 'account_id')::uuid else (to_jsonb(old) ->> 'id')::uuid end;
begin
  if exists (select 1 from public.account_members where account_id = v_account and from_month is not null) then
    if tg_table_name = 'pot_moves' then
      raise exception 'A savings pot cannot hold joint money';
    end if;
    raise exception 'Stop sharing this account first';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$fn$;
drop trigger if exists accounts_keep_joint on public.financial_accounts;
create trigger accounts_keep_joint before delete on public.financial_accounts
for each row execute function public.keep_joint_account();
drop trigger if exists pot_moves_not_joint on public.pot_moves;
create trigger pot_moves_not_joint before insert on public.pot_moves
for each row when (new.amount > 0) execute function public.keep_joint_account();

-- Everything the app shows about joint accounts outside the account itself: open invites and the bell.
create or replace function public.joint_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me uuid := auth.uid();
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  return jsonb_build_object(
    -- Looks the same whether the username exists, the invite is unanswered, or it was declined.
    'sent', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'account', i.account_id, 'username', i.username) order by i.created_at)
      from public.joint_invites i where i.inviter_id = v_me and i.accepted_at is null and i.ended_at is null and i.created_at > now() - interval '30 days'), '[]'::jsonb),
    'received', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'account', a.name, 'name', coalesce(nullif(trim(p.display_name), ''), p.username), 'username', p.username,
        'linked', public.family_partner(v_me) is not distinct from i.inviter_id) order by i.created_at)
      from public.joint_invites i join public.financial_accounts a on a.id = i.account_id join public.profiles p on p.id = i.inviter_id
      where i.invitee_id = v_me and a.enabled and i.accepted_at is null and i.declined_at is null and i.ended_at is null and i.created_at > now() - interval '30 days'), '[]'::jsonb),
    'notes', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'account', n.account_id, 'accountName', n.account_name, 'by', coalesce(nullif(trim(p.display_name), ''), p.username),
        'action', n.action, 'kind', n.kind, 'name', n.name, 'amount', n.amount::text, 'was', n.was::text, 'private', n.private, 'on', n.day, 'at', n.at, 'seen', n.seen_at is not null) order by n.at desc, n.id)
      from (select * from public.joint_notes where user_id = v_me and (seen_at is null or at > now() - interval '14 days') order by seen_at is not null, at desc limit 50) n
      join public.profiles p on p.id = n.actor_id), '[]'::jsonb)
  );
end;
$fn$;

create or replace function public.joint_notes_seen(p_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  update public.joint_notes set seen_at = now() where user_id = auth.uid() and id = any (p_ids) and seen_at is null;
end;
$fn$;

-- For a backup: what the other person moved on the caller's own joint accounts, as one amount in and one out for each month.
create or replace function public.joint_totals()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select coalesce(jsonb_agg(to_jsonb(t) order by t.account_id, t.day, t.kind), '[]'::jsonb) from (
    select gen_random_uuid() as id, a.id as account_id, a.partner_name as name, case when m.kind in ('received', 'moved-in') then 'received' else 'spent' end as kind, sum(m.amount) as amount, max(m.day) as day, now() as created_at
    from public.my_accounts() a cross join lateral public.account_user_moves(a.id, a.partner) m
    where a.partner is not null and a.user_id = auth.uid() and m.amount > 0 and m.day >= a.opening_on
    group by a.id, a.partner_name, 4, date_trunc('month', m.day)
  ) t;
$fn$;

-- The functions below are as they were, and also count joint accounts.

create or replace function public.account_rows()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'name', name, 'kind', kind, 'opening_balance', opening_balance, 'opening_on', opening_on, 'enabled', enabled, 'last_four', last_four, 'overdraft_limit', overdraft_limit
  ) || case when partner is not null then jsonb_build_object('joint', jsonb_build_object('name', partner_name, 'mine', user_id = auth.uid(), 'since', joint_since)) else '{}' end
    || case when joint_from is not null then jsonb_build_object('was_joint', true) else '{}' end order by name), '[]'::jsonb)
  from public.my_accounts();
$fn$;

create or replace function public.account_activity(p_today date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
as $fn$
  with moved as (
    select account_id, 'received' as kind, actual_amount as amount, actual_date as day, null::boolean as partner
    from public.income_entries
    where user_id = auth.uid() and status = 'received' and account_id is not null and actual_date is not null and actual_amount is not null
    union all
    select account_id, 'received', amount, payment_date, null from public.receivable_repayments where user_id = auth.uid()
    union all
    select p.account_id, 'spent', p.amount, p.payment_date, null
    from public.expense_payments p join public.expenses e on e.id = p.expense_id
    where p.user_id = auth.uid() and e.payment_method <> 'credit_card'
    union all
    select account_id, 'spent', amount, payment_date, null from public.card_statement_payments where user_id = auth.uid()
    union all
    select account_id, 'spent', amount, payment_date, null from public.loan_installment_payments where user_id = auth.uid()
    union all
    select account_id, 'lent', amount_lent, date_lent, null from public.receivables where user_id = auth.uid()
    union all
    select from_account_id, 'moved-out', amount, moved_on, null from public.account_transfers where user_id = auth.uid()
    union all
    select to_account_id, 'moved-in', amount, moved_on, null from public.account_transfers where user_id = auth.uid()
    union all
    -- By the other person of a joint account.
    select account_id, kind, amount, day, true from public.joint_moves()
  ), totals as (
    select m.account_id, m.kind, m.partner, sum(m.amount) as amount, max(m.day) as day
    from moved m join public.my_accounts() a on a.id = m.account_id
    where m.day >= a.opening_on
    group by m.account_id, m.kind, m.partner, date_trunc('month', m.day), m.day <= p_today
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(t)) order by t.day, t.account_id, t.kind, t.partner), '[]'::jsonb) from totals t;
$fn$;

create or replace function public.account_statement_gaps()
 RETURNS TABLE(account_id uuid, month_end date, spent_missing numeric, received_missing numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
as $fn$
  with joint as materialized (select * from public.joint_moves())
  select u.account_id, m.last_day,
    greatest(u.spent - (
      select coalesce(sum(x.amount), 0) from (
        select p.amount, p.payment_date as day from public.expense_payments p
          join public.expenses e on e.id = p.expense_id
          where p.account_id = u.account_id and e.payment_method <> 'credit_card'
        union all select p.amount, p.payment_date from public.card_statement_payments p where p.account_id = u.account_id
        union all select p.amount, p.payment_date from public.loan_installment_payments p where p.account_id = u.account_id
        union all select r.amount_lent, r.date_lent from public.receivables r where r.account_id = u.account_id
        union all select t.amount, t.moved_on from public.account_transfers t where t.from_account_id = u.account_id
        union all select j.amount, j.day from joint j where j.account_id = u.account_id and j.kind in ('spent', 'lent', 'moved-out')
      ) x where x.day between greatest(u.month, a.opening_on) and m.last_day
    ), 0),
    greatest(u.received - (
      select coalesce(sum(x.amount), 0) from (
        select i.actual_amount as amount, i.actual_date as day from public.income_entries i
          where i.account_id = u.account_id and i.status = 'received'
        union all select r.amount, r.payment_date from public.receivable_repayments r where r.account_id = u.account_id
        union all select t.amount, t.moved_on from public.account_transfers t where t.to_account_id = u.account_id
        union all select j.amount, j.day from joint j where j.account_id = u.account_id and j.kind in ('received', 'moved-in')
      ) x where x.day between greatest(u.month, a.opening_on) and m.last_day
    ), 0)
  from public.statement_uploads u
  join public.financial_accounts a on a.id = u.account_id
  cross join lateral (select (u.month + interval '1 month - 1 day')::date as last_day) m
  where u.user_id = auth.uid();
$fn$;

create or replace function public.cash_position_base(p_as_of date)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
as $fn$
declare
  total numeric(14,2) := 0;
  acct record;
begin
  if auth.uid() is null then
    return 0;
  end if;
  for acct in
    select id, opening_balance, opening_on
    from public.my_accounts()
    where enabled
  loop
    if p_as_of < acct.opening_on - 1 then
      continue;
    end if;
    total := total + acct.opening_balance;
    if p_as_of >= acct.opening_on then
      total := total
        + coalesce((
          select sum(i.actual_amount) from public.income_entries i
          where i.user_id = auth.uid() and i.account_id = acct.id and i.status = 'received'
            and i.actual_date >= acct.opening_on and i.actual_date <= p_as_of
        ), 0)
        - coalesce((
          select sum(p.amount) from public.expense_payments p
          join public.expenses e on e.id = p.expense_id
          where p.user_id = auth.uid() and p.account_id = acct.id
            and e.payment_method <> 'credit_card'
            and p.payment_date >= acct.opening_on and p.payment_date <= p_as_of
        ), 0)
        - coalesce((
          select sum(p.amount) from public.card_statement_payments p
          where p.user_id = auth.uid() and p.account_id = acct.id
            and p.payment_date >= acct.opening_on and p.payment_date <= p_as_of
        ), 0)
        - coalesce((
          select sum(p.amount) from public.loan_installment_payments p
          where p.user_id = auth.uid() and p.account_id = acct.id
            and p.payment_date >= acct.opening_on and p.payment_date <= p_as_of
        ), 0)
        - coalesce((
          select sum(r.amount_lent) from public.receivables r
          where r.user_id = auth.uid() and r.account_id = acct.id
            and r.date_lent >= acct.opening_on and r.date_lent <= p_as_of
        ), 0)
        + coalesce((
          select sum(r.amount) from public.receivable_repayments r
          where r.user_id = auth.uid() and r.account_id = acct.id
            and r.payment_date >= acct.opening_on and r.payment_date <= p_as_of
        ), 0)
        + coalesce((
          select sum(case when t.to_account_id = acct.id then t.amount else -t.amount end) from public.account_transfers t
          where t.user_id = auth.uid() and acct.id in (t.from_account_id, t.to_account_id)
            and t.moved_on >= acct.opening_on and t.moved_on <= p_as_of
        ), 0);
    end if;
  end loop;
  -- What a statement shows beyond the entries counts from the last day of its month.
  total := total + coalesce((
    select sum(g.received_missing - g.spent_missing)
    from public.account_statement_gaps() g
    join public.financial_accounts a on a.id = g.account_id
    where a.enabled and g.month_end >= a.opening_on and g.month_end <= p_as_of
  ), 0);
  -- What the other person moved on a joint account.
  total := total + coalesce((
    select sum(case when j.kind in ('received', 'moved-in') then j.amount else -j.amount end)
    from public.joint_moves() j
    join public.my_accounts() a on a.id = j.account_id
    where a.enabled and j.day >= a.opening_on and j.day <= p_as_of
  ), 0);
  return round(total, 2);
end;
$fn$;

create or replace function public.net_worth_balances(p_from date, p_today date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
as $fn$
declare
  v_known date;
  v_from date;
  v_day date;
  v_cards numeric;
  v_loans numeric;
  v_rows jsonb := '[]'::jsonb;
begin
  -- Half of a joint account counts for each of the two people.
  -- An account that is switched off is left out of every month, as it is elsewhere.
  select least(
    (select min(a.opening_on) - 1 from public.my_accounts() a where a.enabled),
    (select min(m.month_start) from public.month_opening_balances m where m.user_id = auth.uid())
  ) into v_known;
  v_from := least(greatest(coalesce(v_known, p_today), coalesce(p_from, p_today), (p_today - interval '10 years')::date), p_today);
  v_day := (date_trunc('month', v_from) + interval '1 month - 1 day')::date;
  loop
    v_day := least(v_day, p_today);
    select coalesce(sum(b.balance), 0) into v_cards
    from public.card_purchase_balances(v_day) b
    left join public.expenses e on e.id = b.expense_id
    left join public.statement_uploads u on u.id = b.expense_id
    where coalesce(e.purchase_date, e.billing_date, least(u.statement_date, (u.entered_at at time zone 'Asia/Kolkata')::date)) <= v_day;
    select coalesce(sum(public.loan_owed(l.id, v_day)), 0) into v_loans from public.loans l where l.user_id = auth.uid();
    v_rows := v_rows || jsonb_build_object(
      'day', v_day,
      'cash', public.money_text(public.cash_position(v_day) - public.joint_half(v_day)),
      'cards', public.money_text(v_cards),
      'loans', public.money_text(v_loans)
    );
    exit when v_day >= p_today;
    v_day := (date_trunc('month', v_day) + interval '2 months - 1 day')::date;
  end loop;
  return v_rows;
end;
$fn$;

create or replace function public.adjust_projection_for_opening(p_report jsonb, p_start date, p_end date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
as $fn$
declare
  v_projection jsonb := p_report->'projection';
  v_cash_expenses numeric(14,2);
  v_emis numeric(14,2);
  v_card_dues numeric(14,2);
  v_card_unpaid numeric(14,2);
  v_card_to_confirm numeric(14,2);
  v_opening numeric(14,2);
  v_income numeric(14,2);
  v_late_expenses numeric(14,2);
  v_late_emis numeric(14,2);
  v_late_card numeric(14,2);
  v_lending numeric(14,2);
  v_repayments numeric(14,2);
  v_closing numeric(14,2);
  v_spent_missing numeric(14,2);
  v_received_missing numeric(14,2);
  v_pending_out numeric(14,2);
  v_pending_in numeric(14,2);
  v_own_missing numeric(14,2);
  v_joint record;
  v_joint_net numeric(14,2);
  v_left numeric(14,2);
begin
  select coalesce(sum(greatest(e.amount - paid.amount, 0)), 0)
  into v_cash_expenses
  from public.expenses e
  cross join lateral (
    select coalesce(sum(p.amount), 0) as amount from public.expense_payments p
    where p.expense_id = e.id and p.payment_date < p_start
  ) paid
  where e.user_id = auth.uid() and e.payment_method <> 'credit_card'
    and coalesce(e.due_date, e.billing_date) between p_start and p_end;

  select coalesce(sum(greatest(i.emi_amount - paid.amount, 0)), 0)
  into v_emis
  from public.loan_installments i
  join public.loans l on l.id = i.loan_id
  cross join lateral (
    select coalesce(sum(p.amount), 0) as amount from public.loan_installment_payments p
    where p.installment_id = i.id and p.payment_date < p_start
  ) paid
  where i.user_id = auth.uid() and i.due_date between p_start and p_end
    and i.status <> 'foreclosed' and (l.foreclosure_date is null or l.foreclosure_date > i.due_date);

  -- Payments made in the window for bills due in it. Payments for bills due outside it are already in lateCard.
  select coalesce(sum(p.amount), 0)
  into v_card_dues
  from public.card_statement_payments p
  join public.card_statements s on s.id = p.statement_id
  where p.user_id = auth.uid() and p.payment_date between p_start and p_end
    and s.due_date between p_start and p_end;

  -- Card purchases due in the window that are still unpaid at its end, with those that wait to be confirmed.
  select coalesce(sum(b.balance), 0)
  into v_card_unpaid
  from public.card_purchase_balances(p_end, true) b
  where b.due_date between p_start and p_end;
  -- The part of it that no card bill shows yet.
  select greatest(v_card_unpaid - coalesce(sum(b.balance), 0), 0)
  into v_card_to_confirm
  from public.card_purchase_balances(p_end, false) b
  where b.due_date between p_start and p_end;
  v_card_dues := v_card_dues + v_card_unpaid;

  select opening_balance into v_opening
  from public.month_opening_balances
  where user_id = auth.uid() and month_start = p_start;
  if not found then v_opening := (v_projection->>'opening')::numeric; end if;

  v_income := (v_projection->>'income')::numeric;
  v_late_expenses := (v_projection->>'lateExpenses')::numeric;
  v_late_emis := (v_projection->>'lateEmis')::numeric;
  v_late_card := (v_projection->>'lateCard')::numeric;
  v_lending := (v_projection->>'lending')::numeric;
  v_repayments := (v_projection->>'repayments')::numeric;

  -- Account statements add only what neither a saved entry nor a pending one explains, so nothing is counted twice.
  select coalesce(sum(g.spent_missing), 0), coalesce(sum(g.received_missing), 0)
  into v_spent_missing, v_received_missing
  from public.account_statement_gaps() g
  join public.financial_accounts a on a.id = g.account_id
  where a.enabled and g.month_end between greatest(p_start, a.opening_on) and p_end;
  select * into v_joint from public.joint_outlook(p_start, p_end);
  if v_spent_missing > 0 or v_received_missing > 0 or v_joint.statement_out > 0 or v_joint.statement_in > 0 then
    select v_card_unpaid + coalesce((
      select sum(greatest(e.amount - coalesce((
        select sum(p.amount) from public.expense_payments p where p.expense_id = e.id and p.payment_date <= p_end
      ), 0), 0))
      from public.expenses e
      where e.user_id = auth.uid() and e.payment_method <> 'credit_card' and coalesce(e.due_date, e.billing_date) between p_start and p_end
    ), 0) + coalesce((
      select sum(greatest(i.emi_amount - coalesce((
        select sum(p.amount) from public.loan_installment_payments p where p.installment_id = i.id and p.payment_date <= p_end
      ), 0), 0))
      from public.loan_installments i
      join public.loans l on l.id = i.loan_id
      where i.user_id = auth.uid() and i.due_date between p_start and p_end
        and i.status <> 'foreclosed' and (l.foreclosure_date is null or l.foreclosure_date > i.due_date)
    ), 0) into v_pending_out;
    select coalesce((
      select sum(i.expected_amount) from public.income_entries i
      where i.user_id = auth.uid() and i.expected_date between p_start and p_end
        and not (i.status = 'received' and i.actual_date is not null and i.actual_date <= p_end)
    ), 0) + coalesce((
      select sum(greatest(r.amount_lent - coalesce((
        select sum(p.amount) from public.receivable_repayments p where p.receivable_id = r.id and p.payment_date <= p_end
      ), 0), 0))
      from public.receivables r
      where r.user_id = auth.uid() and r.expected_repayment_date between p_start and p_end
    ), 0) into v_pending_in;
    -- A statement of a joint account also shows what the other person's pending entries explain.
    v_pending_out := v_pending_out + coalesce(v_joint.pending_out, 0);
    v_pending_in := v_pending_in + coalesce(v_joint.pending_in, 0);
    v_own_missing := v_spent_missing;
    v_spent_missing := greatest(v_spent_missing - v_pending_out, 0);
    v_joint.statement_out := greatest(v_joint.statement_out - greatest(v_pending_out - v_own_missing, 0), 0);
    v_own_missing := v_received_missing;
    v_received_missing := greatest(v_received_missing - v_pending_in, 0);
    v_joint.statement_in := greatest(v_joint.statement_in - greatest(v_pending_in - v_own_missing, 0), 0);
    v_cash_expenses := v_cash_expenses + v_spent_missing;
    v_income := v_income + v_received_missing;
    p_report := p_report
      || jsonb_build_object('expensesPaid', public.money_text((p_report->>'expensesPaid')::numeric + v_spent_missing))
      || jsonb_build_object('incomeReceived', public.money_text((p_report->>'incomeReceived')::numeric + v_received_missing))
      || jsonb_build_object('expectedIncome', public.money_text((p_report->>'expectedIncome')::numeric + v_received_missing));
  end if;

  v_joint_net := v_joint.moved - v_joint.pending_out + v_joint.pending_in - v_joint.statement_out + v_joint.statement_in;
  -- Money the person moved this month on a joint account they have left is not theirs to count.
  select sum(case when m.kind in ('received', 'moved-in') then -m.amount else m.amount end) into v_left
  from public.my_accounts() a cross join lateral (
    select 'spent' as kind, p.amount, p.payment_date as day from public.expense_payments p join public.expenses e on e.id = p.expense_id where p.account_id = a.id and e.payment_method <> 'credit_card'
    union all select 'spent', p.amount, p.payment_date from public.card_statement_payments p where p.account_id = a.id
    union all select 'spent', p.amount, p.payment_date from public.loan_installment_payments p where p.account_id = a.id
    union all select 'lent', r.amount_lent, r.date_lent from public.receivables r where r.account_id = a.id
    union all select 'received', i.actual_amount, i.actual_date from public.income_entries i where i.account_id = a.id and i.status = 'received'
    union all select 'moved-out', t.amount, t.moved_on from public.account_transfers t where t.from_account_id = a.id
    union all select 'moved-in', t.amount, t.moved_on from public.account_transfers t where t.to_account_id = a.id
  ) m
  where a.joint_from is not null and not a.enabled and m.day between p_start and p_end;

  v_closing := round(
    v_opening + v_income - v_cash_expenses - v_late_expenses - v_emis - v_late_emis
    - v_card_dues - v_late_card - v_lending + v_repayments + coalesce(v_joint_net, 0) + coalesce(v_left, 0), 2
  );

  v_projection := jsonb_set(v_projection, '{opening}', to_jsonb(public.money_text(v_opening)));
  v_projection := jsonb_set(v_projection, '{income}', to_jsonb(public.money_text(v_income)));
  v_projection := jsonb_set(v_projection, '{cashExpenses}', to_jsonb(public.money_text(v_cash_expenses)));
  v_projection := jsonb_set(v_projection, '{emis}', to_jsonb(public.money_text(v_emis)));
  v_projection := jsonb_set(v_projection, '{cardDues}', to_jsonb(public.money_text(v_card_dues)));
  v_projection := jsonb_set(v_projection, '{cardToConfirm}', to_jsonb(public.money_text(v_card_to_confirm)));
  v_projection := jsonb_set(v_projection, '{closing}', to_jsonb(public.money_text(v_closing)));
  if v_joint_net is not null then v_projection := v_projection || jsonb_build_object('joint', public.money_text(v_joint_net)); end if;
  if v_left <> 0 then v_projection := v_projection || jsonb_build_object('jointLeft', public.money_text(v_left)); end if;
  p_report := jsonb_set(p_report, '{openingBalance}', to_jsonb(public.money_text(v_opening)));
  return jsonb_set(p_report, '{projection}', v_projection);
end;
$fn$;

create or replace function public.insights_activity(p_start date, p_end date, p_paid_in text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
as $fn$
declare
  v_me uuid := auth.uid();
  v_from date := date_trunc('month', p_start)::date;
  v_to date := (date_trunc('month', p_end) + interval '1 month' - interval '1 day')::date;
  v_investing uuid[];
  v_paid uuid[];
begin
  select coalesce(array_agg(e.id), '{}') into v_investing
  from public.expenses e left join public.categories c on c.id = e.category_id
  where e.user_id = v_me and e.payment_method <> 'credit_card'
    and (e.investment_id is not null or lower(trim(e.name)) = any (p_paid_in) or lower(trim(c.name)) = any (p_paid_in));
  select coalesce(array_agg(distinct expense_id), '{}') into v_paid
  from public.expense_payments where expense_id = any (v_investing) and payment_date between v_from and v_to;
  return jsonb_build_object(
    'expenses', public.expense_rows(v_paid),
    'payments', (
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'expense_id', expense_id, 'account_id', account_id, 'amount', amount, 'payment_date', payment_date, 'created_at', created_at) order by id), '[]'::jsonb)
      from public.expense_payments where expense_id = any (v_paid) and payment_date between v_from and v_to
    ),
    'investments', (select coalesce(jsonb_agg(to_jsonb(i) order by i.name), '[]'::jsonb) from public.investments i where i.user_id = v_me),
    'cards', (
      select coalesce(jsonb_agg(jsonb_build_object('name', c.name, 'amount', t.amount)), '[]'::jsonb)
      from (
        select card_id, sum(amount) as amount from public.expenses
        where user_id = v_me and payment_method = 'credit_card' and coalesce(purchase_date, billing_date) between p_start and p_end
        group by card_id
      ) t join public.credit_cards c on c.id = t.card_id
    ),
    'accounts', (
      select coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'amount', t.amount)), '[]'::jsonb)
      from (
        select account_id, sum(amount) as amount from public.expense_payments
        where user_id = v_me and payment_date between p_start and p_end and expense_id <> all (v_investing)
        group by account_id
      ) t join public.my_accounts() a on a.id = t.account_id
    ),
    'people', (
      select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)
      from (
        select trim(e.person_name) as name, sum(e.amount) as amount from public.expenses e
        where e.user_id = v_me and trim(e.person_name) <> ''
          and case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else e.billing_date end between p_start and p_end
          -- An investment counts as one once some of it is paid.
          and not (e.id = any (v_investing) and exists (select 1 from public.expense_payments p where p.expense_id = e.id))
        group by trim(e.person_name)
      ) t
    )
  );
end;
$fn$;

create or replace function public.item_insights(p_start date, p_end date, p_today date, p_paid_in text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
as $fn$
declare
  v_me uuid := auth.uid();
  v_as_of date := least(p_end, p_today);
  v_investing uuid[];
begin
  -- The same rule as insights_activity.
  select coalesce(array_agg(e.id), '{}') into v_investing
  from public.expenses e left join public.categories c on c.id = e.category_id
  where e.user_id = v_me and e.payment_method <> 'credit_card'
    and (e.investment_id is not null or lower(trim(e.name)) = any (p_paid_in) or lower(trim(c.name)) = any (p_paid_in));

  return jsonb_build_object(
    'as_of', v_as_of,
    'entries', (
      with rows as (
        select i.id, 'received' as kind, i.actual_date as day, i.actual_amount as amount, i.source as name, coalesce(i.notes, i.description) as notes, c.name as category,
          i.account_id, null::uuid as to_account_id, null::uuid as card_id, null::uuid as loan_id, null::text as person, null::numeric as principal, null::numeric as interest, false as waiting
        from public.income_entries i left join public.categories c on c.id = i.category_id
        where i.user_id = v_me and i.status = 'received' and i.actual_amount > 0 and i.actual_date between p_start and p_end
        union all
        select p.id, case when e.id = any (v_investing) then 'invested' else 'paid' end, p.payment_date, p.amount, e.name, e.notes, c.name,
          p.account_id, null, null, null, null, null, null, false
        from public.expense_payments p join public.expenses e on e.id = p.expense_id left join public.categories c on c.id = e.category_id
        where p.user_id = v_me and e.payment_method <> 'credit_card' and p.payment_date between p_start and p_end
        union all
        -- A bill with a person counts whole on its own date, as under Expenses by person / vendor. When it is paid is in the rows above.
        select e.id, 'bill', e.billing_date, e.amount, e.name, e.notes, c.name, null, null, null, null, trim(e.person_name), null, null, e.to_confirm and e.recurring_rule_id is not null
        from public.expenses e left join public.categories c on c.id = e.category_id
        where e.user_id = v_me and e.payment_method <> 'credit_card' and trim(e.person_name) <> '' and e.billing_date between p_start and p_end
          and not (e.id = any (v_investing) and exists (select 1 from public.expense_payments p where p.expense_id = e.id))
        union all
        select e.id, 'purchase', coalesce(e.purchase_date, e.billing_date), e.amount, e.name, e.notes, c.name, null, null, e.card_id, null, nullif(trim(e.person_name), ''), null, null, e.to_confirm and e.recurring_rule_id is not null
        from public.expenses e left join public.categories c on c.id = e.category_id
        where e.user_id = v_me and e.payment_method = 'credit_card' and coalesce(e.purchase_date, e.billing_date) between p_start and p_end
        union all
        select p.id, 'card-bill', p.payment_date, p.amount, null, null, null, p.account_id, null, s.card_id, null, null, null, null, false
        from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id
        where p.user_id = v_me and p.payment_date between p_start and p_end
        union all
        select p.id, 'emi', p.payment_date, p.amount, null, null, null, p.account_id, null, null, p.loan_id, null, p.principal_applied, p.interest_applied, false
        from public.loan_installment_payments p
        where p.user_id = v_me and p.payment_date between p_start and p_end
        union all
        select r.id, 'lent', r.date_lent, r.amount_lent, null, r.notes, null, r.account_id, null, null, null, trim(r.person_name), null, null, false
        from public.receivables r
        where r.user_id = v_me and r.date_lent between p_start and p_end
        union all
        select p.id, 'repaid', p.payment_date, p.amount, null, p.notes, null, p.account_id, null, null, null, trim(r.person_name), null, null, false
        from public.receivable_repayments p join public.receivables r on r.id = p.receivable_id
        where p.user_id = v_me and p.payment_date between p_start and p_end
        union all
        select t.id, 'moved', t.moved_on, t.amount, null, t.notes, null, t.from_account_id, t.to_account_id, null, null, null, null, null, false
        from public.account_transfers t
        where t.user_id = v_me and t.moved_on between p_start and p_end
        union all
        -- What a statement shows beyond the entries, on the last day of its month.
        select g.account_id, 'statement-in', g.month_end, g.received_missing, null, null, null, g.account_id, null, null, null, null, null, null, false
        from public.account_statement_gaps() g where g.received_missing > 0 and g.month_end between p_start and p_end
        union all
        select g.account_id, 'statement-out', g.month_end, g.spent_missing, null, null, null, g.account_id, null, null, null, null, null, null, false
        from public.account_statement_gaps() g where g.spent_missing > 0 and g.month_end between p_start and p_end
      )
      select coalesce(jsonb_agg(to_jsonb(r) order by r.day desc, r.kind, r.id), '[]'::jsonb) from rows r
    ),
    'accounts', (
      with moved as (
        select i.account_id, i.actual_amount as amount, i.actual_date as day from public.income_entries i where i.user_id = v_me and i.status = 'received'
        union all select r.account_id, r.amount, r.payment_date from public.receivable_repayments r where r.user_id = v_me
        union all select p.account_id, -p.amount, p.payment_date from public.expense_payments p join public.expenses e on e.id = p.expense_id where p.user_id = v_me and e.payment_method <> 'credit_card'
        union all select p.account_id, -p.amount, p.payment_date from public.card_statement_payments p where p.user_id = v_me
        union all select p.account_id, -p.amount, p.payment_date from public.loan_installment_payments p where p.user_id = v_me
        union all select r.account_id, -r.amount_lent, r.date_lent from public.receivables r where r.user_id = v_me
        union all select t.from_account_id, -t.amount, t.moved_on from public.account_transfers t where t.user_id = v_me
        union all select t.to_account_id, t.amount, t.moved_on from public.account_transfers t where t.user_id = v_me
        union all select g.account_id, g.received_missing - g.spent_missing, g.month_end from public.account_statement_gaps() g
        union all select j.account_id, case when j.kind in ('received', 'moved-in') then j.amount else -j.amount end, j.day from public.joint_moves() j
      )
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'last_four', a.last_four, 'enabled', a.enabled, 'opening_on', a.opening_on,
        'balance', case when v_as_of >= a.opening_on - 1 then a.opening_balance + coalesce((
          select sum(m.amount) from moved m where m.account_id = a.id and m.day between a.opening_on and v_as_of
        ), 0) end
      ) || case when a.partner is not null then jsonb_build_object('joint', a.partner_name) else '{}' end order by a.name, a.id), '[]'::jsonb)
      from public.my_accounts() a
    ),
    'cards', (
      with owed as (
        select b.card_id, sum(b.balance) as amount
        from public.card_purchase_balances(v_as_of) b
        left join public.expenses e on e.id = b.expense_id
        left join public.statement_uploads u on u.id = b.expense_id
        where coalesce(e.purchase_date, e.billing_date, least(u.statement_date, (u.entered_at at time zone 'Asia/Kolkata')::date)) <= v_as_of
        group by b.card_id
      )
      select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'last_four', c.last_four, 'enabled', c.enabled, 'owed', coalesce(o.amount, 0)) order by c.name, c.id), '[]'::jsonb)
      from public.credit_cards c left join owed o on o.card_id = c.id where c.user_id = v_me
    ),
    'loans', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', l.id, 'name', l.name, 'last_four', l.last_four, 'enabled', l.removed_on is null and l.status = 'active', 'owed', coalesce(public.loan_owed(l.id, v_as_of), 0),
        'emis_left', case when l.removed_on is not null then 0 else (
          -- The same count as loan_overview.
          select count(*) from public.loan_installments i
          where i.loan_id = l.id and i.status not in ('paid', 'foreclosed') and (l.statement_due is null or i.due_date >= date_trunc('month', l.statement_due))
        ) end
      ) order by l.name, l.id), '[]'::jsonb)
      from public.loans l where l.user_id = v_me
    ),
    'people', (
      select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'owed', t.owed) order by t.name), '[]'::jsonb)
      from (
        select trim(r.person_name) as name, sum(r.amount_lent - coalesce((
          select sum(p.amount) from public.receivable_repayments p where p.receivable_id = r.id and p.payment_date <= v_as_of
        ), 0)) as owed
        from public.receivables r where r.user_id = v_me and r.date_lent <= v_as_of
        group by trim(r.person_name)
      ) t
    )
  );
end;
$fn$;

create or replace function public.stop_family()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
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
  perform public.end_joint(m.account_id, v_me) from public.account_members m
  where m.from_month is not null and m.user_id in (v_me, v_partner) and exists (select 1 from public.account_members o where o.account_id = m.account_id and o.user_id in (v_me, v_partner) and o.user_id <> m.user_id);
  update public.joint_invites set ended_at = now() where inviter_id in (v_me, v_partner) and accepted_at is null and ended_at is null;
  update public.family_links set ended_at = now()
  where accepted_at is not null and ended_at is null and v_me in (inviter_id, invitee_id);
  delete from public.family_shares where user_id in (v_me, v_partner);
end;
$fn$;

create or replace function public.family_expenses_seen(p_me uuid, p_everything boolean)
 RETURNS TABLE(expense_id uuid, owner_id uuid, masked boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
as $fn$
  select e.id, e.user_id, false
  from public.family_members(p_me) m
  cross join lateral (select p_everything and public.family_everything(m.member) as everything) a
  join public.expenses e on e.user_id = m.member
  where not e.family_private and (a.everything or public.family_confirmed_with(e.id, e.user_id) or case
    when e.payment_method = 'credit_card' then exists (select 1 from public.family_shares s where s.user_id = e.user_id and (p_everything or not s.by_switch) and s.card_id = e.card_id)
    else exists (select 1 from public.family_shares s where s.user_id = e.user_id and (p_everything or not s.by_switch) and (s.account_id = e.account_id
        or s.account_id in (select p.account_id from public.expense_payments p where p.expense_id = e.id)))
      or (e.investment_id is null and lower(trim(e.name)) <> all (public.family_investment_names())
        and coalesce(e.due_date, e.billing_date) >= m.bills_from and (e.recurring_rule_id is not null or not e.paid_when_added))
      or (p_everything and exists (select 1 from public.account_members j join public.account_members o on o.account_id = j.account_id and o.from_month is not null
        where j.user_id = e.user_id and ((j.account_id = e.account_id and coalesce(e.due_date, e.billing_date) >= o.from_month)
          or exists (select 1 from public.expense_payments p where p.expense_id = e.id and p.account_id = j.account_id and p.payment_date >= o.from_month)))) end)
  union all
  -- A private one paid from a joint account shows its amount and nothing else.
  select e.id, e.user_id, true
  from public.family_members(p_me) m join public.expenses e on e.user_id = m.member
  where p_everything and e.family_private and e.payment_method <> 'credit_card' and exists (
    select 1 from public.expense_payments p join public.account_members o on o.account_id = p.account_id and o.from_month is not null
    where p.expense_id = e.id and p.payment_date >= o.from_month);
$fn$;

create or replace function public.family_sees_income(p_me uuid, p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
as $fn$
  select exists (select 1 from public.family_members(p_me) m join public.income_entries i on i.user_id = m.member
    where i.id = p_id and not i.family_private
      and (public.family_everything(m.member) or public.family_confirmed_with(i.id, i.user_id) or exists (select 1 from public.family_shares s where s.user_id = i.user_id and s.account_id = i.account_id)
        or exists (select 1 from public.account_members o where o.account_id = i.account_id and o.from_month is not null and coalesce(i.actual_date, i.expected_date) >= o.from_month)));
$fn$;

create or replace function public.confirm_from_own(p_id uuid, p_item uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid := public.family_partner(auth.uid());
  v_row public.expenses%rowtype;
  v_income public.income_entries%rowtype;
  v_account uuid;
  v_card public.credit_cards%rowtype;
  v_on date;
  v_bill date;
  v_due date;
  v_id uuid := gen_random_uuid();
  v_paid numeric(14,2);
  v_emi record;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  -- This also changes the caller's own ledger, past the rules of its tables.
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  select a.id into v_account from public.financial_accounts a join public.account_members m on m.account_id = a.id where a.id = p_item and m.user_id = v_me and a.enabled;
  select c.* into v_card from public.credit_cards c where c.id = p_item and c.user_id = v_me and c.enabled;
  if v_account is null and v_card.id is null then
    raise exception 'Choose an account or card of your own';
  end if;

  select e.* into v_row from public.expenses e
  where e.id = p_id and (
    (e.user_id = v_me and e.to_confirm and e.recurring_rule_id is not null)
    or (e.user_id = v_partner and (e.payment_method <> 'credit_card' or (e.to_confirm and e.recurring_rule_id is not null))
      and exists (select 1 from public.family_expenses(v_me) x where x.expense_id = e.id and not x.masked)))
  for update;
  if found then
    v_paid := coalesce((select sum(p.amount) from public.expense_payments p where p.expense_id = p_id), 0);
    if v_paid >= v_row.amount or (v_paid > 0 and v_row.user_id = v_me) then
      raise exception 'This is already confirmed';
    end if;
    if exists (select 1 from public.recurring_rules r where r.id = v_row.recurring_rule_id and r.emi_left is not null) then
      raise exception 'A card EMI is paid through its card';
    end if;
    if v_row.user_id <> v_me and v_row.investment_id is not null then
      raise exception 'An investment is confirmed by its owner';
    end if;
    if v_row.user_id <> v_me and exists (select 1 from public.family_payments f where f.expense_id = p_id) then
      raise exception 'A payment is already noted for this';
    end if;
    v_on := least(coalesce(v_row.recurring_on, v_row.due_date, v_row.billing_date), public.family_today());
    if v_card.id is not null then
      select d.bill_date, d.due_date into v_bill, v_due from public.card_bill_dates(v_on, v_card.billing_day, v_card.due_day) d;
    else
      v_bill := case when v_row.payment_method = 'credit_card' then coalesce(v_row.purchase_date, v_row.billing_date) else v_row.billing_date end;
      v_due := case when v_row.payment_method = 'credit_card' then v_bill else v_row.due_date end;
    end if;
    if v_row.user_id = v_me then
      -- What it was for the other person must not be lost.
      if exists (select 1 from public.family_confirms c where c.id = p_id and c.owner_id <> v_me) then
        raise exception 'This is already confirmed';
      end if;
      v_id := p_id;
      insert into public.family_confirms (id, kind, owner_id, payer_id, shared_with, original)
      values (p_id, 'expense', v_me, v_me, case when exists (select 1 from public.family_expenses_seen(v_me, false) x where x.expense_id = p_id) then v_partner end, to_jsonb(v_row))
      on conflict (id) do update set shared_with = excluded.shared_with, original = excluded.original
      where family_confirms.owner_id = excluded.owner_id and family_confirms.payer_id = excluded.payer_id;
      update public.expenses set account_id = v_account, card_id = v_card.id, billing_date = v_bill, due_date = v_due,
        payment_method = case when v_card.id is not null then 'credit_card' when payment_method = 'credit_card' then 'bank' else payment_method end,
        purchase_date = case when v_card.id is not null then v_on end, to_confirm = v_card.id is null
      where id = p_id;
    else
      insert into public.family_confirms (id, kind, owner_id, payer_id, shared_with, original) values (v_id, case when v_paid > 0 then 'part' else 'expense' end, v_partner, v_me, v_partner, to_jsonb(v_row) || jsonb_build_object('left', v_row.amount - v_paid));
      if v_paid > 0 then
        -- What its owner paid stays with them.
        update public.expenses set amount = v_paid where id = p_id;
        v_row.amount := v_row.amount - v_paid;
      else
        delete from public.expenses where id = p_id;
      end if;
      insert into public.expenses (id, user_id, category_id, account_id, card_id, name, amount, payment_method, purchase_date, billing_date, due_date, notes)
      values (v_id, v_me, (select c.id from public.categories c where c.user_id = v_me and c.kind = 'expense' and lower(trim(c.name)) = lower(trim(v_row.name)) limit 1),
        v_account, v_card.id, v_row.name, v_row.amount, case when v_card.id is not null then 'credit_card' else 'bank' end,
        case when v_card.id is not null then v_on end, v_bill, v_due, v_row.notes);
    end if;
    if v_account is not null then
      insert into public.expense_payments (user_id, expense_id, account_id, amount, payment_date) values (v_me, v_id, v_account, v_row.amount, v_on);
    end if;
    return;
  end if;

  select n.id, n.due_date, n.emi_amount, n.status, l.name, l.id as loan_id into v_emi from public.loan_installments n join public.loans l on l.id = n.loan_id
  where n.id = p_id and n.user_id = v_partner and l.status = 'active' and not l.family_private and n.status <> 'foreclosed' and exists (select 1 from public.family_members(v_me))
    and exists (select 1 from public.family_shares s where s.user_id = v_partner and s.loan_id = l.id)
  for update of n;
  if found then
    v_paid := v_emi.emi_amount - coalesce((select sum(p.amount) from public.loan_installment_payments p where p.installment_id = p_id), 0)
      - coalesce((select sum(e.amount) from public.family_confirms c join public.expenses e on e.id = c.id where c.kind = 'emi' and c.owner_id = v_partner and c.original ->> 'id' = p_id::text), 0);
    if v_paid <= 0 then
      raise exception 'This is already confirmed';
    end if;
    if exists (select 1 from public.family_payments f where f.loan_id = v_emi.loan_id and date_trunc('month', f.paid_on) = date_trunc('month', v_emi.due_date)) then
      raise exception 'A payment is already noted for this';
    end if;
    v_on := least(v_emi.due_date, public.family_today());
    v_bill := v_on;
    v_due := v_emi.due_date;
    if v_card.id is not null then
      select d.bill_date, d.due_date into v_bill, v_due from public.card_bill_dates(v_on, v_card.billing_day, v_card.due_day) d;
    end if;
    insert into public.family_confirms (id, kind, owner_id, payer_id, shared_with, original) values (v_id, 'emi', v_partner, v_me, v_partner, jsonb_build_object('id', p_id));
    insert into public.expenses (id, user_id, account_id, card_id, name, amount, payment_method, purchase_date, billing_date, due_date)
    values (v_id, v_me, v_account, v_card.id, left(v_emi.name || ' EMI', 120), v_paid, case when v_card.id is not null then 'credit_card' else 'bank' end, case when v_card.id is not null then v_on end, v_bill, v_due);
    if v_account is not null then
      insert into public.expense_payments (user_id, expense_id, account_id, amount, payment_date) values (v_me, v_id, v_account, v_paid, v_on);
    end if;
    return;
  end if;

  -- Income of the other person that reached the caller. Their own is confirmed in the usual way.
  select i.* into v_income from public.income_entries i
  where i.id = p_id and i.user_id = v_partner and i.to_confirm and i.recurring_rule_id is not null and public.family_sees_income(v_me, i.id)
  for update;
  if not found or v_account is null then
    raise exception 'You can no longer change this';
  end if;
  if v_income.status = 'received' then
    raise exception 'This is already confirmed';
  end if;
  if v_income.investment_id is not null then
    raise exception 'An investment is confirmed by its owner';
  end if;
  insert into public.family_confirms (id, kind, owner_id, payer_id, shared_with, original) values (v_id, 'income', v_partner, v_me, v_partner, to_jsonb(v_income));
  delete from public.income_entries where id = p_id;
  insert into public.income_entries (id, user_id, category_id, account_id, source, description, expected_amount, actual_amount, expected_date, actual_date, status, notes)
  values (v_id, v_me, (select c.id from public.categories c where c.user_id = v_me and c.kind = 'income' and lower(trim(c.name)) = lower(trim(v_income.source)) limit 1),
    v_account, v_income.source, v_income.description, v_income.expected_amount, v_income.expected_amount, v_income.expected_date, least(v_income.expected_date, public.family_today()), 'received', v_income.notes);
end;
$fn$;

create or replace function public.restore_family_confirm(p_done family_confirms)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
as $fn$
declare
  v_original jsonb := p_done.original;
  v_expense public.expenses%rowtype;
  v_income public.income_entries%rowtype;
  v_plan public.planned_expenses%rowtype;
begin
  if p_done.kind <> 'emi' and v_original ->> 'user_id' is distinct from p_done.owner_id::text then
    raise exception 'You can no longer change this';
  end if;
  if p_done.kind = 'emi' or (v_original ->> 'recurring_rule_id' is not null
    and not exists (select 1 from public.recurring_rules r where r.id::text = v_original ->> 'recurring_rule_id')) then
    return;
  end if;
  if p_done.kind = 'plan' then
    v_plan := jsonb_populate_record(null::public.planned_expenses, v_original);
    insert into public.planned_expenses select v_plan.* on conflict do nothing;
    return;
  end if;
  if p_done.kind = 'part' then
    update public.expenses set amount = amount + (v_original ->> 'left')::numeric where id::text = v_original ->> 'id' and user_id = p_done.owner_id;
    return;
  end if;
  -- What it belonged to may be gone by now.
  v_original := v_original || jsonb_build_object(
    'category_id', (select c.id from public.categories c where c.id::text = v_original ->> 'category_id'),
    'account_id', (select m.account_id from public.account_members m where m.account_id::text = v_original ->> 'account_id' and m.user_id = p_done.owner_id));
  begin
    if p_done.kind = 'expense' then
      v_expense := jsonb_populate_record(null::public.expenses, v_original);
      insert into public.expenses select v_expense.*;
    else
      v_income := jsonb_populate_record(null::public.income_entries, v_original);
      insert into public.income_entries select v_income.*;
    end if;
  exception when integrity_constraint_violation then
    -- It is there already, or its card is gone. Deleting must still work.
    null;
  end;
end;
$fn$;

create or replace function public.family_ledger(p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
as $fn$
declare
  v_me uuid := auth.uid();
  v_partner uuid;
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_as_of date := least(public.family_today(), (date_trunc('month', p_month) + interval '1 month - 1 day')::date);
  v_link public.family_links%rowtype;
  v_head jsonb;
  -- Whether each of the two shares everything.
  v_mine_all boolean;
  v_theirs_all boolean;
  -- The current month also lists what still waits from earlier ones.
  v_current boolean := date_trunc('month', p_month) = date_trunc('month', public.family_today());
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  v_partner := public.family_partner(v_me);
  if v_partner is null then
    return null;
  end if;
  select * into v_link from public.family_links l
  where l.accepted_at is not null and l.ended_at is null and v_me in (l.inviter_id, l.invitee_id) limit 1;
  v_head := jsonb_build_object(
    -- Each keeps one color on both phones, so the two must agree on who comes first.
    'first', v_link.inviter_id = v_me,
    'agreed', case when v_link.inviter_id = v_me then v_link.inviter_agreed_on else v_link.invitee_agreed_on end is not null,
    'partnerAgreed', case when v_link.inviter_id = v_me then v_link.invitee_agreed_on else v_link.inviter_agreed_on end is not null);
  if not exists (select 1 from public.family_members(v_me)) then
    return v_head;
  end if;
  v_mine_all := public.family_everything(v_me);
  v_theirs_all := public.family_everything(v_partner);

  return v_head || (
    with chosen as (
      select s.id as share, s.user_id, s.account_id, s.card_id, s.loan_id, s.show_balance from public.family_shares s where s.user_id in (v_me, v_partner)
        and not exists (select 1 from public.loans l where l.id = s.loan_id and l.family_private)
    ), joint as (
      -- A joint account is always shared from the month it became joint. It belongs to both, and is listed once.
      select a.id as account_id, a.user_id as owner_id, m.user_id as member_id from public.account_members m join public.financial_accounts a on a.id = m.account_id
      where m.from_month <= v_start and m.user_id in (v_me, v_partner) and a.user_id in (v_me, v_partner)
    ), shares as (
      select c.share, c.user_id, c.account_id, c.card_id, c.loan_id, c.show_balance or j.account_id is not null as show_balance, true as listed, j.account_id is not null as joint
      from chosen c left join joint j on j.account_id = c.account_id
      union all
      select j.account_id, j.owner_id, j.account_id, null, null, true, true, true from joint j where not exists (select 1 from chosen c where c.account_id = j.account_id)
      union all
      select coalesce((select c.share from chosen c where c.account_id = j.account_id), j.account_id), j.member_id, j.account_id, null, null, true, false, true from joint j
    ), seen as materialized (
      select x.masked, e.id, e.user_id, e.name, e.notes, case when x.masked and e.payment_method <> 'credit_card' then t.shared else e.amount end as amount, e.card_id, e.payment_method = 'credit_card' as on_card, e.to_confirm, e.recurring_rule_id is not null as repeats,
        e.investment_id is not null as invests, e.added_by, e.billing_date, coalesce(e.due_date, e.billing_date) as due_on, e.due_date, coalesce(e.purchase_date, e.billing_date) as bought_on,
        -- Of a private one, only what shared accounts paid.
        case when x.masked then t.shared else t.paid end as paid,
        (select s.share from shares s where s.user_id = e.user_id and (s.card_id = e.card_id or (s.account_id = e.account_id and not x.masked)
          or s.account_id in (select p.account_id from public.expense_payments p where p.expense_id = e.id)) order by s.account_id = e.account_id desc nulls last limit 1) as share
      from public.family_expenses(v_me) x join public.expenses e on e.id = x.expense_id
      cross join lateral (select coalesce(sum(p.amount), 0) as paid, coalesce(sum(p.amount) filter (where p.account_id in (select s.account_id from shares s)), 0) as shared
        from public.expense_payments p where p.expense_id = e.id) t
    ), helped as (
      select f.id, f.user_id, f.owner_id, f.expense_id, f.loan_id, f.amount, f.paid_on, f.notes,
        coalesce((select e.name from public.expenses e where e.id = f.expense_id), (select l.name || ' EMI' from public.loans l where l.id = f.loan_id)) as type
      from public.family_payments f
      where f.owner_id in (v_me, v_partner) and f.user_id in (v_me, v_partner)
        and (exists (select 1 from seen where seen.id = f.expense_id and not seen.masked) or exists (select 1 from shares s where s.loan_id = f.loan_id))
    ), moves as (
      -- `known` is false when the money went to a card, loan, person or account that is not shared. Only its owner is told more
      -- than that it was a payment.
      select p.id, p.user_id, 'card-pay' as kind, 'Card bill payment' as type, c.name as note, p.amount, p.payment_date as day, false as income, coalesce(s.share, b.share) as share,
        b.share is null as counts, b.share is not null as known
      from public.card_statement_payments p
      join public.card_statements t on t.id = p.statement_id join public.credit_cards c on c.id = t.card_id
      left join shares s on s.account_id = p.account_id and s.user_id = p.user_id left join shares b on b.card_id = t.card_id
      where p.user_id in (v_me, v_partner) and not p.family_private and (s.share is not null or b.share is not null)
      union all
      select p.id, p.user_id, 'emi-pay', l.name || case p.kind when 'prepayment' then ' extra payment' when 'foreclosure' then ' closing payment' else ' EMI' end, '', p.amount, p.payment_date, false, coalesce(s.share, b.share), true, b.share is not null
      from public.loan_installment_payments p join public.loans l on l.id = p.loan_id
      left join shares s on s.account_id = p.account_id and s.user_id = p.user_id left join shares b on b.loan_id = p.loan_id
      where p.user_id in (v_me, v_partner) and not l.family_private and (s.share is not null or b.share is not null)
      union all
      select r.id, r.user_id, 'receivable', 'Lent', r.person_name, r.amount_lent, r.date_lent, false, s.share, false, case when r.user_id = v_me then v_mine_all else v_theirs_all end
      from public.receivables r join shares s on s.account_id = r.account_id and s.user_id = r.user_id where not r.family_private
      union all
      select r.id, r.user_id, 'repayment', 'Repayment received', v.person_name, r.amount, r.payment_date, true, s.share, false, case when r.user_id = v_me then v_mine_all else v_theirs_all end
      from public.receivable_repayments r join shares s on s.account_id = r.account_id and s.user_id = r.user_id join public.receivables v on v.id = r.receivable_id where not v.family_private
      union all
      -- Says only which shared account the money left or reached.
      select t.id, t.user_id, 'transfer', 'Transfer', case when g.share is null then 'Out of ' || a.name when f.share is null then 'Into ' || b.name else a.name || ' to ' || b.name end,
        t.amount, t.moved_on, false, coalesce(f.share, g.share), false, true
      from public.account_transfers t join public.financial_accounts a on a.id = t.from_account_id join public.financial_accounts b on b.id = t.to_account_id
      left join shares f on f.account_id = t.from_account_id and f.user_id = t.user_id left join shares g on g.account_id = t.to_account_id and g.user_id = t.user_id
      where t.user_id in (v_me, v_partner) and not t.family_private and coalesce(f.share, g.share) is not null
    ), spent as (
      select e.user_id, case when seen.masked then 'Private' else e.name end as type, p.amount
      from seen join public.expenses e on e.id = seen.id join public.expense_payments p on p.expense_id = e.id
      where not seen.on_card and p.payment_date between v_start and v_end and (not seen.masked or p.account_id in (select s.account_id from shares s))
      union all
      select seen.user_id, case when seen.masked then 'Private' else seen.name end, seen.amount from seen where seen.on_card and not seen.to_confirm and seen.bought_on between v_start and v_end
      union all
      select m.user_id, case when m.known then m.type else 'Other payment' end, m.amount from moves m where m.counts and m.day between v_start and v_end
      union all
      select h.user_id, h.type, h.amount from helped h where h.paid_on between v_start and v_end
    )
    select jsonb_build_object(
      'balanceOn', v_as_of,
      -- What the other person paid of the caller's, which the caller can take back.
      'taken', coalesce((select jsonb_agg(c.id order by c.id) from public.family_confirms c where c.owner_id = v_me and c.payer_id = v_partner), '[]'::jsonb),
      'entries', coalesce((
        select jsonb_agg(to_jsonb(r) order by r."on" desc, r.id) from (
          select seen.id, 'expense' as kind, seen.user_id = v_me as mine, case when seen.added_by in (v_me, v_partner) then seen.added_by else seen.user_id end = v_me as "byMe",
            case when seen.masked then 'Private' else seen.name end as type, case when seen.masked then '' else coalesce(seen.notes, '') end as note, public.money_text(seen.amount) as amount, public.money_text(seen.paid) as paid,
            case when seen.on_card then seen.bought_on else seen.billing_date end as "on", seen.billing_date as bill, seen.due_date as due, false as income, seen.on_card as "onCard", seen.share as item,
            seen.to_confirm as waiting, seen.repeats, seen.masked as private,
            seen.added_by is not distinct from v_me and seen.user_id = v_partner and not seen.repeats and not seen.invests as changeable
          from seen where (v_current and seen.to_confirm and seen.repeats and seen.paid = 0 and case when seen.on_card then seen.bought_on else seen.due_on end < v_start)
            or case when seen.on_card then seen.bought_on between v_start and v_end else seen.billing_date between v_start and v_end or seen.due_on between v_start and v_end end
          union all
          select i.id, 'income', i.user_id = v_me, case when i.added_by in (v_me, v_partner) then i.added_by else i.user_id end = v_me, i.source, coalesce(i.notes, ''), public.money_text(coalesce(i.actual_amount, i.expected_amount)),
            public.money_text(case when i.status = 'received' then coalesce(i.actual_amount, 0) else 0 end), coalesce(i.actual_date, i.expected_date), null, i.expected_date, true, false, s.share, i.to_confirm, i.recurring_rule_id is not null, false,
            i.added_by is not distinct from v_me and i.user_id = v_partner and i.recurring_rule_id is null and i.investment_id is null
          from public.income_entries i left join shares s on s.account_id = i.account_id and s.user_id = i.user_id
          where i.user_id in (v_me, v_partner) and not i.family_private and (s.share is not null or public.family_confirmed_with(i.id, i.user_id) or case when i.user_id = v_me then v_mine_all else v_theirs_all end)
            and (i.expected_date between v_start and v_end or i.actual_date between v_start and v_end
              or (v_current and i.to_confirm and i.recurring_rule_id is not null and i.status <> 'received' and i.expected_date < v_start))
          union all
          select m.id, case when m.told then m.kind else 'other' end, m.user_id = v_me, m.user_id = v_me, case when m.told then m.type when m.income then 'Other money in' else 'Other payment' end,
            case when m.told then m.note else '' end, public.money_text(m.amount), public.money_text(m.amount), m.day, null, null, m.income, false, m.share, false, false, false, false
          from (select moves.*, moves.known or moves.user_id = v_me as told from moves) m
          -- The payment of a shared loan's EMI is part of that EMI.
          where m.day between v_start and v_end and not (m.kind = 'emi-pay' and m.known and exists (select 1 from public.loan_installment_payments p where p.id = m.id and p.installment_id is not null))
          union all
          -- An EMI shows by its month, as in the ledger, when its loan is shared.
          select n.id, 'emi', n.user_id = v_me, n.user_id = v_me, l.name || ' EMI', '', public.money_text(n.emi_amount),
            public.money_text(coalesce((select sum(p.amount) from public.loan_installment_payments p where p.installment_id = n.id), 0)
              + coalesce((select sum(e.amount) from public.family_confirms c join public.expenses e on e.id = c.id where c.kind = 'emi' and c.owner_id = n.user_id and c.original ->> 'id' = n.id::text), 0)), n.due_date, null, n.due_date, false, false, s.share, false, true, false, false
          from public.loan_installments n join public.loans l on l.id = n.loan_id join shares s on s.loan_id = l.id
          where n.status <> 'foreclosed' and l.status = 'active' and n.due_date between v_start and v_end
        ) r), '[]'::jsonb),
      'helped', coalesce((select jsonb_agg(jsonb_build_object('id', h.id, 'byMe', h.user_id = v_me, 'expense', h.expense_id, 'loan', (select s.share from shares s where s.loan_id = h.loan_id),
          'type', h.type, 'note', coalesce(h.notes, ''), 'amount', public.money_text(h.amount), 'on', h.paid_on) order by h.paid_on desc, h.id)
        from helped h where h.paid_on between v_start and v_end or h.expense_id in (select seen.id from seen where seen.due_on between v_start and v_end)), '[]'::jsonb),
      'spent', coalesce((select jsonb_agg(jsonb_build_object('mine', t.user_id = v_me, 'type', t.type, 'amount', public.money_text(t.amount)) order by t.type, t.user_id)
        from (select user_id, type, sum(amount) as amount from spent group by user_id, type) t), '[]'::jsonb),
      'accounts', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'own', case when s.user_id = v_me or s.joint then a.id end, 'joint', s.joint, 'name', a.name, 'kind', a.kind, 'open', a.enabled,
          'balance', case when s.show_balance then public.money_text(public.family_account_balance(a.id, v_as_of)) end,
          'spent', public.money_text(case when s.joint then (select coalesce(sum(x.amount), 0) from public.account_members m cross join lateral public.account_user_moves(a.id, m.user_id) x where m.account_id = a.id and x.kind = 'spent' and x.day between v_start and v_end) else coalesce((select sum(p.amount) from public.expense_payments p join public.expenses e on e.id = p.expense_id where p.account_id = a.id and not e.family_private and e.payment_method <> 'credit_card' and p.payment_date between v_start and v_end), 0)
            + coalesce((select sum(m.amount) from moves m where m.share = s.share and m.kind in ('card-pay', 'emi-pay') and m.day between v_start and v_end), 0) end),
          'received', public.money_text(case when s.joint then (select coalesce(sum(x.amount), 0) from public.account_members m cross join lateral public.account_user_moves(a.id, m.user_id) x where m.account_id = a.id and x.kind = 'received' and x.day between v_start and v_end) else coalesce((select sum(i.actual_amount) from public.income_entries i where i.account_id = a.id and not i.family_private and i.status = 'received' and i.actual_date between v_start and v_end), 0)
            + coalesce((select sum(m.amount) from moves m where m.share = s.share and m.kind = 'repayment' and m.day between v_start and v_end), 0) end)) order by a.name, s.share)
        from shares s join public.financial_accounts a on a.id = s.account_id where s.listed), '[]'::jsonb),
      'cards', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'own', case when s.user_id = v_me then c.id end, 'name', c.name, 'bank', c.bank, 'open', c.enabled, 'billingDay', c.billing_day, 'dueDay', c.due_day,
          'owed', case when s.show_balance then public.money_text(public.family_card_owed(c.id, v_as_of)) end,
          'purchases', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'amount', public.money_text(e.amount), 'purchaseDate', coalesce(e.purchase_date, e.billing_date), 'billingDate', e.billing_date, 'dueDate', coalesce(e.due_date, e.billing_date)) order by e.id)
            from (
              select e.id, e.amount, e.purchase_date, e.billing_date, e.due_date from public.expenses e where e.card_id = c.id and e.payment_method = 'credit_card' and not e.family_private and not (e.to_confirm and e.recurring_rule_id is not null)
              union all
              -- The bill counts private ones too, so they are given as one sum for each bill.
              select md5(s.share::text || e.billing_date::text || coalesce(e.due_date, e.billing_date)::text)::uuid, sum(e.amount), e.billing_date, e.billing_date, coalesce(e.due_date, e.billing_date)
              from public.expenses e where e.card_id = c.id and e.payment_method = 'credit_card' and e.family_private and not (e.to_confirm and e.recurring_rule_id is not null) group by e.billing_date, coalesce(e.due_date, e.billing_date)
            ) e), '[]'::jsonb),
          'payments', coalesce((select jsonb_agg(jsonb_build_object('amount', public.money_text(p.amount), 'on', p.day) order by p.day, p.id) from (
              select p.id::text as id, p.amount, p.payment_date as day from public.card_statement_payments p join public.card_statements t on t.id = p.statement_id where t.card_id = c.id and not p.family_private
              union all
              -- Private ones still settle their bill, so they are given as one sum for each month, without the day.
              select 'private', sum(p.amount), least((date_trunc('month', p.payment_date) + interval '1 month - 1 day')::date, public.family_today()) from public.card_statement_payments p join public.card_statements t on t.id = p.statement_id where t.card_id = c.id and p.family_private group by date_trunc('month', p.payment_date)
            ) p), '[]'::jsonb),
          'statements', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'month', u.month, 'statementDate', u.statement_date, 'dueDate', u.due_date, 'amountDue', public.money_text(u.amount_due)) order by u.month) from public.statement_uploads u where u.card_id = c.id), '[]'::jsonb)
          ) order by c.name, s.share)
        from shares s join public.credit_cards c on c.id = s.card_id), '[]'::jsonb),
      'loans', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'own', case when s.user_id = v_me then l.id end, 'name', l.name) order by l.name, s.share)
        from shares s join public.loans l on l.id = s.loan_id where l.status = 'active'), '[]'::jsonb)
    ));
end;
$fn$;

create or replace function public.backup_sections()
 RETURNS TABLE(place integer, section text, source text, parent text, parent_column text, same text[])
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
as $fn$
  select s.* from (values
    (1, 'categories', 'categories', null, null, null::text[]),
    (2, 'people', 'people', null, null, null),
    (3, 'tags', 'tags', null, null, null),
    (4, 'accounts', 'financial_accounts', null, null, null),
    (5, 'cards', 'credit_cards', null, null, null),
    (6, 'pots', 'savings_pots', null, null, null),
    (7, 'investments', 'investments', null, null, null),
    (8, 'investment_values', 'investment_values', 'investments', 'investment_id', null),
    (9, 'pot_history', 'pot_moves', 'pots', 'pot_id', null),
    (10, 'recurring', 'recurring_rules', null, null, null),
    (11, 'expenses', 'expenses', null, null, array['name', 'amount', 'billing_date', 'purchase_date', 'payment_method', 'account_id', 'card_id', 'person_name']),
    (12, 'expense_payments', 'expense_payments', 'expenses', 'expense_id', null),
    (13, 'income', 'income_entries', null, null, array['source', 'expected_amount', 'expected_date', 'account_id']),
    (14, 'loans', 'loans', null, null, null),
    (15, 'loan_emis', 'loan_installments', 'loans', 'loan_id', null),
    (16, 'loan_payments', 'loan_installment_payments', 'loans', 'loan_id', null),
    (17, 'card_payments', 'card_statements', null, null, array['card_id', 'statement_date', 'due_date', 'total_due']),
    (18, 'card_payment_parts', 'card_statement_payments', 'card_payments', 'statement_id', null),
    (19, 'money_lent', 'receivables', null, null, array['person_name', 'amount_lent', 'date_lent', 'account_id']),
    (20, 'repayments', 'receivable_repayments', 'money_lent', 'receivable_id', null),
    (21, 'transfers', 'account_transfers', null, null, array['from_account_id', 'to_account_id', 'amount', 'moved_on']),
    -- After the expenses, so that a bill keeps its amount when its purchases are added back.
    (22, 'statements', 'statement_uploads', null, null, null),
    (23, 'coming_up', 'planned_expenses', null, null, array['note', 'month', 'amount']),
    (24, 'opening_balances', 'month_opening_balances', null, null, null),
    (25, 'category_limits', 'category_limits', null, null, null),
    (26, 'joint_history', 'joint_past', 'accounts', 'account_id', null)
  ) as s (place, section, source, parent, parent_column, same)
  where to_regclass('public.' || s.source) is not null
$fn$;

create or replace function public.ledger_backup()
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
as $fn$
declare
  v_me uuid := auth.uid();
  v_section record;
  v_rows jsonb;
  v_data jsonb := '{}';
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  for v_section in select * from public.backup_sections() order by place loop
    -- Who else added or confirmed an entry is about their account, not this ledger. The name it shows is kept.
    execute format('select coalesce(jsonb_agg(to_jsonb(t) - array[''user_id'', ''added_by'', ''confirmed_by'']), ''[]''::jsonb) from public.%I t where t.user_id = $1', v_section.source)
      into v_rows using v_me;
    if v_section.section = 'accounts' then
      -- An account this person joined belongs to the other one. Here it is a closed account that holds this person's entries.
      v_rows := v_rows || coalesce((select jsonb_agg(to_jsonb(a) - array['user_id'] || jsonb_build_object('joint', true)) from (
        select (jsonb_populate_record(null::public.financial_accounts, to_jsonb(m) || jsonb_build_object('opening_balance', 0, 'enabled', false, 'joint_from', m.id, 'created_at', now(), 'updated_at', now()))).*
        from public.my_accounts() m where m.user_id <> v_me) a), '[]'::jsonb);
    elsif v_section.section = 'joint_history' then
      v_rows := v_rows || public.joint_totals();
    end if;
    v_data := v_data || jsonb_build_object(v_section.section, v_rows);
  end loop;
  return jsonb_build_object(
    'app', 'ledger',
    'version', 1,
    'made_at', now(),
    'ledger', v_me,
    'username', (select username from public.profiles where id = v_me),
    'everyday_spending', (select everyday_spending from public.dashboard_preferences where user_id = v_me),
    'data', v_data
  )::text;
end;
$fn$;

create or replace function public.import_backup(p_file text, p_save boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
as $fn$
declare
  v_me uuid := auth.uid();
  v_file jsonb;
  v_own boolean;
  v_in_use boolean;
  v_section record;
  v_rows jsonb;
  v_total integer;
  v_columns text[];
  v_ids text[];
  v_has_id boolean;
  -- Categories and tags in the file that go by another id here, because this ledger already has one of that name or has
  -- merged that category.
  v_here jsonb := '{}';
  -- The categories of them that are merged into another one here.
  v_merged jsonb := '{}';
  -- What was added so far, by section: an object with the new ids as its keys.
  v_new jsonb := '{}';
  v_parents jsonb;
  v_count integer;
  v_added_ids jsonb;
  v_added jsonb := '{}';
  v_kept jsonb := '{}';
  v_joint uuid;
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;
  begin
    v_file := p_file::jsonb;
  exception when others then
    raise exception 'This is not a Ledger backup';
  end;
  if v_file ->> 'app' is distinct from 'ledger' or v_file ->> 'version' is distinct from '1' or jsonb_typeof(v_file -> 'data') is distinct from 'object' or v_file ->> 'ledger' is null then
    raise exception 'This is not a Ledger backup';
  end if;
  -- A second tap waits, and then finds everything there.
  perform pg_advisory_xact_lock(hashtextextended('import_backup ' || v_me, 0));
  v_own := v_file ->> 'ledger' = v_me::text;
  -- A joint account this person no longer shares. Their entries go to the closed account they were left with, or to a new one.
  if v_own and jsonb_typeof(v_file -> 'data' -> 'accounts') = 'array' then
    for v_joint in select (f.r ->> 'id')::uuid from jsonb_array_elements(v_file -> 'data' -> 'accounts') as f (r) where f.r ->> 'joint' = 'true' loop
      continue when exists (select 1 from public.my_accounts() a where a.id = v_joint);
      v_file := replace(v_file::text, v_joint::text, coalesce((select a.id from public.my_accounts() a where a.joint_from = v_joint order by a.id limit 1), md5(v_me::text || v_joint::text)::uuid)::text)::jsonb;
    end loop;
  end if;
  v_in_use := exists (select 1 from public.financial_accounts where user_id = v_me) or exists (select 1 from public.credit_cards where user_id = v_me)
    or exists (select 1 from public.expenses where user_id = v_me) or exists (select 1 from public.income_entries where user_id = v_me)
    or exists (select 1 from public.investments where user_id = v_me) or exists (select 1 from public.loans where user_id = v_me);

  begin
    -- Read by the triggers below, which would otherwise date what is added today.
    perform set_config('ledger.importing', 'on', true);

    for v_section in select * from public.backup_sections() order by place loop
      v_rows := coalesce(v_file -> 'data' -> v_section.section, '[]'::jsonb);
      if jsonb_typeof(v_rows) <> 'array' then
        raise exception 'This is not a Ledger backup';
      end if;
      v_total := jsonb_array_length(v_rows);
      continue when v_total = 0;

      -- Only columns that both the file and this database have, so a file from before a column was added still works.
      select array_agg(a.attname::text), coalesce(array_agg(a.attname::text) filter (where a.atttypid = 'uuid'::regtype), '{}'), coalesce(bool_or(a.attname = 'id'), false)
        into v_columns, v_ids, v_has_id
      from pg_attribute a
      where a.attrelid = ('public.' || quote_ident(v_section.source))::regclass and a.attnum > 0 and not a.attisdropped
        and a.attname not in ('user_id', 'added_by', 'confirmed_by') and v_rows -> 0 ? a.attname::text;
      if v_columns is null then
        raise exception 'This is not a Ledger backup';
      end if;

      if v_section.section = 'categories' then
        -- merged_into is read this way because a later file adds it.
        select coalesce(jsonb_object_agg(f.r ->> 'id', coalesce(c.merged_into, c.id::text)), '{}'), coalesce(jsonb_object_agg(f.r ->> 'id', true) filter (where c.merged_into is not null), '{}')
          into v_here, v_merged
        from jsonb_array_elements(v_rows) as f (r)
        cross join lateral (
          select c.id, to_jsonb(c) ->> 'merged_into' as merged_into, v_own and c.id::text = f.r ->> 'id' as is_it
          from public.categories c
          where c.user_id = v_me and ((v_own and c.id::text = f.r ->> 'id') or (c.kind = f.r ->> 'kind' and lower(trim(c.name)) = lower(trim(f.r ->> 'name'))))
          order by v_own and c.id::text = f.r ->> 'id' desc, c.name = f.r ->> 'name' desc, c.id limit 1
        ) c
        where not c.is_it or c.merged_into is not null;
        select coalesce(jsonb_agg(f.r || '{"is_system": false}'), '[]') into v_rows from jsonb_array_elements(v_rows) as f (r) where not v_here ? (f.r ->> 'id');
      elsif v_section.section = 'tags' then
        select v_here || coalesce(jsonb_object_agg(f.r ->> 'id', t.id), '{}') into v_here
        from jsonb_array_elements(v_rows) as f (r) join public.tags t on t.user_id = v_me and lower(trim(t.name)) = lower(trim(f.r ->> 'name'))
        where not (v_own and exists (select 1 from public.tags k where k.user_id = v_me and k.id::text = f.r ->> 'id'));
        select coalesce(jsonb_agg(f.r), '[]') into v_rows from jsonb_array_elements(v_rows) as f (r) where not v_here ? (f.r ->> 'id');
      elsif v_section.section = 'people' then
        select coalesce(jsonb_agg(f.r), '[]') into v_rows from jsonb_array_elements(v_rows) as f (r)
        where not exists (select 1 from public.people p where p.user_id = v_me and lower(trim(p.name)) = lower(trim(f.r ->> 'name')));
      elsif v_section.section = 'opening_balances' and v_in_use and not v_own then
        -- These say what all accounts of the other ledger held together, which is not true of the two combined.
        v_rows := '[]';
      elsif v_section.section = 'category_limits' then
        -- Merging a category drops its limit.
        select coalesce(jsonb_agg(f.r), '[]') into v_rows from jsonb_array_elements(v_rows) as f (r) where not v_merged ? (f.r ->> 'category_id');
      end if;

      if not v_own or (v_ids && array['category_id', 'merged_into', 'tag_id'] and v_here <> '{}') then
        select coalesce(jsonb_agg(f.r || coalesce((
          select jsonb_object_agg(e.key, case
            when e.key in ('category_id', 'merged_into', 'tag_id') and v_here ? e.value then v_here ->> e.value
            when v_own then e.value
            else md5(v_me::text || e.value)::uuid::text end)
          from jsonb_each_text(f.r) e where e.key = any (v_ids) and e.value is not null), '{}')), '[]')
          into v_rows from jsonb_array_elements(v_rows) as f (r);
      end if;

      if v_section.section = 'category_limits' then
        -- A limit holds until the next one, so older ones from the file would change the limits a category has here.
        select coalesce(jsonb_agg(f.r), '[]') into v_rows from jsonb_array_elements(v_rows) as f (r)
        where not exists (select 1 from public.category_limits l where l.user_id = v_me and l.category_id::text = f.r ->> 'category_id');
      end if;

      if v_section.parent is not null then
        v_parents := coalesce(v_new -> v_section.parent, '{}');
        select coalesce(jsonb_agg(f.r), '[]') into v_rows from jsonb_array_elements(v_rows) as f (r) where v_parents ? (f.r ->> v_section.parent_column);
      end if;
      if v_section.section in ('expenses', 'income') then
        -- A recurring entry that is still here adds its own entries to confirm, so an older one would be a second one.
        v_parents := coalesce(v_new -> 'recurring', '{}');
        select coalesce(jsonb_agg(f.r), '[]') into v_rows from jsonb_array_elements(v_rows) as f (r)
        where not (coalesce((f.r ->> 'to_confirm')::boolean, false) and f.r ->> 'recurring_rule_id' is not null and not v_parents ? (f.r ->> 'recurring_rule_id'));
      end if;

      if v_has_id then
        execute format('select coalesce(jsonb_agg(f.r), ''[]'') from jsonb_array_elements($1) as f (r) where not exists (select 1 from public.%I t where t.user_id = $2 and t.id = (f.r ->> ''id'')::uuid)', v_section.source)
          into v_rows using v_rows, v_me;
      end if;
      if v_section.same is not null and v_rows <> '[]' then
        -- Each entry that is only in the ledger stands in for one just like it in the file.
        execute format($sql$
          with theirs as (
            select f.r, (select jsonb_agg(coalesce(f.r -> c.name, 'null') order by c.place) from unnest($3) with ordinality as c (name, place)) as what from jsonb_array_elements($1) as f (r)
          ), numbered as (
            select r, what, row_number() over (partition by what order by r ->> 'id') as place from theirs
          ), here as (
            select w.what, count(*) as many
            from public.%I t
            cross join lateral (select jsonb_agg(coalesce(to_jsonb(t) -> c.name, 'null') order by c.place) as what from unnest($3) with ordinality as c (name, place)) w
            where t.user_id = $2 and not $4 ? t.id::text
            group by w.what
          )
          select coalesce(jsonb_agg(n.r), '[]') from numbered n left join here h on h.what = n.what where n.place > coalesce(h.many, 0)
        $sql$, v_section.source)
          into v_rows using v_rows, v_me, v_section.same, (
            select coalesce(jsonb_object_agg(case when v_own then f.r ->> 'id' else md5(v_me::text || (f.r ->> 'id'))::uuid::text end, true), '{}')
            from jsonb_array_elements(v_file -> 'data' -> v_section.section) as f (r) where f.r ->> 'id' is not null);
      end if;

      execute format(
        'with added as (insert into public.%1$I (user_id, %2$s) select $2, %2$s from jsonb_populate_recordset(null::public.%1$I, $1) on conflict do nothing returning %3$s as id) select count(*), coalesce(jsonb_object_agg(id, true) filter (where id is not null), ''{}'') from added',
        v_section.source, (select string_agg(quote_ident(c), ', ') from unnest(v_columns) as c), case when v_has_id then 'id::text' else 'null::text' end)
        into v_count, v_added_ids using v_rows, v_me;
      v_new := v_new || jsonb_build_object(v_section.section, v_added_ids);
      v_added := v_added || jsonb_build_object(v_section.section, v_count);
      if v_section.parent is null then
        v_kept := v_kept || jsonb_build_object(v_section.section, v_total - v_count);
      end if;
    end loop;

    update public.dashboard_preferences set everyday_spending = (v_file ->> 'everyday_spending')::numeric
    where user_id = v_me and everyday_spending is null and v_file ->> 'everyday_spending' is not null;

    perform set_config('ledger.importing', '', true);
    if not p_save then
      raise sqlstate 'LG001';
    end if;
  exception when sqlstate 'LG001' then
    null;
  end;
  return jsonb_build_object('saved', p_save, 'same_ledger', v_own, 'in_use', v_in_use, 'added', v_added, 'kept', v_kept);
end;
$fn$;

do $$
declare
  v_name text;
begin
  -- Nobody can call these directly.
  foreach v_name in array array['add_account_owner()', 'account_user_moves(uuid, uuid)', 'account_gaps(uuid)', 'joint_tell(uuid, uuid, uuid, jsonb, jsonb)', 'joint_entry_state(text, jsonb, jsonb)',
    'note_joint_entry()', 'end_joint(uuid, uuid)', 'leave_joint_accounts()', 'keep_joint_account()'] loop
    execute 'revoke all on function public.' || v_name || ' from public, anon, authenticated';
  end loop;
  foreach v_name in array array['my_accounts()', 'joint_moves()', 'joint_outlook(date, date)', 'joint_half(date)', 'joint_entries(uuid, date)', 'joint_same_entry(uuid, numeric, date, boolean)', 'invite_joint(uuid, text)',
    'cancel_joint_invite(uuid)', 'answer_joint_invite(uuid, boolean)', 'stop_joint(uuid)', 'joint_status()', 'joint_notes_seen(uuid[])', 'joint_totals()'] loop
    execute 'revoke all on function public.' || v_name || ' from public, anon';
    execute 'grant execute on function public.' || v_name || ' to authenticated';
  end loop;
end $$;

notify pgrst, 'reload schema';
