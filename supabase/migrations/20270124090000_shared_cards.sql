-- Shared credit cards: one card that two people use, with one limit and one bill. A purchase stays in the ledger of whoever
-- added it, and the bill counts both. The publish workflow runs this. By hand, paste it into the Supabase SQL editor after
-- every earlier file. Running it twice is harmless. Nothing changes for a card until its owner invites someone and they accept.

do $$
begin
  if to_regprocedure('public.joint_status()') is null then
    raise exception using message = 'Run this file before this one: 20270122090000_joint_accounts.sql';
  end if;
end $$;

-- Who can use each card: its owner, and the person it is shared with. There is no access to this table.
create table if not exists public.card_members (
  card_id uuid not null references public.credit_cards (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- Null for the owner. The other person sees entries from this month on, and one amount for everything before it on each bill.
  from_month date check (extract(day from from_month) = 1),
  -- Who pays the bill, kept with the person it is shared with. An account only counts while it is joint between the two.
  payer text not null default 'owner' check (payer in ('owner', 'partner', 'account')),
  pay_account uuid,
  joined_at timestamptz not null default now(),
  primary key (card_id, user_id)
);
create unique index if not exists card_members_owner_idx on public.card_members (card_id) where from_month is null;
-- Two people only.
create unique index if not exists card_members_partner_idx on public.card_members (card_id) where from_month is not null;
create index if not exists card_members_user_idx on public.card_members (user_id);

create or replace function public.add_card_owner()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  insert into public.card_members (card_id, user_id) values (new.id, new.user_id) on conflict do nothing;
  return null;
end;
$fn$;
drop trigger if exists cards_a_owner on public.credit_cards;
create trigger cards_a_owner after insert on public.credit_cards
for each row execute function public.add_card_owner();
insert into public.card_members (card_id, user_id) select id, user_id from public.credit_cards on conflict do nothing;

-- The shared card that a closed one was made from, for the person who left it. Their own purchases moved here.
alter table public.credit_cards add column if not exists joint_from uuid;

-- Entries name a member of the card, where they used to name its owner.
do $$
declare
  v record;
begin
  for v in select * from (values
    ('expenses', 'expenses_card_user_fk', ''),
    ('recurring_rules', 'recurring_card_user_fk', ''),
    ('card_statements', 'statements_card_user_fk', ' on delete cascade')
  ) as f (tab, name, gone) loop
    if exists (select 1 from pg_constraint where conname = v.name and conrelid = ('public.' || v.tab)::regclass and confrelid <> 'public.card_members'::regclass) then
      execute format('alter table public.%I drop constraint %I', v.tab, v.name);
      execute format('alter table public.%I add constraint %I foreign key (card_id, user_id) references public.card_members (card_id, user_id)%s', v.tab, v.name, v.gone);
    end if;
  end loop;
end $$;
create index if not exists expenses_card_idx on public.expenses (card_id) where card_id is not null;
create index if not exists card_statements_card_idx on public.card_statements (card_id);

-- What someone who no longer shares a card had bought and paid on it, without details.
create table if not exists public.card_past (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  card_id uuid not null,
  name text,
  kind text not null check (kind in ('bought', 'paid')),
  amount numeric(14,2) not null check (amount > 0),
  day date not null,
  -- The bill it was on. Null for a payment.
  billed_on date,
  due_on date,
  created_at timestamptz not null default now(),
  check ((kind = 'bought') = (billed_on is not null and due_on is not null)),
  foreign key (card_id, user_id) references public.credit_cards (id, user_id) on delete cascade
);
create index if not exists card_past_card_idx on public.card_past (card_id, day);
create index if not exists card_past_user_idx on public.card_past (user_id);
drop trigger if exists card_past_user on public.card_past;
create trigger card_past_user before insert on public.card_past
for each row execute function public.set_user_id();

do $$
declare
  v_table text;
begin
  foreach v_table in array array['card_members', 'card_past'] loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('alter table public.%I force row level security', v_table);
    execute format('revoke all on public.%I from public, anon, authenticated', v_table);
    execute format('drop policy if exists approved_accounts_only on public.%I', v_table);
    execute format('create policy approved_accounts_only on public.%I as restrictive for all to authenticated using ((select public.account_approved())) with check ((select public.account_approved()))', v_table);
  end loop;
end $$;
-- A backup holds these amounts, so their owner can read them and add them back.
drop policy if exists card_past_own on public.card_past;
create policy card_past_own on public.card_past for all to authenticated
using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert on public.card_past to authenticated;

-- An invite and a note under the bell are about an account or a card.
alter table public.joint_invites alter column account_id drop not null;
alter table public.joint_invites add column if not exists card_id uuid references public.credit_cards (id) on delete cascade;
alter table public.joint_invites add column if not exists payer text check (payer in ('owner', 'partner', 'account'));
alter table public.joint_invites add column if not exists pay_account uuid;
alter table public.joint_invites drop constraint if exists joint_invites_item;
alter table public.joint_invites add constraint joint_invites_item check (num_nonnulls(account_id, card_id) = 1 and (card_id is null or payer is not null));
create index if not exists joint_invites_card_idx on public.joint_invites (card_id) where card_id is not null;
alter table public.joint_notes add column if not exists card_id uuid references public.credit_cards (id) on delete cascade;
create index if not exists joint_notes_card_idx on public.joint_notes (card_id) where card_id is not null;

-- The cards the caller can use. `pays` says who pays the bill of a shared one: 'me', 'partner' or 'account'. `special` is true for
-- every card that this file works out, which is one that is or was shared. All others are worked out as before.
create or replace function public.my_cards()
returns table (id uuid, user_id uuid, name text, bank text, credit_limit numeric, billing_day integer, due_day integer, enabled boolean, last_four text, joint_from uuid,
  partner uuid, partner_name text, joint_since date, pays text, pay_account uuid, special boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select c.id, c.user_id, c.name, c.bank, c.credit_limit, c.billing_day, c.due_day, c.enabled, c.last_four, c.joint_from,
    o.user_id, coalesce(nullif(trim(p.display_name), ''), p.username), j.from_month,
    case when j.card_id is null then 'me' when t.ok then 'account' when (j.payer = 'partner') = (j.user_id = m.user_id) then 'me' else 'partner' end,
    case when t.ok then j.pay_account end,
    c.joint_from is not null or j.card_id is not null or exists (select 1 from public.card_past h where h.card_id = c.id)
  from public.card_members m
  join public.credit_cards c on c.id = m.card_id
  left join public.card_members j on j.card_id = m.card_id and j.from_month is not null
  left join public.card_members o on o.card_id = m.card_id and o.user_id <> m.user_id
  left join public.profiles p on p.id = o.user_id
  left join lateral (
    select true as ok from public.financial_accounts a where j.payer = 'account' and a.id = j.pay_account and a.enabled
      and (select count(*) from public.account_members x where x.account_id = a.id and x.user_id in (c.user_id, j.user_id)) = 2
  ) t on true
  where m.user_id = auth.uid() and public.account_approved();
$fn$;

-- Everything that makes up the bills of one card, by everyone. Once a bill has an amount entered, that amount is the bill, as in
-- counted_card_purchases: its purchases count up to it, and what they do not explain is a 'gap'. What waits to be confirmed is left
-- out, apart from that of `p_waiting`.
create or replace function public.card_pieces(p_card uuid, p_waiting uuid)
returns table (piece_id uuid, user_id uuid, kind text, bought_on date, billed_on date, due_on date, amount numeric, counted numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with pieces as (
    select e.id, e.user_id, 'entry' as kind, coalesce(e.purchase_date, e.billing_date) as bought_on, e.billing_date as billed_on, coalesce(e.due_date, e.billing_date) as due_on, e.amount::numeric as amount
    from public.expenses e
    where e.card_id = p_card and e.payment_method = 'credit_card' and (e.user_id = p_waiting or not (e.to_confirm and e.recurring_rule_id is not null))
    union all
    select h.id, null, 'past', h.day, h.billed_on, h.due_on, h.amount from public.card_past h where h.card_id = p_card and h.kind = 'bought'
  ), bills as (
    select u.id, u.month, u.statement_date, u.due_date, least(u.statement_date, (u.entered_at at time zone 'Asia/Kolkata')::date) as known_on,
      u.amount_due + coalesce((
        select sum(e.amount) from public.expenses e
        where e.card_id = p_card and e.user_id = p_waiting and e.payment_method = 'credit_card' and e.to_confirm and e.recurring_rule_id is not null
          and date_trunc('month', coalesce(e.due_date, e.billing_date))::date = u.month
          and e.created_at > u.entered_at and (e.created_at at time zone 'Asia/Kolkata')::date < u.statement_date
      ), 0) as amount
    from public.statement_uploads u where u.card_id = p_card
  ), ordered as (
    select p.*, coalesce(sum(p.amount) over (partition by date_trunc('month', p.due_on) order by p.billed_on, p.bought_on, p.id rows between unbounded preceding and 1 preceding), 0) as before
    from pieces p
  )
  select o.id, o.user_id, o.kind, o.bought_on, o.billed_on, o.due_on, o.amount, case when b.id is null then o.amount else greatest(least(o.amount, b.amount - o.before), 0) end
  from ordered o left join bills b on b.month = date_trunc('month', o.due_on)::date
  union all
  select b.id, null, 'gap', b.known_on, b.statement_date, b.due_date, g.missing, g.missing
  from bills b cross join lateral (select b.amount - coalesce((select sum(p.amount) from pieces p where date_trunc('month', p.due_on)::date = b.month), 0) as missing) g
  where g.missing > 0;
$fn$;

-- Every payment of one card's bills, by everyone.
create or replace function public.card_paid(p_card uuid)
returns table (payment_id uuid, user_id uuid, day date, amount numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select p.id, p.user_id, p.payment_date, p.amount::numeric from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id where s.card_id = p_card
  union all
  select h.id, null, h.day, h.amount from public.card_past h where h.card_id = p_card and h.kind = 'paid';
$fn$;

-- The same pieces with what is still owed on each on a day. A payment clears what is due first, and only what was billed by then,
-- as in card_purchase_balances.
create or replace function public.card_walk(p_card uuid, p_as_of date, p_waiting uuid)
returns table (piece_id uuid, user_id uuid, kind text, bought_on date, billed_on date, due_on date, amount numeric, counted numeric, owed numeric)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
#variable_conflict use_column
declare
  v_ids uuid[];
  v_users uuid[];
  v_kinds text[];
  v_bought date[];
  v_bills date[];
  v_dues date[];
  v_amounts numeric[];
  v_counted numeric[];
  v_owed numeric[];
  v_payment record;
  v_left numeric;
  v_used numeric;
begin
  select array_agg(c.piece_id order by c.due_on, c.billed_on, c.piece_id), array_agg(c.user_id order by c.due_on, c.billed_on, c.piece_id), array_agg(c.kind order by c.due_on, c.billed_on, c.piece_id),
    array_agg(c.bought_on order by c.due_on, c.billed_on, c.piece_id), array_agg(c.billed_on order by c.due_on, c.billed_on, c.piece_id), array_agg(c.due_on order by c.due_on, c.billed_on, c.piece_id),
    array_agg(c.amount order by c.due_on, c.billed_on, c.piece_id), array_agg(c.counted order by c.due_on, c.billed_on, c.piece_id)
  into v_ids, v_users, v_kinds, v_bought, v_bills, v_dues, v_amounts, v_counted
  from public.card_pieces(p_card, p_waiting) c;
  if v_ids is null then
    return;
  end if;
  v_owed := v_counted;
  for v_payment in select d.day as paid_on, d.amount as paid_amount from public.card_paid(p_card) d where d.day <= p_as_of order by d.day, d.payment_id loop
    v_left := v_payment.paid_amount;
    for i in 1 .. array_length(v_ids, 1) loop
      exit when v_left <= 0;
      continue when v_bills[i] > v_payment.paid_on;
      v_used := least(v_owed[i], v_left);
      v_owed[i] := v_owed[i] - v_used;
      v_left := v_left - v_used;
    end loop;
  end loop;
  return query select * from unnest(v_ids, v_users, v_kinds, v_bought, v_bills, v_dues, v_amounts, v_counted, v_owed);
end;
$fn$;

-- What is owed on the caller's shared cards, and how much of it is theirs to pay, which is null on a day they did not use the card
-- yet. Bills due before a card was shared stay with its owner. One that a joint account pays is for both.
create or replace function public.shared_card_dues(p_as_of date, p_waiting boolean)
returns table (card_id uuid, bought_on date, due_on date, owed numeric, mine boolean, half boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select c.id, w.bought_on, w.due_on, w.owed,
    case when c.partner is null then true when p_as_of < c.joint_since or w.due_on < c.joint_since then c.user_id = auth.uid() else c.pays <> 'partner' end,
    c.partner is not null and p_as_of >= c.joint_since and w.due_on >= c.joint_since and c.pays = 'account'
  from public.my_cards() c cross join lateral public.card_walk(c.id, p_as_of, case when p_waiting then auth.uid() end) w
  where c.special and c.joint_from is null and w.owed > 0 and (c.user_id = auth.uid() or p_as_of >= c.joint_since);
$fn$;

-- What is unpaid of the bills due in a range that the caller is to pay, on shared cards.
create or replace function public.shared_card_unpaid(p_from date, p_to date, p_as_of date, p_waiting boolean)
returns numeric
language sql
stable
set search_path = public, pg_temp
as $fn$
  select coalesce(sum(d.owed), 0) from public.shared_card_dues(p_as_of, p_waiting) d where d.mine and d.due_on between coalesce(p_from, '-infinity') and p_to;
$fn$;

-- The purchases and payments on the caller's shared cards that the bills are worked out from, without names. For someone who joined,
-- what was bought before their first month is one amount on each bill, and bills due before it have only what was left to pay.
create or replace function public.shared_card_purchases()
returns table (id uuid, card_id uuid, amount numeric, billing_date date, due_date date, day date)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with mine as (
    select c.id, c.user_id = auth.uid() as owns, c.joint_since - 1 as before from public.my_cards() c where c.special and c.joint_from is null
  )
  select p.piece_id, m.id, p.amount, p.billed_on, p.due_on, p.bought_on
  from mine m cross join lateral public.card_pieces(m.id, null) p where m.owns and p.kind <> 'gap'
  union all
  select p.piece_id, m.id, p.amount, p.billed_on, p.due_on, p.bought_on
  from mine m cross join lateral public.card_pieces(m.id, null) p
  where not m.owns and p.kind <> 'gap' and p.due_on > m.before and (p.bought_on > m.before or p.user_id = auth.uid())
  union all
  select md5(m.id::text || p.billed_on::text || p.due_on::text)::uuid, m.id, sum(p.amount), p.billed_on, p.due_on, least(m.before, p.billed_on)
  from mine m cross join lateral public.card_pieces(m.id, null) p
  where not m.owns and p.kind <> 'gap' and p.due_on > m.before and p.bought_on <= m.before and p.user_id is distinct from auth.uid()
  group by m.id, m.before, p.billed_on, p.due_on
  union all
  select case when p.user_id = auth.uid() then p.piece_id else md5(m.id::text || p.billed_on::text || p.due_on::text)::uuid end, m.id, sum(p.owed), p.billed_on, p.due_on, least(m.before, p.billed_on)
  from mine m cross join lateral public.card_walk(m.id, m.before, null) p
  where not m.owns and p.due_on <= m.before
  group by 1, m.id, m.before, p.billed_on, p.due_on
  having sum(p.owed) > 0 or bool_or(p.user_id = auth.uid());
$fn$;

create or replace function public.shared_card_payments()
returns table (card_id uuid, amount numeric, payment_date date, partner boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with mine as (
    select c.id, c.user_id = auth.uid() as owns, c.joint_since - 1 as before from public.my_cards() c where c.special and c.joint_from is null
  )
  select m.id, p.amount, p.day, coalesce(p.user_id <> auth.uid(), false) from mine m cross join lateral public.card_paid(m.id) p where m.owns or p.day > m.before
  union all
  select m.id, sum(w.counted - w.owed), m.before, false from mine m cross join lateral public.card_walk(m.id, m.before, null) w
  where not m.owns and w.due_on > m.before group by m.id, m.before having sum(w.counted - w.owed) > 0;
$fn$;

-- The bills entered by the owner of a card, for the person it is shared with.
create or replace function public.shared_card_bills()
returns setof public.statement_uploads
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select u.* from public.my_cards() c join public.statement_uploads u on u.card_id = c.id
  where c.partner is not null and c.user_id <> auth.uid() and u.month >= c.joint_since;
$fn$;

-- What entered bills of the caller's own shared cards show beyond everyone's purchases.
create or replace function public.shared_card_gaps()
returns table (day date, amount numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select p.bought_on, p.amount from public.my_cards() c cross join lateral public.card_pieces(c.id, null) p
  where c.special and c.joint_from is null and c.user_id = auth.uid() and p.kind = 'gap';
$fn$;

-- Nobody pays the same bill twice. Two payments at the same moment wait for each other, and the second is checked against what the
-- first one left.
create or replace function public.check_shared_card_payment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_card uuid;
  v_left numeric;
  v_more numeric := new.amount - case when tg_op = 'UPDATE' then old.amount else 0 end;
begin
  if v_more <= 0 or coalesce(current_setting('ledger.importing', true), '') = 'on' or coalesce(current_setting('ledger.joint_quiet', true), '') = 'on' then
    return new;
  end if;
  select s.card_id into v_card from public.card_statements s join public.card_members m on m.card_id = s.card_id and m.from_month is not null where s.id = new.statement_id;
  if v_card is null then
    return new;
  end if;
  perform 1 from public.credit_cards where id = v_card for update;
  select coalesce(sum(w.owed), 0) into v_left from public.card_walk(v_card, 'infinity', null) w where w.billed_on <= new.payment_date;
  if v_left <= 0 then
    raise exception 'Nothing is left to pay on this card';
  elsif v_more > v_left then
    raise exception 'This is more than what is left to pay on this card';
  end if;
  return new;
end;
$fn$;
drop trigger if exists card_payments_shared on public.card_statement_payments;
create trigger card_payments_shared before insert or update of amount on public.card_statement_payments
for each row execute function public.check_shared_card_payment();

-- Everything on a shared card in a month, by both people, newest first. Only its owner sees what a private entry was for.
create or replace function public.card_entries(p_card uuid, p_month date)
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
  select coalesce(m.from_month, '-infinity') into v_from from public.card_members m where m.card_id = p_card and m.user_id = v_me;
  if not found then
    raise exception 'You can no longer open this card';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'mine', coalesce(r.user_id = v_me, false), 'by', case when r.user_id is null then r.by_name else coalesce(nullif(trim(p.display_name), ''), p.username) end, 'kind', r.kind,
      'name', case when r.private and r.user_id <> v_me then '' else coalesce(r.name, '') end,
      'note', case when r.private and r.user_id <> v_me then '' else coalesce(r.note, '') end,
      'amount', public.money_text(r.amount), 'on', r.day, 'income', r.income, 'waiting', false, 'private', coalesce(r.private, false)
    ) order by r.day desc, r.at desc, r.id)
    from (
      select e.id, e.user_id, null::text as by_name, 'bought' as kind, e.name, e.notes as note, e.amount, coalesce(e.purchase_date, e.billing_date) as day, false as income, e.family_private as private, e.created_at as at
      from public.expenses e where e.card_id = p_card and e.payment_method = 'credit_card' and not (e.to_confirm and e.recurring_rule_id is not null)
      union all
      select p.id, p.user_id, null, 'bill-paid', null, null, p.amount, p.payment_date, true, p.family_private, p.created_at
      from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id where s.card_id = p_card
      union all
      select h.id, null, h.name, case h.kind when 'bought' then 'past-bought' else 'past-paid' end, null, null, h.amount, h.day, h.kind = 'paid', false, h.created_at from public.card_past h where h.card_id = p_card
      union all
      select g.piece_id, null, null, 'entered-bill', null, null, g.amount, g.bought_on, false, false, g.bought_on::timestamptz from public.card_pieces(p_card, null) g where g.kind = 'gap'
    ) r left join public.profiles p on p.id = r.user_id
    where r.day between greatest(v_start, v_from) and v_end
  ), '[]'::jsonb);
end;
$fn$;

-- A purchase, or a bill payment, of the other person on a shared card for the same amount, on the same day or the one before or after.
create or replace function public.card_same_entry(p_card uuid, p_amount numeric, p_on date, p_payment boolean)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select jsonb_build_object('by', c.partner_name, 'amount', public.money_text(x.amount), 'on', x.day)
  from public.my_cards() c cross join lateral (
    select e.id, e.amount, coalesce(e.purchase_date, e.billing_date) as day from public.expenses e
    where not coalesce(p_payment, false) and e.card_id = c.id and e.user_id = c.partner and e.payment_method = 'credit_card' and not (e.to_confirm and e.recurring_rule_id is not null)
    union all
    select p.payment_id, p.amount, p.day from public.card_paid(c.id) p where coalesce(p_payment, false) and p.user_id = c.partner
  ) x
  where c.id = p_card and x.amount = p_amount and x.day between p_on - 1 and p_on + 1 and x.day >= c.joint_since
  order by abs(x.day - p_on), x.id limit 1;
$fn$;

-- The bell. A note is one thing the other person did. Until it has been seen, later changes to the same entry are folded into it.
drop function if exists public.joint_tell(uuid, uuid, uuid, jsonb, jsonb);
create or replace function public.joint_tell(p_account uuid, p_card uuid, p_actor uuid, p_entry uuid, p_old jsonb, p_new jsonb)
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
  if p_card is not null then
    select m.user_id, m.from_month, c.name into v_to, v_from, v_name
    from public.card_members m join public.credit_cards c on c.id = m.card_id
    where m.card_id = p_card and m.user_id <> p_actor and exists (select 1 from public.card_members o where o.card_id = p_card and o.user_id = p_actor);
  else
    select m.user_id, m.from_month, a.name into v_to, v_from, v_name
    from public.account_members m join public.financial_accounts a on a.id = m.account_id
    where m.account_id = p_account and m.user_id <> p_actor and exists (select 1 from public.account_members o where o.account_id = p_account and o.user_id = p_actor);
  end if;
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
  select * into v_note from public.joint_notes where user_id = v_to and account_id is not distinct from p_account and card_id is not distinct from p_card and entry_id = p_entry and seen_at is null order by at desc limit 1 for update;
  if found and v_note.action = 'added' and p_new is null then
    delete from public.joint_notes where id = v_note.id;
  elsif found then
    update public.joint_notes set at = now(), action = case when p_new is null then 'deleted' when v_note.action = 'added' then 'added' else 'changed' end,
      kind = v_now ->> 'kind', name = v_now ->> 'name', amount = (v_now ->> 'amount')::numeric, private = coalesce((v_now ->> 'private')::boolean, false), day = (v_now ->> 'day')::date
    where id = v_note.id;
  else
    insert into public.joint_notes (user_id, actor_id, account_id, card_id, account_name, entry_id, action, kind, name, amount, was, private, day)
    values (v_to, p_actor, p_account, p_card, v_name, p_entry, case when p_new is null then 'deleted' when p_old is null then 'added' else 'changed' end,
      v_now ->> 'kind', v_now ->> 'name', (v_now ->> 'amount')::numeric, case when p_new is not null and p_old ->> 'amount' <> p_new ->> 'amount' then (p_old ->> 'amount')::numeric end,
      coalesce((v_now ->> 'private')::boolean, false), (v_now ->> 'day')::date);
  end if;
end;
$fn$;

-- What an entry says on the card it touches, or null. A repeating one says nothing until it is confirmed.
create or replace function public.card_entry_state(p_table text, p_row jsonb)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select case
    when p_row is null then null
    when p_table = 'card_statement_payments' then jsonb_build_object('kind', 'bill-paid', 'name', null, 'amount', (p_row ->> 'amount')::numeric, 'day', p_row ->> 'payment_date', 'private', coalesce((p_row ->> 'family_private')::boolean, false))
    when p_row ->> 'payment_method' = 'credit_card' and not (coalesce((p_row ->> 'to_confirm')::boolean, false) and p_row ->> 'recurring_rule_id' is not null) then
      jsonb_build_object('kind', 'bought', 'name', case when coalesce((p_row ->> 'family_private')::boolean, false) then null when p_row ->> 'name' = 'Card expense' then coalesce(nullif(trim(p_row ->> 'notes'), ''), p_row ->> 'name') else p_row ->> 'name' end, 'amount', (p_row ->> 'amount')::numeric,
        'day', coalesce(p_row ->> 'purchase_date', p_row ->> 'billing_date'), 'private', coalesce((p_row ->> 'family_private')::boolean, false))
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
  v_was uuid;
  v_is uuid;
  v_card uuid;
begin
  if coalesce(current_setting('ledger.importing', true), '') = 'on' or coalesce(current_setting('ledger.joint_quiet', true), '') = 'on'
    or not (exists (select 1 from public.account_members m join public.account_members o on o.account_id = m.account_id and o.user_id <> m.user_id where m.user_id = v_user)
      or exists (select 1 from public.card_members m join public.card_members o on o.card_id = m.card_id and o.user_id <> m.user_id where m.user_id = v_user)) then
    return coalesce(new, old);
  end if;
  if v_table in ('expenses', 'card_statement_payments') then
    if v_table = 'expenses' then
      v_was := (v_old ->> 'card_id')::uuid;
      v_is := (v_new ->> 'card_id')::uuid;
    else
      select s.card_id into v_was from public.card_statements s where s.id = (coalesce(v_old, v_new) ->> 'statement_id')::uuid;
      v_is := v_was;
    end if;
    for v_card in select distinct c.id from unnest(array[v_was, v_is]) as c (id) join public.card_members j on j.card_id = c.id and j.from_month is not null loop
      perform public.joint_tell(null, v_card, v_user, v_entry, case when v_card = v_was then public.card_entry_state(v_table, v_old) end, case when v_card = v_is then public.card_entry_state(v_table, v_new) end);
      -- A payment of a shared card from a joint account is told once, by the card.
      if v_table = 'card_statement_payments' then return coalesce(new, old); end if;
    end loop;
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
    perform public.joint_tell(v_account::uuid, null, v_user, v_entry, v_old -> v_account, v_new -> v_account);
  end loop;
  return coalesce(new, old);
end;
$fn$;
-- Named to run before the trigger that takes away what the payment belonged to, which says which card it was for.
drop trigger if exists joint_entry_noted on public.card_statement_payments;
drop trigger if exists a_joint_entry_noted on public.card_statement_payments;
create trigger a_joint_entry_noted after insert or update or delete on public.card_statement_payments
for each row execute function public.note_joint_entry();

-- Checks who is to pay the bill of a card, and with which joint account.
create or replace function public.check_card_payer(p_payer text, p_account uuid, p_partner uuid)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  if p_payer is null or p_payer not in ('owner', 'partner', 'account') then
    raise exception 'Choose who pays the bill';
  end if;
  if p_payer = 'account' and not exists (select 1 from public.my_accounts() a where a.id = p_account and a.enabled and a.partner is not null and a.partner = coalesce(p_partner, a.partner)) then
    raise exception 'Choose an open joint account';
  end if;
end;
$fn$;

create or replace function public.invite_card(p_card uuid, p_username text, p_payer text, p_account uuid)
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
  if not exists (select 1 from public.credit_cards where id = p_card and user_id = v_me and enabled) then
    raise exception 'Choose an open card of your own';
  end if;
  if exists (select 1 from public.card_members where card_id = p_card and user_id <> v_me) then
    raise exception 'This card is shared already';
  end if;
  if v_name !~ '^[a-z0-9_]{3,30}$' then
    raise exception 'Enter a valid username';
  end if;
  if exists (select 1 from public.profiles where id = v_me and lower(username) = v_name) then
    raise exception 'You cannot invite yourself';
  end if;
  v_partner := public.family_partner(v_me);
  if v_partner is not null and not exists (select 1 from public.profiles where id = v_partner and lower(username) = v_name) then
    raise exception 'Shared cards are for your Family partner';
  end if;
  perform public.check_card_payer(p_payer, p_account, v_partner);
  update public.joint_invites set ended_at = now()
  where inviter_id = v_me and accepted_at is null and ended_at is null and created_at <= now() - interval '30 days';
  if exists (select 1 from public.joint_invites where card_id = p_card and accepted_at is null and ended_at is null) then
    raise exception 'Cancel your earlier invite first';
  end if;
  if (select count(*) from public.joint_invites where inviter_id = v_me and created_at > now() - interval '1 day') >= 10 then
    raise exception 'Too many invites today';
  end if;
  insert into public.joint_invites (card_id, inviter_id, invitee_id, username, payer, pay_account)
  values (p_card, v_me, (select id from public.profiles where lower(username) = v_name), v_name, p_payer, case when p_payer = 'account' then p_account end);
end;
$fn$;

-- Only the one who made the card says who pays its bill.
create or replace function public.set_card_payer(p_card uuid, p_payer text, p_account uuid)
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
  if not public.account_approved() then
    raise exception 'Account not approved';
  end if;
  select m.user_id into v_partner from public.card_members m join public.credit_cards c on c.id = m.card_id where m.card_id = p_card and m.from_month is not null and c.user_id = v_me for update of m;
  if not found then
    raise exception 'You can no longer change this';
  end if;
  perform public.check_card_payer(p_payer, p_account, v_partner);
  update public.card_members set payer = p_payer, pay_account = case when p_payer = 'account' then p_account end where card_id = p_card and from_month is not null;
end;
$fn$;

-- Ends one shared card. The owner keeps it with the same amount owed, and the other person's purchases and payments as amounts
-- without details. The other person keeps their own entries, on a closed card of their own.
create or replace function public.end_card(p_card uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_card public.credit_cards%rowtype;
  v_member public.card_members%rowtype;
  v_today date := public.family_today();
  v_quiet text := coalesce(current_setting('ledger.joint_quiet', true), '');
  v_new uuid;
begin
  select * into v_card from public.credit_cards where id = p_card for update;
  -- Waits for an entry being saved on it, and makes a later one fail instead of counting for nobody.
  select * into v_member from public.card_members where card_id = p_card and from_month is not null for update;
  if not found then
    return;
  end if;
  perform set_config('ledger.joint_quiet', 'on', true);

  insert into public.card_past (user_id, card_id, name, kind, amount, day, billed_on, due_on)
  select v_card.user_id, p_card, n.name, x.kind, x.amount, x.day, x.billed_on, x.due_on
  from (select coalesce(nullif(trim(p.display_name), ''), p.username) as name from public.profiles p where p.id = v_member.user_id) n
  cross join (
    select 'bought' as kind, sum(p.amount) as amount, max(p.bought_on) as day, p.billed_on, p.due_on
    from public.card_pieces(p_card, null) p where p.user_id = v_member.user_id and p.amount > 0
    group by p.billed_on, p.due_on, date_trunc('month', p.bought_on), p.bought_on <= v_today
    union all
    select 'paid', sum(p.amount), p.day, null, null from public.card_paid(p_card) p where p.user_id = v_member.user_id group by p.day
  ) x;

  insert into public.credit_cards (user_id, name, bank, credit_limit, billing_day, due_day, enabled, last_four, joint_from)
  values (v_member.user_id, v_card.name, v_card.bank, 0, v_card.billing_day, v_card.due_day, false, v_card.last_four, p_card)
  returning id into v_new;
  -- What still waits to be confirmed needs another card.
  delete from public.expenses where card_id = p_card and user_id = v_member.user_id and to_confirm and recurring_rule_id is not null;
  update public.expenses set card_id = v_new where card_id = p_card and user_id = v_member.user_id;
  update public.card_statements set card_id = v_new where card_id = p_card and user_id = v_member.user_id;
  update public.recurring_rules set card_id = v_new, enabled = false where card_id = p_card and user_id = v_member.user_id;

  delete from public.joint_notes where card_id = p_card;
  delete from public.card_members where card_id = p_card and user_id = v_member.user_id;
  update public.joint_invites set ended_at = now() where card_id = p_card and ended_at is null;
  if p_actor is not null then
    insert into public.joint_notes (user_id, actor_id, card_id, account_name, action)
    select t.who, p_actor, t.item, v_card.name, 'stopped' from (values (v_card.user_id, p_card), (v_member.user_id, v_new)) as t (who, item) where t.who <> p_actor;
  end if;
  perform set_config('ledger.joint_quiet', v_quiet, true);
end;
$fn$;

create or replace function public.stop_card(p_card uuid)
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
  if not exists (select 1 from public.card_members where card_id = p_card and user_id = v_me) then
    raise exception 'You can no longer change this';
  end if;
  perform public.end_card(p_card, v_me);
end;
$fn$;

-- A card that is shared cannot be deleted.
create or replace function public.keep_shared_card()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if exists (select 1 from public.card_members where card_id = old.id and from_month is not null) then
    raise exception 'Stop sharing this card first';
  end if;
  return old;
end;
$fn$;
drop trigger if exists cards_keep_shared on public.credit_cards;
create trigger cards_keep_shared before delete on public.credit_cards
for each row execute function public.keep_shared_card();

-- For a backup: what the other person bought and paid on the caller's own shared cards, without details.
create or replace function public.card_totals()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select coalesce(jsonb_agg(to_jsonb(t) order by t.card_id, t.day, t.kind), '[]'::jsonb) from (
    select gen_random_uuid() as id, c.id as card_id, c.partner_name as name, 'bought' as kind, sum(p.amount) as amount, max(p.bought_on) as day, p.billed_on, p.due_on, now() as created_at
    from public.my_cards() c cross join lateral public.card_pieces(c.id, null) p
    where c.partner is not null and c.user_id = auth.uid() and p.user_id = c.partner and p.amount > 0
    group by c.id, c.partner_name, p.billed_on, p.due_on, date_trunc('month', p.bought_on)
    union all
    select gen_random_uuid(), c.id, c.partner_name, 'paid', sum(p.amount), p.day, null, null, now()
    from public.my_cards() c cross join lateral public.card_paid(c.id) p
    where c.partner is not null and c.user_id = auth.uid() and p.user_id = c.partner group by c.id, c.partner_name, p.day
  ) t;
$fn$;

-- The functions below are as they were, and also count shared cards.

create or replace function public.card_purchase_on_outstanding()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
as $fn$
declare
  v_old boolean;
  v_new boolean;
begin
  if coalesce(current_setting('ledger.joint_quiet', true), '') = 'on' then
    return null;
  end if;
  v_old := tg_op <> 'INSERT' and old.payment_method = 'credit_card' and not (old.to_confirm and old.recurring_rule_id is not null);
  v_new := tg_op <> 'DELETE' and new.payment_method = 'credit_card' and not (new.to_confirm and new.recurring_rule_id is not null);
  if tg_op = 'UPDATE' and v_old = v_new and (new.amount, new.card_id, new.payment_method, date_trunc('month', coalesce(new.due_date, new.billing_date)))
    is not distinct from (old.amount, old.card_id, old.payment_method, date_trunc('month', coalesce(old.due_date, old.billing_date))) then
    return null;
  end if;
  if v_old then
    update public.statement_uploads u set amount_due = greatest(u.amount_due - old.amount, 0)
    where u.card_id = old.card_id and u.month = date_trunc('month', coalesce(old.due_date, old.billing_date))::date
      and old.created_at > u.entered_at and (old.created_at at time zone 'Asia/Kolkata')::date < u.statement_date;
  end if;
  if v_new then
    update public.statement_uploads u set amount_due = u.amount_due + new.amount
    where u.card_id = new.card_id and u.month = date_trunc('month', coalesce(new.due_date, new.billing_date))::date
      and new.created_at > u.entered_at and (new.created_at at time zone 'Asia/Kolkata')::date < u.statement_date;
  end if;
  return null;
end;
$fn$;

create or replace function public.card_purchase_balances(p_as_of date, p_planned boolean)
 RETURNS TABLE(expense_id uuid, card_id uuid, due_date date, balance numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
as $fn$
#variable_conflict use_column
declare
  v_ids uuid[];
  -- Cards that are or were shared are worked out by shared_card_dues.
  v_special uuid[] := array(select c.id from public.my_cards() c where c.special);
  v_cards uuid[];
  v_bills date[];
  v_dues date[];
  v_owed numeric[];
  v_payment record;
  v_left numeric;
  v_used numeric;
begin
  with purchases as (
    select c.expense_id as id, c.card_id, c.billed_on, c.due_on, c.counted as owed
    from public.counted_card_purchases(auth.uid(), p_planned) c where c.card_id <> all (v_special)
    union all
    select r.upload_id, r.card_id, r.billed_on, r.due_on, r.missing
    from public.card_statement_remainders(p_planned) r where r.card_id <> all (v_special)
  )
  select array_agg(p.id order by p.due_on, p.billed_on, p.id),
    array_agg(p.card_id order by p.due_on, p.billed_on, p.id),
    array_agg(p.billed_on order by p.due_on, p.billed_on, p.id),
    array_agg(p.due_on order by p.due_on, p.billed_on, p.id),
    array_agg(p.owed order by p.due_on, p.billed_on, p.id)
  into v_ids, v_cards, v_bills, v_dues, v_owed
  from purchases p;
  if v_ids is null then
    return;
  end if;

  for v_payment in
    select s.card_id as paid_card, p.amount as paid_amount, p.payment_date as paid_on
    from public.card_statement_payments p
    join public.card_statements s on s.id = p.statement_id
    where p.user_id = auth.uid() and p.payment_date <= p_as_of
    order by p.payment_date, p.id
  loop
    v_left := v_payment.paid_amount;
    for i in 1 .. array_length(v_ids, 1) loop
      exit when v_left <= 0;
      continue when v_cards[i] <> v_payment.paid_card or v_bills[i] > v_payment.paid_on;
      v_used := least(v_owed[i], v_left);
      v_owed[i] := v_owed[i] - v_used;
      v_left := v_left - v_used;
    end loop;
  end loop;

  return query select * from unnest(v_ids, v_cards, v_dues, v_owed);
end;
$fn$;

create or replace function public.category_spending(p_start date, p_end date, p_paid_in text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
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
        where r.card_id not in (select c.id from public.my_cards() c where c.special)
        union all
        select g.day, g.amount from public.shared_card_gaps() g
      ) u where u.day between p_start and p_end
    )
  );
$fn$;

create or replace function public.card_activity(p_month date, p_today date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
as $fn$
declare
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (v_start + interval '1 month' - interval '1 day')::date;
  v_first date;
  v_last date;
begin
  if v_start is not null then
    select least(min(d), (v_start - interval '1 month')::date, p_today), greatest(max(d), v_end) into v_first, v_last
    from (
      select billing_date as d from public.expenses
      where user_id = auth.uid() and payment_method = 'credit_card' and not (to_confirm and recurring_rule_id is not null) and coalesce(due_date, billing_date) between v_start and v_end
      union all
      select statement_date from public.statement_uploads where user_id = auth.uid() and card_id is not null and month = v_start
      union all
      select billing_date from public.shared_card_purchases() where coalesce(due_date, billing_date) between v_start and v_end
      union all
      select statement_date from public.shared_card_bills() where month = v_start
    ) bills;
  end if;
  return jsonb_build_object(
    'purchases', (
      with bought as (
        select id, card_id, amount, billing_date, due_date, coalesce(purchase_date, billing_date) as day,
          date_trunc('month', coalesce(due_date, billing_date))::date as due_month
        from public.expenses
        where user_id = auth.uid() and payment_method = 'credit_card' and card_id is not null and not (to_confirm and recurring_rule_id is not null)
          and card_id not in (select c.id from public.my_cards() c where c.special)
        union all
        select id, card_id, amount, billing_date, due_date, day, date_trunc('month', due_date)::date from public.shared_card_purchases()
      ), near as (
        select distinct card_id, due_month from bought where day between v_start and v_end or due_month = v_start
      ), grouped as (
        select (array_agg(b.id order by b.id))[1] as id, b.card_id, sum(b.amount) as amount, b.billing_date, b.due_date, min(b.day) as purchase_date
        from bought b left join near n on n.card_id = b.card_id and n.due_month = b.due_month
        group by b.card_id, b.billing_date, b.due_date,
          case when n.card_id is not null then b.id end,
          case when v_start is null then null when b.day < v_first then date '0001-01-01' when b.day > v_last then date '9999-12-31' else b.day end
      )
      select coalesce(jsonb_agg(to_jsonb(g) order by g.id), '[]'::jsonb) from grouped g
    ),
    'payments', (
      select coalesce(jsonb_agg(jsonb_build_object('card_id', p.card_id, 'amount', p.amount, 'payment_date', p.payment_date) || case when p.partner then jsonb_build_object('partner', true) else '{}' end order by p.payment_date, p.card_id, p.partner), '[]'::jsonb)
      from (
        select a.card_id, a.payment_date, a.partner, sum(a.amount) as amount
        from (
          select s.card_id, p.payment_date, p.amount, false as partner
          from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id
          where p.user_id = auth.uid() and s.card_id not in (select c.id from public.my_cards() c where c.special)
          union all
          select card_id, payment_date, amount, partner from public.shared_card_payments()
        ) a
        group by a.card_id, a.payment_date, a.partner
      ) p
    )
  );
end;
$fn$;

create or replace function public.card_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
as $fn$
declare
  v_result jsonb;
begin
  with owed as (
    select d.card_id, sum(d.owed) as total from public.shared_card_dues('infinity', false) d group by d.card_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'bank', c.bank,
    'lastFour', c.last_four,
    'creditLimit', public.money_text(c.credit_limit),
    'billingDay', c.billing_day,
    'dueDay', c.due_day,
    'enabled', c.enabled,
    'purchases', public.money_text(coalesce(buy.total, 0)),
    'payments', public.money_text(coalesce(pay.total, 0)),
    'outstanding', public.money_text(left_on.amount),
    'availableLimit', public.money_text(greatest(c.credit_limit - left_on.amount, 0)),
    'statementDues', public.money_text(coalesce(due.total, 0))
  ) || case when c.partner is not null then jsonb_build_object('joint', jsonb_build_object('name', c.partner_name, 'mine', c.user_id = auth.uid(), 'since', c.joint_since, 'pays', c.pays, 'account', c.pay_account)) else '{}' end
    || case when c.joint_from is not null then jsonb_build_object('wasJoint', true) else '{}' end
    || case when exists (select 1 from public.card_past h where h.card_id = c.id and h.user_id = auth.uid()) then jsonb_build_object('hasPast', true) else '{}' end order by c.name), '[]'::jsonb) into v_result
  from public.my_cards() c
  left join lateral (
    select sum(e.amount) as total from public.expenses e
    where e.card_id = c.id and e.payment_method = 'credit_card'
  ) buy on true
  left join lateral (
    select sum(p.amount) as total
    from public.card_statement_payments p
    join public.card_statements s on s.id = p.statement_id
    where s.card_id = c.id
  ) pay on true
  left join lateral (
    select sum(greatest(s.total_due - coalesce(paid.total, 0), 0)) as total
    from public.card_statements s
    left join lateral (
      select sum(p.amount) as total from public.card_statement_payments p where p.statement_id = s.id
    ) paid on true
    where s.card_id = c.id
  ) due on true
  cross join lateral (
    select case when c.special then coalesce((select o.total from owed o where o.card_id = c.id), 0) else greatest(coalesce(buy.total, 0) - coalesce(pay.total, 0), 0) end as amount
  ) left_on;
  return v_result;
end;
$fn$;

create or replace function public.statement_upload_rows()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'card_id', card_id, 'account_id', account_id, 'month', month, 'statement_date', statement_date, 'due_date', due_date,
    'amount_due', amount_due, 'outstanding', outstanding, 'spent', spent, 'received', received, 'updated_at', updated_at,
    'entered_amount', entered_amount, 'entered_at', entered_at
  ) order by id), '[]'::jsonb)
  from (select * from public.statement_uploads where user_id = auth.uid() union all select * from public.shared_card_bills()) u;
