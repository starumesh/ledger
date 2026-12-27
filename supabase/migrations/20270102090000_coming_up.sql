-- Coming up: expenses the person expects later, kept as a plain list. Nothing in it is an entry or a payment, so no balance
-- or report reads it. It becomes an expense only when the person adds it to the ledger.
-- Paste this into the Supabase SQL editor after 20270101090000_loan_fixes.sql. Running it twice is harmless.

do $$
begin
  if to_regprocedure('public.delete_loan(uuid, date)') is null then
    raise exception 'Run 20270101090000_loan_fixes.sql before this file';
  end if;
end $$;

create table if not exists public.planned_expenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  note text not null check (char_length(trim(note)) between 1 and 200),
  -- The first day of the month it is expected in.
  month date not null check (extract(day from month) = 1),
  -- Null while only the month is known.
  day smallint check (day between 1 and extract(day from month + interval '1 month - 1 day')),
  -- The type its entry will have.
  category text check (char_length(trim(category)) > 0),
  amount numeric(14,2) check (amount > 0),
  -- True once the person chose Not now. It then stays in the list and out of To confirm.
  put_off boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists planned_expenses_user_idx on public.planned_expenses (user_id, month);

drop trigger if exists planned_expenses_user on public.planned_expenses;
create trigger planned_expenses_user before insert on public.planned_expenses
for each row execute function public.set_user_id();
drop trigger if exists planned_expenses_touch on public.planned_expenses;
create trigger planned_expenses_touch before update on public.planned_expenses
for each row execute function public.touch_updated_at();

alter table public.planned_expenses enable row level security;
alter table public.planned_expenses force row level security;
drop policy if exists planned_expenses_own on public.planned_expenses;
create policy planned_expenses_own on public.planned_expenses for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists approved_accounts_only on public.planned_expenses;
create policy approved_accounts_only on public.planned_expenses as restrictive for all to authenticated
  using ((select public.account_approved())) with check ((select public.account_approved()));
revoke all on public.planned_expenses from public, anon;
grant select, insert, update, delete on public.planned_expenses to authenticated;

-- What the person spends in a usual month on things that are not entered ahead, such as groceries. Null until they say.
alter table public.dashboard_preferences
  add column if not exists everyday_spending numeric(14,2) check (everyday_spending >= 0);

-- Saves the expense and takes it off the list, or does neither. The app picks p_id once, so trying again after a lost
-- connection adds nothing. A second device finds it gone and is told so.
create or replace function public.add_planned_expense(p_plan uuid, p_id uuid, p_entry jsonb, p_paid_on date, p_account_id uuid)
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  perform 1 from public.planned_expenses where id = p_plan and user_id = auth.uid() for update;
  if not found then
    if exists (select 1 from public.expenses where id = p_id and user_id = auth.uid()) then
      return p_id;
    end if;
    raise exception 'Planned expense not found';
  end if;
  perform public.save_expense(p_id, true, p_entry, p_paid_on, p_account_id);
  delete from public.planned_expenses where id = p_plan;
  return p_id;
end;
$fn$;

-- What the months ahead bring before anything in the list is counted. src/domain/comingUp.ts works out the rest.
create or replace function public.coming_up_outlook(p_today date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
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
    select sum(b.balance) from public.card_purchase_balances(p_today) b where b.due_date < v_start
  ), 0) + coalesce((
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
      left join public.credit_cards c on c.id = r.card_id
      where r.user_id = v_me and r.enabled
    )
  );
end;
$fn$;

revoke all on function public.add_planned_expense(uuid, uuid, jsonb, date, uuid), public.coming_up_outlook(date) from public, anon;
grant execute on function public.add_planned_expense(uuid, uuid, jsonb, date, uuid), public.coming_up_outlook(date) to authenticated;

notify pgrst, 'reload schema';
