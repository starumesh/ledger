-- More kinds of account, and moving money between accounts.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless.

do $$
begin
  if to_regprocedure('public.counted_card_purchases(uuid)') is null then
    raise exception using message = 'Run this file before this one: 20270107090000_entered_card_bills.sql';
  end if;
end $$;

-- 'bank' is what the app calls Savings. 'upi' is only for accounts that already have it.
alter table public.financial_accounts drop constraint if exists financial_accounts_kind_check;
alter table public.financial_accounts add constraint financial_accounts_kind_check
  check (kind in ('bank', 'overdraft', 'pocket', 'wallet', 'cash', 'upi'));
-- How far below zero an overdraft may go. Only shown, and never counted as money.
alter table public.financial_accounts add column if not exists overdraft_limit numeric(14,2) check (overdraft_limit >= 0);

-- Money moved from one account to another. It is neither spending nor income.
create table if not exists public.account_transfers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  from_account_id uuid not null,
  to_account_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  moved_on date not null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint account_transfers_two_accounts check (from_account_id <> to_account_id),
  constraint account_transfers_from_fk foreign key (from_account_id, user_id) references public.financial_accounts (id, user_id),
  constraint account_transfers_to_fk foreign key (to_account_id, user_id) references public.financial_accounts (id, user_id)
);
create index if not exists account_transfers_user_idx on public.account_transfers (user_id, moved_on);
create index if not exists account_transfers_from_idx on public.account_transfers (from_account_id);
create index if not exists account_transfers_to_idx on public.account_transfers (to_account_id);

drop trigger if exists account_transfers_user on public.account_transfers;
create trigger account_transfers_user before insert on public.account_transfers
for each row execute function public.set_user_id();
drop trigger if exists account_transfers_touch on public.account_transfers;
create trigger account_transfers_touch before update on public.account_transfers
for each row execute function public.touch_updated_at();

alter table public.account_transfers enable row level security;
alter table public.account_transfers force row level security;
drop policy if exists account_transfers_own on public.account_transfers;
create policy account_transfers_own on public.account_transfers for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists approved_accounts_only on public.account_transfers;
create policy approved_accounts_only on public.account_transfers as restrictive for all to authenticated
  using ((select public.account_approved())) with check ((select public.account_approved()));
revoke all on public.account_transfers from public, anon;
grant select, insert, update, delete on public.account_transfers to authenticated;

-- Same as the earlier definition, with transfers.
create or replace function public.cash_position_base(p_as_of date)
returns numeric
language plpgsql
stable
security invoker
set search_path = public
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
    from public.financial_accounts
    where user_id = auth.uid() and enabled = true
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
  return round(total, 2);
end;
$fn$;

-- Same as the earlier definition, with transfers.
create or replace function public.account_statement_gaps()
returns table (account_id uuid, month_end date, spent_missing numeric, received_missing numeric)
language sql
stable
security invoker
set search_path = public
as $fn$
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
      ) x where x.day between greatest(u.month, a.opening_on) and m.last_day
    ), 0),
    greatest(u.received - (
      select coalesce(sum(x.amount), 0) from (
        select i.actual_amount as amount, i.actual_date as day from public.income_entries i
          where i.account_id = u.account_id and i.status = 'received'
        union all select r.amount, r.payment_date from public.receivable_repayments r where r.account_id = u.account_id
        union all select t.amount, t.moved_on from public.account_transfers t where t.to_account_id = u.account_id
      ) x where x.day between greatest(u.month, a.opening_on) and m.last_day
    ), 0)
  from public.statement_uploads u
  join public.financial_accounts a on a.id = u.account_id
  cross join lateral (select (u.month + interval '1 month - 1 day')::date as last_day) m
  where u.user_id = auth.uid();
$fn$;

-- Same as the earlier definition, with transfers.
create or replace function public.account_activity(p_today date)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  with moved as (
    select account_id, 'received' as kind, actual_amount as amount, actual_date as day
    from public.income_entries
    where user_id = auth.uid() and status = 'received' and account_id is not null and actual_date is not null and actual_amount is not null
    union all
    select account_id, 'received', amount, payment_date from public.receivable_repayments where user_id = auth.uid()
    union all
    select p.account_id, 'spent', p.amount, p.payment_date
    from public.expense_payments p join public.expenses e on e.id = p.expense_id
    where p.user_id = auth.uid() and e.payment_method <> 'credit_card'
    union all
    select account_id, 'spent', amount, payment_date from public.card_statement_payments where user_id = auth.uid()
    union all
    select account_id, 'spent', amount, payment_date from public.loan_installment_payments where user_id = auth.uid()
    union all
    select account_id, 'lent', amount_lent, date_lent from public.receivables where user_id = auth.uid()
    union all
    select from_account_id, 'moved-out', amount, moved_on from public.account_transfers where user_id = auth.uid()
    union all
    select to_account_id, 'moved-in', amount, moved_on from public.account_transfers where user_id = auth.uid()
  ), totals as (
    select m.account_id, m.kind, sum(m.amount) as amount, max(m.day) as day
    from moved m join public.financial_accounts a on a.id = m.account_id
    where m.day >= a.opening_on
    group by m.account_id, m.kind, date_trunc('month', m.day), m.day <= p_today
  )
  select coalesce(jsonb_agg(to_jsonb(t) order by t.day, t.account_id, t.kind), '[]'::jsonb) from totals t;
$fn$;

-- Same as the earlier definition, with the overdraft limit.
create or replace function public.account_rows()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'name', name, 'kind', kind, 'opening_balance', opening_balance, 'opening_on', opening_on, 'enabled', enabled, 'last_four', last_four, 'overdraft_limit', overdraft_limit
  ) order by name), '[]'::jsonb)
  from public.financial_accounts where user_id = auth.uid();