$fn$;

create or replace function public.reminder_activity(p_today date, p_through date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
as $fn$
  select jsonb_build_object(
    'widgets', (select widgets from public.dashboard_preferences where user_id = auth.uid()),
    'cards', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'lastFour', c.last_four) || case when c.partner is not null then jsonb_build_object('joint', jsonb_build_object('name', c.partner_name, 'mine', c.user_id = auth.uid(), 'since', c.joint_since, 'pays', c.pays, 'account', c.pay_account)) else '{}' end), '[]'::jsonb) from public.my_cards() c),
    'card_activity', public.card_activity(null, p_today),
    'uploads', public.statement_upload_rows(),
    'unpaid', public.unpaid_emi_rows(p_through)
  );
$fn$;

create or replace function public.family_card_owed(p_card uuid, p_as_of date)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
as $fn$
begin
  if exists (select 1 from public.card_members m where m.card_id = p_card and m.from_month is not null) or exists (select 1 from public.card_past h where h.card_id = p_card) then
    return coalesce((select sum(w.owed) from public.card_walk(p_card, p_as_of, null) w where w.bought_on <= p_as_of), 0);
  end if;
  return greatest(coalesce((
    select sum(c.counted) from public.counted_card_purchases((select user_id from public.credit_cards where id = p_card)) c
    where c.card_id = p_card and c.bought_on <= p_as_of
  ), 0) + coalesce((
    -- The part of an uploaded bill that no saved purchase explains.
    select sum(greatest(u.amount_due - coalesce((
      select sum(e.amount) from public.expenses e
      where e.card_id = p_card and e.payment_method = 'credit_card' and not (e.to_confirm and e.recurring_rule_id is not null)
        and date_trunc('month', coalesce(e.due_date, e.billing_date))::date = u.month
    ), 0), 0)) from public.statement_uploads u where u.card_id = p_card and least(u.statement_date, (u.entered_at at time zone 'Asia/Kolkata')::date) <= p_as_of
  ), 0) - coalesce((
    select sum(p.amount) from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id
    where s.card_id = p_card and p.payment_date <= p_as_of
  ), 0), 0);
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
  -- Half of a joint account counts for each of the two people, and so does what it will pay of a shared card.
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
    v_cards := v_cards + coalesce((
      select round(sum(case when d.half then d.owed / 2 else d.owed end), 2) from public.shared_card_dues(v_day, false) d where d.mine and d.bought_on <= v_day
    ), 0);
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
  v_shared numeric(14,2);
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
  -- The bill of a shared card counts for whoever pays it, and for both when a joint account does.
  v_shared := public.shared_card_unpaid(p_start, p_end, p_end, true);
  v_card_unpaid := v_card_unpaid + v_shared;
  -- The part of it that no card bill shows yet.
  select greatest(v_card_unpaid - coalesce(sum(b.balance), 0) - case when v_shared > 0 then public.shared_card_unpaid(p_start, p_end, p_end, false) else 0 end, 0)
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

