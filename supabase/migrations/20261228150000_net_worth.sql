-- Net worth over time: keeps each value entered for a holding, and works out account, card and loan balances on past days.
-- Paste this into the Supabase SQL editor after 20261227090000_investments.sql. Running it twice is harmless.

do $$
begin
  if to_regclass('public.investments') is null then
    raise exception 'Run 20261227090000_investments.sql before this file';
  end if;
end $$;

-- The figures typed in for a holding, by the day they are for. The latest row matches the holding itself.
create table if not exists public.investment_values (
  investment_id uuid not null,
  user_id uuid not null references public.profiles (id) on delete cascade,
  valued_on date not null,
  invested numeric(14,2) not null check (invested >= 0),
  current_value numeric(14,2) check (current_value >= 0),
  valued_at timestamptz not null,
  primary key (investment_id, valued_on),
  constraint investment_values_investment_fk foreign key (investment_id, user_id) references public.investments (id, user_id) on delete cascade
);
create index if not exists investment_values_user_idx on public.investment_values (user_id);

alter table public.investment_values enable row level security;
alter table public.investment_values force row level security;
drop policy if exists investment_values_own on public.investment_values;
create policy investment_values_own on public.investment_values for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.investment_values from public, anon;
grant select, insert, update, delete on public.investment_values to authenticated;

-- The day a holding was sold or matured, so that earlier months still count it.
alter table public.investments add column if not exists closed_on date;

create or replace function public.stamp_investment_closed()
returns trigger
language plpgsql
set search_path = public
as $fn$
declare
  v_today date := current_date;
begin
  if new.enabled then
    new.closed_on := null;
  elsif tg_op = 'INSERT' or old.enabled then
    begin
      select (now() at time zone p.timezone)::date into v_today from public.profiles p where p.id = new.user_id;
    exception when invalid_parameter_value then
      v_today := current_date;
    end;
    new.closed_on := coalesce(v_today, current_date);
  end if;
  return new;
end;
$fn$;

-- Figures for a day replace any that were entered for that day or a later one, because the holding now follows them.
create or replace function public.keep_investment_value()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  if tg_op = 'UPDATE' and (new.invested, new.current_value, new.valued_on) is not distinct from (old.invested, old.current_value, old.valued_on) then
    return null;
  end if;
  delete from public.investment_values where investment_id = new.id and valued_on >= new.valued_on;
  insert into public.investment_values (investment_id, user_id, valued_on, invested, current_value, valued_at)
  values (new.id, new.user_id, new.valued_on, new.invested, new.current_value, new.valued_at);
  return null;
end;
$fn$;
revoke all on function public.stamp_investment_closed() from public, anon, authenticated;
revoke all on function public.keep_investment_value() from public, anon, authenticated;

-- Holdings from before this file start with the only figures there are.
update public.investments set closed_on = updated_at::date where not enabled and closed_on is null;
insert into public.investment_values (investment_id, user_id, valued_on, invested, current_value, valued_at)
select id, user_id, valued_on, invested, current_value, valued_at from public.investments
on conflict (investment_id, valued_on) do nothing;

-- Named to run after investments_user, which fills in user_id.
drop trigger if exists investments_z_closed on public.investments;
create trigger investments_z_closed before insert or update on public.investments
for each row execute function public.stamp_investment_closed();
drop trigger if exists investments_keep_value on public.investments;
create trigger investments_keep_value after insert or update on public.investments
for each row execute function public.keep_investment_value();

-- What is owed on a loan on a day. A loan saved without its amount counts at the EMIs still to be paid.
create or replace function public.loan_owed(p_loan_id uuid, p_as_of date)
returns numeric
language sql
stable
security invoker
set search_path = public
as $fn$
  select case
    when p_as_of < l.start_date then 0
    when public.loan_outstanding(l.id, p_as_of) is not null then public.loan_outstanding(l.id, p_as_of)
    -- Before its first statement, such a loan stood at the statement's figure plus the principal paid in between.
    when l.statement_outstanding is not null then l.statement_outstanding + coalesce((
      select sum(p.principal_applied) from public.loan_installment_payments p
      where p.loan_id = l.id and p.payment_date > p_as_of and p.payment_date <= l.statement_on
    ), 0)
    else coalesce((
      select sum(greatest(i.emi_amount - coalesce((
        select sum(p.amount) from public.loan_installment_payments p where p.installment_id = i.id and p.payment_date <= p_as_of
      ), 0), 0))
      from public.loan_installments i
      where i.loan_id = l.id and (i.status <> 'foreclosed' or l.foreclosure_date > p_as_of)
        and (l.statement_due is null or i.due_date >= date_trunc('month', l.statement_due) or i.amount_paid > 0)
    ), 0)
  end
  from public.loans l where l.id = p_loan_id and l.user_id = auth.uid();
$fn$;

-- Account, card and loan balances at each month end from p_from, and on p_today. At most ten years.
-- Starts on the first day an account balance is known.
create or replace function public.net_worth_balances(p_from date, p_today date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_known date;
  v_from date;
  v_day date;
  v_cards numeric;
  v_loans numeric;
  v_rows jsonb := '[]'::jsonb;
begin
  -- An account that is switched off is left out of every month, as it is elsewhere.
  select least(
    (select min(a.opening_on) - 1 from public.financial_accounts a where a.user_id = auth.uid() and a.enabled),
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
    where coalesce(e.purchase_date, e.billing_date, u.statement_date) <= v_day;
    select coalesce(sum(public.loan_owed(l.id, v_day)), 0) into v_loans from public.loans l where l.user_id = auth.uid();
    v_rows := v_rows || jsonb_build_object(
      'day', v_day,
      'cash', public.money_text(public.cash_position(v_day)),
      'cards', public.money_text(v_cards),
      'loans', public.money_text(v_loans)
    );
    exit when v_day >= p_today;
    v_day := (date_trunc('month', v_day) + interval '2 months - 1 day')::date;
  end loop;
  return v_rows;
end;
$fn$;

revoke all on function public.loan_owed(uuid, date) from public, anon;
revoke all on function public.net_worth_balances(date, date) from public, anon;
grant execute on function public.loan_owed(uuid, date) to authenticated;
grant execute on function public.net_worth_balances(date, date) to authenticated;

notify pgrst, 'reload schema';