$fn$;

-- Same as the earlier definition, with transfers.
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
    union all select -t.amount, t.moved_on from public.account_transfers t where t.from_account_id = p_account
    union all select t.amount, t.moved_on from public.account_transfers t where t.to_account_id = p_account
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

-- Same as the earlier definition, with transfers.
create or replace function public.ledger_screen(p_month date, p_today date, p_through date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_me uuid := auth.uid();
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (v_start + interval '1 month' - interval '1 day')::date;
  -- The current month also lists repeating entries that earlier months left unconfirmed.
  v_current boolean := v_start = date_trunc('month', p_today)::date;
  v_expenses uuid[];
  v_income uuid[];
begin
  if v_me is null then
    raise exception 'Not authenticated';
  end if;

  with waiting as (
    select e.id, lower(trim(e.name)) as type, e.card_id,
      case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else coalesce(e.due_date, e.billing_date) end as day
    from public.expenses e
    where v_current and e.user_id = v_me and e.to_confirm and e.recurring_rule_id is not null
      and not exists (select 1 from public.expense_payments p where p.expense_id = e.id)
  ), late as (
    select * from waiting where day < v_start
  )
  select array_agg(id) into v_expenses from (
    select id from public.expenses
    where user_id = v_me and payment_method <> 'credit_card' and (billing_date between v_start and v_end or due_date between v_start and v_end)
    union
    select id from public.expenses
    where user_id = v_me and payment_method = 'credit_card'
      and (purchase_date between v_start and v_end or (purchase_date is null and billing_date between v_start and v_end))
    union
    select id from late
    union
    -- Entries typed in by hand in the same month, which may be the same money.
    select e.id from late l join public.expenses e on e.user_id = v_me and e.recurring_rule_id is null
      and e.card_id is not distinct from l.card_id and (l.card_id is not null or lower(trim(e.name)) = l.type)
      and date_trunc('month', case when e.payment_method = 'credit_card' then coalesce(e.purchase_date, e.billing_date) else coalesce(e.due_date, e.billing_date) end) = date_trunc('month', l.day)
  ) found;

  with late as (
    select id, lower(trim(source)) as type, expected_date as day from public.income_entries
    where v_current and user_id = v_me and to_confirm and recurring_rule_id is not null and status <> 'received' and expected_date < v_start
  )
  select array_agg(id) into v_income from (
    select id from public.income_entries
    where user_id = v_me and (expected_date between v_start and v_end or actual_date between v_start and v_end)
    union
    select id from late
    union
    select i.id from late l join public.income_entries i on i.user_id = v_me and i.recurring_rule_id is null
      and lower(trim(i.source)) = l.type and date_trunc('month', i.expected_date) = date_trunc('month', l.day)
  ) found;

  return jsonb_build_object(
    'report', public.month_report(v_start),
    'expenses', public.expense_rows(v_expenses),
    'income', public.income_rows(v_income),
    'card_activity', public.card_activity(v_start, p_today),
    'account_activity', public.account_activity(p_today),
    'uploads', public.statement_upload_rows(),
    'emis', public.emi_tracker(v_start),
    'cards', public.card_overview(),
    'loans', public.loan_overview(),
    'accounts', public.account_rows(),
    'unpaid', public.unpaid_emi_rows(p_through),
    'card_payments', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'card_id', s.card_id, 'account_id', p.account_id, 'amount', p.amount, 'payment_date', p.payment_date, 'updated_at', p.updated_at,
        'statement_date', s.statement_date, 'due_date', s.due_date
      ) order by p.id), '[]'::jsonb)
      from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id
      where p.user_id = v_me and p.payment_date between v_start and v_end
    ),
    'transfers', (
      select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb) from public.account_transfers t
      where t.user_id = v_me and t.moved_on between v_start and v_end
    ),
    -- Those of the month, and every one that is not fully repaid.
    'receivables', (
      select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]'::jsonb) from public.receivables_v r
      where r.user_id = v_me and (r.outstanding > 0 or r.date_lent between v_start and v_end or r.expected_repayment_date between v_start and v_end)
    ),
    'receivable_names', (select coalesce(jsonb_agg(distinct person_name), '[]'::jsonb) from public.receivables where user_id = v_me),
    'categories', (
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'kind', kind, 'enabled', enabled, 'is_system', is_system) order by kind, name), '[]'::jsonb)
      from public.categories where user_id = v_me
    ),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]'::jsonb) from public.people where user_id = v_me),
    'opening', (select opening_balance from public.month_opening_balances where user_id = v_me and month_start = v_start),
    'widgets', (select widgets from public.dashboard_preferences where user_id = v_me),
    'investments', (select coalesce(jsonb_agg(to_jsonb(i) order by i.name), '[]'::jsonb) from public.investments i where i.user_id = v_me)
  );
end;
$fn$;

-- The list a partner in Family sees for a shared account gets its transfers. They do not say which other account was used,
-- and are marked as covered because they are not spending. The function is long, so only this part is added to it.
do $do$
declare
  v_code text := pg_get_functiondef('public.family_view(date)'::regprocedure);
  v_last text := 'from public.receivable_repayments r where r.account_id = a.id';
begin
  if position('account_transfers' in v_code) > 0 then
    return;
  end if;
  if position(v_last in v_code) = 0 then
    raise exception using message = 'family_view is not as expected, so transfers could not be added to it';
  end if;
  execute replace(v_code, v_last, v_last || '
            union all
            select t.id, ''Transfer'', null, t.amount, t.moved_on, t.to_account_id = a.id, true, null, false, null
            from public.account_transfers t where a.id in (t.from_account_id, t.to_account_id)');
end;
$do$;

notify pgrst, 'reload schema';