create or replace function public.coming_up_outlook(p_today date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
as $fn$
declare
  v_me uuid := auth.uid();
  v_start date := date_trunc('month', p_today)::date;
  v_overdue numeric(14,2);
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  -- Bills from before this month that are still unpaid. The projected closing leaves them out.
  select coalesce((
    select sum(greatest(e.amount - coalesce((select sum(p.amount) from public.expense_payments p where p.expense_id = e.id), 0), 0))
    from public.expenses e
    where e.user_id = v_me and e.payment_method <> 'credit_card' and coalesce(e.due_date, e.billing_date) < v_start
  ), 0) + coalesce((
    select sum(b.balance) from public.card_purchase_balances(p_today, true) b where b.due_date < v_start
  ), 0) + public.shared_card_unpaid(null, v_start - 1, p_today, true) + coalesce((
    select sum(greatest(i.emi_amount - i.amount_paid, 0))
    from public.loan_installments_v i
    join public.loans l on l.id = i.loan_id
    where i.user_id = v_me and i.due_date < v_start and i.derived_status not in ('paid', 'foreclosed') and l.status = 'active'
      -- A loan statement settles everything before the month of the EMI it asks for.
      and (l.statement_due is null or i.due_date >= date_trunc('month', l.statement_due))
  ), 0) into v_overdue;

  return jsonb_build_object(
    'closing', public.month_report(v_start)->'projection'->>'closing',
    'overdue', public.money_text(v_overdue),
    'everyday', (select d.everyday_spending::text from public.dashboard_preferences d where d.user_id = v_me),
    -- What each of the next six months adds or takes away.
    'months', (
      select jsonb_agg(jsonb_build_object('month', m.start, 'opening', r.projection->>'opening', 'closing', r.projection->>'closing') order by m.start)
      from (select (v_start + make_interval(months => n))::date as start from generate_series(1, 6) n) m
      cross join lateral (select public.month_report(m.start)->'projection' as projection) r
    ),
    -- What was spent in each of the last three months, other than on what repeats by itself.
    'spent', (
      select jsonb_agg(public.money_text(coalesce((
        select sum(e.amount) from public.expenses e
        where e.user_id = v_me and e.recurring_rule_id is null
          and case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else coalesce(e.due_date, e.billing_date) end
            between m.start and (m.start + interval '1 month - 1 day')::date
      ), 0)) order by m.start)
      from (select (v_start - make_interval(months => n))::date as start from generate_series(1, 3) n) m
    ),
    -- Repeating entries, which are added only up to the end of next month. The app works out the later ones.
    'rules', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'kind', r.kind, 'cadence', r.cadence, 'start_date', r.start_date, 'end_date', r.end_date, 'day_of_month', r.day_of_month, 'amount', r.amount::text,
        'added_through', coalesce(r.added_through, r.start_date - 1), 'billing_day', c.billing_day, 'due_day', c.due_day
      ) order by r.id), '[]'::jsonb)
      from public.recurring_rules r
      left join public.my_cards() c on c.id = r.card_id
      where r.user_id = v_me and r.enabled
    )
  );
