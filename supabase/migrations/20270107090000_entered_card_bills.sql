-- The amount entered for a card bill is the bill. Purchases on it stay as records and no longer raise it when they add up to
-- more. Without an entered amount, a bill is still the total of its purchases.
-- Until the bill date the entered amount is only what is outstanding, so a purchase added after it raises it.
-- The publish workflow runs this. By hand, paste it into the Supabase SQL editor after every earlier file. Running it twice
-- is harmless.

do $$
begin
  if to_regprocedure('public.family_card_owed(uuid, date)') is null or to_regprocedure('public.card_statement_remainders()') is null then
    raise exception using message = 'Run every earlier file before this one, up to 20270106090000_loan_account.sql';
  end if;
end $$;

-- What each card purchase counts for on its bill: all of it, or only up to the amount entered for the bill, the earliest first.
-- Mirrors withCardStatements in src/domain/statements.ts. Row security still applies to whoever asks.
create or replace function public.counted_card_purchases(p_user uuid)
returns table (expense_id uuid, card_id uuid, bought_on date, billed_on date, due_on date, counted numeric)
language sql
stable
security invoker
set search_path = public
as $fn$
  select b.id, b.card_id, b.bought_on, b.billing_date, b.due_on,
    case when u.id is null then b.amount else greatest(least(b.amount, u.amount_due - b.before), 0) end
  from (
    select e.id, e.card_id, e.amount::numeric as amount, e.billing_date, coalesce(e.purchase_date, e.billing_date) as bought_on,
      coalesce(e.due_date, e.billing_date) as due_on,
      coalesce(sum(e.amount) over (
        partition by e.card_id, date_trunc('month', coalesce(e.due_date, e.billing_date))
        order by e.billing_date, coalesce(e.purchase_date, e.billing_date), e.id
        rows between unbounded preceding and 1 preceding
      ), 0) as before
    from public.expenses e
    where e.user_id = p_user and e.payment_method = 'credit_card'
  ) b
  left join public.statement_uploads u on u.user_id = p_user and u.card_id = b.card_id and u.month = date_trunc('month', b.due_on)::date;
$fn$;
revoke all on function public.counted_card_purchases(uuid) from public, anon;
grant execute on function public.counted_card_purchases(uuid) to authenticated;

-- Same as the earlier definition, except that purchases count only up to the amount entered for their bill.
create or replace function public.card_purchase_balances(p_as_of date)
returns table (expense_id uuid, card_id uuid, due_date date, balance numeric)
language plpgsql
stable
security invoker
set search_path = public
as $fn$
#variable_conflict use_column
declare
  v_ids uuid[];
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
    from public.counted_card_purchases(auth.uid()) c
    union all
    select r.upload_id, r.card_id, r.billed_on, r.due_on, r.missing
    from public.card_statement_remainders() r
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

-- Same as the earlier definition, except for the same limit.
create or replace function public.family_card_owed(p_card uuid, p_as_of date)
returns numeric
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  return greatest(coalesce((
    select sum(c.counted) from public.counted_card_purchases((select user_id from public.credit_cards where id = p_card)) c
    where c.card_id = p_card and c.bought_on <= p_as_of
  ), 0) + coalesce((
    -- The part of an uploaded bill that no saved purchase explains.
    select sum(greatest(u.amount_due - coalesce((
      select sum(e.amount) from public.expenses e
      where e.card_id = p_card and e.payment_method = 'credit_card' and date_trunc('month', coalesce(e.due_date, e.billing_date))::date = u.month
    ), 0), 0)) from public.statement_uploads u where u.card_id = p_card and least(u.statement_date, (u.entered_at at time zone 'Asia/Kolkata')::date) <= p_as_of
  ), 0) - coalesce((
    select sum(p.amount) from public.card_statement_payments p join public.card_statements s on s.id = p.statement_id
    where s.card_id = p_card and p.payment_date <= p_as_of
  ), 0), 0);
end;
$fn$;

-- What the person entered, and when. amount_due is that, plus the purchases added on top of it.
alter table public.statement_uploads
  add column if not exists entered_amount numeric(14,2),
  add column if not exists entered_at timestamptz not null default now();
update public.statement_uploads set entered_amount = amount_due where entered_amount is null and amount_due is not null;

-- Entering an amount starts again from it. A change made by card_purchase_on_outstanding is one trigger deeper, and keeps both.
create or replace function public.note_entered_bill()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  if pg_trigger_depth() < 2 then
    new.entered_amount := new.amount_due;
    new.entered_at := clock_timestamp();
  end if;
  return new;
end;
$fn$;
drop trigger if exists statement_uploads_entered on public.statement_uploads;
create trigger statement_uploads_entered before insert or update on public.statement_uploads
for each row execute function public.note_entered_bill();

-- A purchase counts on top when it was added after the amount was entered and before the bill date. It stays part of the bill
-- from then on, so changing or deleting it changes the bill. This runs as the owner of the database because a partner in
-- Family can add a purchase to someone else's card.
create or replace function public.card_purchase_on_outstanding()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if tg_op = 'UPDATE' and (new.amount, new.card_id, new.payment_method, date_trunc('month', coalesce(new.due_date, new.billing_date)))
    is not distinct from (old.amount, old.card_id, old.payment_method, date_trunc('month', coalesce(old.due_date, old.billing_date))) then
    return null;
  end if;
  if tg_op <> 'INSERT' and old.payment_method = 'credit_card' then
    update public.statement_uploads u set amount_due = greatest(u.amount_due - old.amount, 0)
    where u.user_id = old.user_id and u.card_id = old.card_id and u.month = date_trunc('month', coalesce(old.due_date, old.billing_date))::date
      and old.created_at > u.entered_at and (old.created_at at time zone 'Asia/Kolkata')::date < u.statement_date;
  end if;
  if tg_op <> 'DELETE' and new.payment_method = 'credit_card' then
    update public.statement_uploads u set amount_due = u.amount_due + new.amount
    where u.user_id = new.user_id and u.card_id = new.card_id and u.month = date_trunc('month', coalesce(new.due_date, new.billing_date))::date
      and new.created_at > u.entered_at and (new.created_at at time zone 'Asia/Kolkata')::date < u.statement_date;
  end if;
  return null;
end;
$fn$;
revoke all on function public.card_purchase_on_outstanding() from public, anon, authenticated;
drop trigger if exists expenses_on_outstanding on public.expenses;
create trigger expenses_on_outstanding after insert or delete or update of amount, card_id, payment_method, billing_date, due_date on public.expenses
for each row execute function public.card_purchase_on_outstanding();

-- Same as the earlier definition, with what was entered.
create or replace function public.statement_upload_rows()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'card_id', card_id, 'account_id', account_id, 'month', month, 'statement_date', statement_date, 'due_date', due_date,
    'amount_due', amount_due, 'outstanding', outstanding, 'spent', spent, 'received', received, 'updated_at', updated_at,
    'entered_amount', entered_amount, 'entered_at', entered_at
  ) order by id), '[]'::jsonb)
  from public.statement_uploads where user_id = auth.uid();
$fn$;

-- Same as the earlier definition, except that an outstanding amount is owed from the day it is entered.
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
    where coalesce(e.purchase_date, e.billing_date, least(u.statement_date, (u.entered_at at time zone 'Asia/Kolkata')::date)) <= v_day;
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

notify pgrst, 'reload schema';