end;
$fn$;

create or replace function public.add_recurring_entry(p_rule recurring_rules, p_on date)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
as $fn$
declare
  v_from date := case when p_rule.cadence <> 'weekly' then date_trunc('month', p_on)::date else p_on end;
  v_to date := case when p_rule.cadence <> 'weekly' then (date_trunc('month', p_on) + interval '1 month - 1 day')::date else p_on end;
  v_bill date := p_on;
  v_due date := p_on;
  v_match uuid;
begin
  if p_rule.kind = 'expense' then
    if exists (select 1 from public.expenses e where e.recurring_rule_id = p_rule.id and e.recurring_on between v_from and v_to) then
      return;
    end if;
    select e.id into v_match
    from public.expenses e
    where e.user_id = auth.uid() and e.recurring_rule_id is null
      -- A card purchase typed in by hand is named after its type, so its note says what it is.
      and (lower(trim(e.name)) = lower(trim(p_rule.name)) or (e.payment_method = 'credit_card' and trim(coalesce(e.notes, '')) <> '')) and e.amount = p_rule.amount
      and lower(trim(coalesce(e.notes, ''))) = lower(trim(coalesce(p_rule.notes, '')))
      and e.card_id is not distinct from p_rule.card_id
      and e.investment_id is not distinct from p_rule.investment_id
      and case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else coalesce(e.due_date, e.billing_date) end between v_from and v_to
    order by e.created_at
    limit 1;
    if v_match is not null then
      update public.expenses set recurring_rule_id = p_rule.id, recurring_on = p_on where id = v_match;
      return;
    end if;
    if p_rule.payment_method = 'credit_card' then
      select d.bill_date, d.due_date into v_bill, v_due
      from public.my_cards() c
      cross join lateral public.card_bill_dates(p_on, c.billing_day, c.due_day) d
      where c.id = p_rule.card_id;
    end if;
    insert into public.expenses (
      category_id, account_id, card_id, recurring_rule_id, recurring_on, to_confirm, name, amount, payment_method,
      purchase_date, billing_date, due_date, notes, person_name, investment_id
    ) values (
      p_rule.category_id, p_rule.account_id, p_rule.card_id, p_rule.id, p_on, true, p_rule.name, p_rule.amount, coalesce(p_rule.payment_method, 'bank'),
      case when p_rule.payment_method = 'credit_card' then p_on end, v_bill, v_due, p_rule.notes, p_rule.person_name, p_rule.investment_id
    );
  else
    if exists (select 1 from public.income_entries i where i.recurring_rule_id = p_rule.id and i.recurring_on between v_from and v_to) then
      return;
    end if;
    select i.id into v_match
    from public.income_entries i
    where i.user_id = auth.uid() and i.recurring_rule_id is null
      and lower(trim(i.source)) = lower(trim(p_rule.name)) and i.expected_amount = p_rule.amount
      and lower(trim(coalesce(i.notes, ''))) = lower(trim(coalesce(p_rule.notes, '')))
      and i.investment_id is not distinct from p_rule.investment_id
      and i.expected_date between v_from and v_to
    order by i.created_at
    limit 1;
    if v_match is not null then
      update public.income_entries set recurring_rule_id = p_rule.id, recurring_on = p_on where id = v_match;
      return;
    end if;
    insert into public.income_entries (
      category_id, account_id, recurring_rule_id, recurring_on, to_confirm, source, expected_amount, expected_date, notes, status, investment_id
    ) values (
      p_rule.category_id, p_rule.account_id, p_rule.id, p_on, true, p_rule.name, p_rule.amount, p_on, p_rule.notes, 'expected', p_rule.investment_id
    );
  end if;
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
      ) t join public.my_cards() c on c.id = t.card_id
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
        union all
        select d.card_id, sum(d.owed) from public.shared_card_dues(v_as_of, false) d where d.bought_on <= v_as_of group by d.card_id
      )
      select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'last_four', c.last_four, 'enabled', c.enabled, 'owed', coalesce(o.amount, 0))
        || case when c.partner is not null then jsonb_build_object('joint', c.partner_name) else '{}' end order by c.name, c.id), '[]'::jsonb)
      from public.my_cards() c left join owed o on o.card_id = c.id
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

create or replace function public.joint_entries(p_account uuid, p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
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
      -- Which card, loan or person it was for stays with the one who paid, apart from a card that both use.
      select p.id, p.user_id, null, 'card-bill', case when p.user_id = v_me or exists (select 1 from public.card_members k where k.card_id = c.id and k.user_id = v_me) then c.name end, null, p.amount, p.payment_date, false, false, p.family_private, p.created_at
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

create or replace function public.answer_joint_invite(p_invite uuid, p_accept boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
as $fn$
declare
  v_me uuid := auth.uid();
  v_month date := date_trunc('month', public.family_today())::date;
  v_invite public.joint_invites%rowtype;
  v_account public.financial_accounts%rowtype;
  v_card public.credit_cards%rowtype;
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
  if v_invite.card_id is not null then
    select * into v_card from public.credit_cards where id = v_invite.card_id and user_id = v_invite.inviter_id and enabled for update;
  else
    select * into v_account from public.financial_accounts where id = v_invite.account_id and user_id = v_invite.inviter_id and enabled for update;
  end if;
  if not found or not exists (select 1 from public.account_approvals where user_id = v_invite.inviter_id and approved)
    or exists (select 1 from public.account_members where account_id = v_invite.account_id and user_id <> v_invite.inviter_id)
    or exists (select 1 from public.card_members where card_id = v_invite.card_id and user_id <> v_invite.inviter_id)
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
    -- It also links the two in Family, where they share this account or card and nothing else until they choose more.
    delete from public.family_shares where user_id in (v_me, v_invite.inviter_id);
    update public.family_links set ended_at = now() where (inviter_id in (v_me, v_invite.inviter_id)) and accepted_at is null and ended_at is null;
    insert into public.family_links (inviter_id, invitee_id, username, accepted_at, inviter_agreed_on, invitee_agreed_on,
      inviter_shares_all, invitee_shares_all, inviter_shares_plans, invitee_shares_plans, inviter_shares_pots, invitee_shares_pots, inviter_shares_bills, invitee_shares_bills)
    values (v_invite.inviter_id, v_me, v_invite.username, now(), v_month, v_month, false, false, false, false, false, false, false, false);
  end if;
  update public.joint_invites set accepted_at = now() where id = p_invite;
  if v_invite.card_id is not null then
    insert into public.card_members (card_id, user_id, from_month, payer, pay_account) values (v_invite.card_id, v_me, v_month, v_invite.payer, v_invite.pay_account);
    insert into public.joint_notes (user_id, actor_id, card_id, account_name, action) values (v_invite.inviter_id, v_me, v_invite.card_id, v_card.name, 'joined');
    return;
  end if;
  insert into public.account_members (account_id, user_id, from_month) values (v_invite.account_id, v_me, v_month);
  -- An opening balance typed in for a month is for every account together, so it now takes in this one.
  update public.month_opening_balances o set opening_balance = o.opening_balance + coalesce(public.family_account_balance(v_invite.account_id, o.month_start - 1), 0)
  where o.user_id = v_me and o.month_start >= greatest(v_month, v_account.opening_on);
  insert into public.joint_notes (user_id, actor_id, account_id, account_name, action) values (v_invite.inviter_id, v_me, v_invite.account_id, v_account.name, 'joined');
end;
$fn$;

create or replace function public.leave_joint_accounts()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
as $fn$
begin
  perform public.end_joint(m.account_id, null) from public.account_members m
  where m.from_month is not null and (m.user_id = old.id or exists (select 1 from public.account_members o where o.account_id = m.account_id and o.user_id = old.id));
  perform public.end_card(m.card_id, null) from public.card_members m
  where m.from_month is not null and (m.user_id = old.id or exists (select 1 from public.card_members o where o.card_id = m.card_id and o.user_id = old.id));
  return old;
end;
$fn$;

create or replace function public.joint_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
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
      from public.joint_invites i where i.inviter_id = v_me and i.account_id is not null and i.accepted_at is null and i.ended_at is null and i.created_at > now() - interval '30 days'), '[]'::jsonb),
    'received', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'account', a.name, 'name', coalesce(nullif(trim(p.display_name), ''), p.username), 'username', p.username,
        'linked', public.family_partner(v_me) is not distinct from i.inviter_id) order by i.created_at)
      from public.joint_invites i join public.financial_accounts a on a.id = i.account_id join public.profiles p on p.id = i.inviter_id
      where i.invitee_id = v_me and a.enabled and i.accepted_at is null and i.declined_at is null and i.ended_at is null and i.created_at > now() - interval '30 days'), '[]'::jsonb),
    'cardsSent', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'card', i.card_id, 'username', i.username) order by i.created_at)
      from public.joint_invites i where i.inviter_id = v_me and i.card_id is not null and i.accepted_at is null and i.ended_at is null and i.created_at > now() - interval '30 days'), '[]'::jsonb),
    -- Says who would pay the bill: the one who invites, the one invited, or a joint account by its name.
    'cardsReceived', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'card', c.name, 'name', coalesce(nullif(trim(p.display_name), ''), p.username), 'username', p.username,
        'linked', public.family_partner(v_me) is not distinct from i.inviter_id, 'pays', case i.payer when 'partner' then 'me' when 'account' then case when a.id is null then 'partner' else 'account' end else 'partner' end, 'account', a.name) order by i.created_at)
      from public.joint_invites i join public.credit_cards c on c.id = i.card_id join public.profiles p on p.id = i.inviter_id left join public.my_accounts() a on a.id = i.pay_account and a.enabled and a.partner = i.inviter_id
      where i.invitee_id = v_me and c.enabled and i.accepted_at is null and i.declined_at is null and i.ended_at is null and i.created_at > now() - interval '30 days'), '[]'::jsonb),
    'cardNotes', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'card', n.card_id, 'accountName', n.account_name, 'by', coalesce(nullif(trim(p.display_name), ''), p.username),
        'action', n.action, 'kind', n.kind, 'name', n.name, 'amount', n.amount::text, 'was', n.was::text, 'private', n.private, 'on', n.day, 'at', n.at, 'seen', n.seen_at is not null) order by n.at desc, n.id)
      from (select * from public.joint_notes where user_id = v_me and card_id is not null and (seen_at is null or at > now() - interval '14 days') order by seen_at is not null, at desc limit 50) n
      join public.profiles p on p.id = n.actor_id), '[]'::jsonb),
    'notes', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'account', n.account_id, 'accountName', n.account_name, 'by', coalesce(nullif(trim(p.display_name), ''), p.username),
        'action', n.action, 'kind', n.kind, 'name', n.name, 'amount', n.amount::text, 'was', n.was::text, 'private', n.private, 'on', n.day, 'at', n.at, 'seen', n.seen_at is not null) order by n.at desc, n.id)
      from (select * from public.joint_notes where user_id = v_me and card_id is null and (seen_at is null or at > now() - interval '14 days') order by seen_at is not null, at desc limit 50) n
      join public.profiles p on p.id = n.actor_id), '[]'::jsonb)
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
  perform public.end_card(m.card_id, v_me) from public.card_members m
  where m.from_month is not null and m.user_id in (v_me, v_partner) and exists (select 1 from public.card_members o where o.card_id = m.card_id and o.user_id in (v_me, v_partner) and o.user_id <> m.user_id);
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
      or (p_everything and exists (select 1 from public.card_members o where o.card_id = e.card_id and o.from_month is not null and coalesce(e.purchase_date, e.billing_date) >= o.from_month))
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
    where p.expense_id = e.id and p.payment_date >= o.from_month)
  union all
  -- So does a private purchase on a shared card.
  select e.id, e.user_id, true
  from public.family_members(p_me) m join public.expenses e on e.user_id = m.member
  join public.card_members o on o.card_id = e.card_id and o.from_month is not null and coalesce(e.purchase_date, e.billing_date) >= o.from_month
  where p_everything and e.family_private and e.payment_method = 'credit_card' and not (e.to_confirm and e.recurring_rule_id is not null);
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
  select c.* into v_card from public.credit_cards c join public.card_members m on m.card_id = c.id where c.id = p_item and m.user_id = v_me and c.enabled;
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
        -- What is left of a card that someone no longer shares is not a card in use.
        and not exists (select 1 from public.credit_cards c where c.id = s.card_id and c.joint_from is not null)
    ), joint as (
      -- A joint account is always shared from the month it became joint. It belongs to both, and is listed once.
      select a.id as account_id, a.user_id as owner_id, m.user_id as member_id from public.account_members m join public.financial_accounts a on a.id = m.account_id
      where m.from_month <= v_start and m.user_id in (v_me, v_partner) and a.user_id in (v_me, v_partner)
    ), joint_cards as (
      select c.id as card_id, c.user_id as owner_id, m.user_id as member_id from public.card_members m join public.credit_cards c on c.id = m.card_id
      where m.from_month <= v_start and m.user_id in (v_me, v_partner) and c.user_id in (v_me, v_partner)
    ), shares as (
      select c.share, c.user_id, c.account_id, c.card_id, c.loan_id, c.show_balance or j.account_id is not null or k.card_id is not null as show_balance, true as listed, j.account_id is not null or k.card_id is not null as joint
      from chosen c left join joint j on j.account_id = c.account_id left join joint_cards k on k.card_id = c.card_id
      union all
      select j.account_id, j.owner_id, j.account_id, null, null, true, true, true from joint j where not exists (select 1 from chosen c where c.account_id = j.account_id)
      union all
      select coalesce((select c.share from chosen c where c.account_id = j.account_id), j.account_id), j.member_id, j.account_id, null, null, true, false, true from joint j
      union all
      select k.card_id, k.owner_id, null, k.card_id, null, true, true, true from joint_cards k where not exists (select 1 from chosen c where c.card_id = k.card_id)
      union all
      select coalesce((select c.share from chosen c where c.card_id = k.card_id), k.card_id), k.member_id, null, k.card_id, null, true, false, true from joint_cards k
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
      left join shares s on s.account_id = p.account_id and s.user_id = p.user_id left join shares b on b.card_id = t.card_id and b.user_id = p.user_id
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
      'cards', coalesce((select jsonb_agg(jsonb_build_object('share', s.share, 'mine', s.user_id = v_me, 'own', case when s.user_id = v_me or s.joint then c.id end, 'joint', s.joint, 'name', c.name, 'bank', c.bank, 'open', c.enabled, 'billingDay', c.billing_day, 'dueDay', c.due_day,
          'owed', case when s.show_balance then public.money_text(public.family_card_owed(c.id, v_as_of)) end,
          'purchases', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'amount', public.money_text(e.amount), 'purchaseDate', coalesce(e.purchase_date, e.billing_date), 'billingDate', e.billing_date, 'dueDate', coalesce(e.due_date, e.billing_date)) order by e.id)
            from (
              select e.id, e.amount, e.purchase_date, e.billing_date, e.due_date from public.expenses e where e.card_id = c.id and e.payment_method = 'credit_card' and not e.family_private and not (e.to_confirm and e.recurring_rule_id is not null)
              union all
              -- The bill counts private ones too, so they are given as one sum for each bill.
              select md5(s.share::text || e.billing_date::text || coalesce(e.due_date, e.billing_date)::text)::uuid, sum(e.amount), e.billing_date, e.billing_date, coalesce(e.due_date, e.billing_date)
              from public.expenses e where e.card_id = c.id and e.payment_method = 'credit_card' and e.family_private and not (e.to_confirm and e.recurring_rule_id is not null) group by e.billing_date, coalesce(e.due_date, e.billing_date)
              union all
              select h.id, h.amount, h.day, h.billed_on, h.due_on from public.card_past h where h.card_id = c.id and h.kind = 'bought'
            ) e), '[]'::jsonb),
          'payments', coalesce((select jsonb_agg(jsonb_build_object('amount', public.money_text(p.amount), 'on', p.day) order by p.day, p.id) from (
              select p.id::text as id, p.amount, p.payment_date as day from public.card_statement_payments p join public.card_statements t on t.id = p.statement_id where t.card_id = c.id and not p.family_private
              union all
              -- Private ones still settle their bill, so they are given as one sum for each month, without the day.
              select 'private', sum(p.amount), least((date_trunc('month', p.payment_date) + interval '1 month - 1 day')::date, public.family_today()) from public.card_statement_payments p join public.card_statements t on t.id = p.statement_id where t.card_id = c.id and p.family_private group by date_trunc('month', p.payment_date)
              union all
              select h.id::text, h.amount, h.day from public.card_past h where h.card_id = c.id and h.kind = 'paid'
            ) p), '[]'::jsonb),
          'statements', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'month', u.month, 'statementDate', u.statement_date, 'dueDate', u.due_date, 'amountDue', public.money_text(u.amount_due)) order by u.month) from public.statement_uploads u where u.card_id = c.id), '[]'::jsonb)
          ) order by c.name, s.share)
        from shares s join public.credit_cards c on c.id = s.card_id where s.listed), '[]'::jsonb),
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
    (26, 'joint_history', 'joint_past', 'accounts', 'account_id', null),
    (27, 'shared_card_history', 'card_past', 'cards', 'card_id', null)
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
    elsif v_section.section = 'cards' then
      -- The same for a card this person joined.
      v_rows := v_rows || coalesce((select jsonb_agg(to_jsonb(c) - array['user_id'] || jsonb_build_object('joint', true)) from (
        select (jsonb_populate_record(null::public.credit_cards, to_jsonb(m) || jsonb_build_object('enabled', false, 'credit_limit', 0, 'joint_from', m.id, 'created_at', now(), 'updated_at', now()))).*
        from public.my_cards() m where m.user_id <> v_me) c), '[]'::jsonb);
    elsif v_section.section = 'shared_card_history' then
      v_rows := v_rows || public.card_totals();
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
  -- The same for a card this person no longer shares.
  if v_own and jsonb_typeof(v_file -> 'data' -> 'cards') = 'array' then
    for v_joint in select (f.r ->> 'id')::uuid from jsonb_array_elements(v_file -> 'data' -> 'cards') as f (r) where f.r ->> 'joint' = 'true' loop
      continue when exists (select 1 from public.my_cards() c where c.id = v_joint);
      v_file := replace(v_file::text, v_joint::text, coalesce((select c.id from public.my_cards() c where c.joint_from = v_joint order by c.id limit 1), md5(v_me::text || v_joint::text)::uuid)::text)::jsonb;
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
  foreach v_name in array array['add_card_owner()', 'card_pieces(uuid, uuid)', 'card_paid(uuid)', 'card_walk(uuid, date, uuid)', 'check_shared_card_payment()', 'joint_tell(uuid, uuid, uuid, uuid, jsonb, jsonb)',
    'card_entry_state(text, jsonb)', 'check_card_payer(text, uuid, uuid)', 'end_card(uuid, uuid)', 'keep_shared_card()'] loop
    execute 'revoke all on function public.' || v_name || ' from public, anon, authenticated';
  end loop;
  foreach v_name in array array['my_cards()', 'shared_card_dues(date, boolean)', 'shared_card_unpaid(date, date, date, boolean)', 'shared_card_purchases()', 'shared_card_payments()', 'shared_card_bills()', 'shared_card_gaps()',
    'card_entries(uuid, date)', 'card_same_entry(uuid, numeric, date, boolean)', 'invite_card(uuid, text, text, uuid)', 'set_card_payer(uuid, text, uuid)', 'stop_card(uuid)', 'card_totals()'] loop
    execute 'revoke all on function public.' || v_name || ' from public, anon';
    execute 'grant execute on function public.' || v_name || ' to authenticated';
  end loop;
end $$;

notify pgrst, 'reload schema';
