-- Recurring entries can also repeat every quarter and every half year, and any of them can change how often it repeats.
-- Paste this into the Supabase SQL editor after 20261228090000_recurring_entries.sql. Running it twice is harmless.
-- Run it again if that file is ever run again, because that one brings back its own version of two functions here.

do $$
begin
  if to_regprocedure('public.add_recurring_entries(date)') is null then
    raise exception 'Run 20261228090000_recurring_entries.sql before this file';
  end if;
end $$;

alter table public.recurring_rules drop constraint if exists recurring_rules_cadence_check;
alter table public.recurring_rules add constraint recurring_rules_cadence_check
  check (cadence in ('weekly', 'monthly', 'quarterly', 'half_yearly', 'yearly'));

-- The app offers these choices only once this function exists.
create or replace function public.recurring_cadences()
returns text[]
language sql
immutable
set search_path = public
as $fn$
  select array['monthly', 'quarterly', 'half_yearly', 'yearly'];
$fn$;

-- Adds one entry for a rule. An entry the person already typed in for the same thing that month becomes the rule's own.
create or replace function public.add_recurring_entry(p_rule public.recurring_rules, p_on date)
returns void
language plpgsql
security invoker
set search_path = public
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
      from public.credit_cards c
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

-- Adds whatever is missing through the end of next month, so that next month's projected closing is right too.
create or replace function public.add_recurring_entries(p_today date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_rule public.recurring_rules%rowtype;
  v_through date := (date_trunc('month', p_today) + interval '2 months - 1 day')::date;
  v_last date;
  v_after date;
  v_day date;
  v_step integer;
  v_months integer;
begin
  for v_rule in
    select * from public.recurring_rules where user_id = auth.uid() and enabled order by id for update
  loop
    v_last := least(v_through, coalesce(v_rule.end_date, v_through));
    v_after := coalesce(v_rule.added_through, v_rule.start_date - 1);
    v_months := case v_rule.cadence when 'quarterly' then 3 when 'half_yearly' then 6 when 'yearly' then 12 else 1 end;
    v_step := 0;
    loop
      v_day := case when v_rule.cadence = 'weekly' then v_rule.start_date + 7 * v_step
        else public.month_day((date_trunc('month', v_rule.start_date) + make_interval(months => v_months * v_step))::date,
          coalesce(v_rule.day_of_month, extract(day from v_rule.start_date)::integer))
      end;
      exit when v_day > v_last;
      if v_day > v_after then
        perform public.add_recurring_entry(v_rule, v_day);
      end if;
      v_step := v_step + 1;
    end loop;
    if v_last > v_after then
      update public.recurring_rules set added_through = v_last where id = v_rule.id;
    end if;
  end loop;
end;
$fn$;

-- Makes a saved entry the first of a rule that repeats this often.
create or replace function public.repeat_entry_every(p_kind text, p_id uuid, p_cadence text, p_end date, p_today date)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_rule uuid;
begin
  if exists (select 1 from public.expenses where p_kind = 'expense' and id = p_id and recurring_rule_id is not null)
    or exists (select 1 from public.income_entries where p_kind <> 'expense' and id = p_id and recurring_rule_id is not null) then
    return;
  end if;
  -- With an end date in the past, the rule adds nothing before it knows how often it repeats.
  perform public.repeat_entry(p_kind, p_id, '-infinity'::date, p_today);
  if p_kind = 'expense' then
    select recurring_rule_id into v_rule from public.expenses where id = p_id;
  else
    select recurring_rule_id into v_rule from public.income_entries where id = p_id;
  end if;
  update public.recurring_rules set cadence = p_cadence, end_date = p_end where id = v_rule;
  perform public.add_recurring_entries(p_today);
end;
$fn$;

-- Changes a rule like change_recurring. With p_next, it also repeats from that day, as often as p_cadence says.
create or replace function public.change_recurring_every(
  p_rule_id uuid, p_cadence text, p_next date, p_amount numeric, p_day integer, p_notes text, p_account_id uuid, p_card_id uuid, p_end date, p_enabled boolean, p_today date
) returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  if p_next is not null then
    perform public.clear_unconfirmed(p_rule_id, p_today);
    update public.recurring_rules
    set cadence = p_cadence, start_date = p_next, day_of_month = p_day, added_through = p_next - 1
    where id = p_rule_id and user_id = auth.uid();
  end if;
  perform public.change_recurring(p_rule_id, p_amount, p_day, p_notes, p_account_id, p_card_id, p_end, p_enabled, p_today);
end;
$fn$;

revoke all on function public.recurring_cadences(), public.repeat_entry_every(text, uuid, text, date, date),
  public.change_recurring_every(uuid, text, date, numeric, integer, text, uuid, uuid, date, boolean, date) from public, anon;
grant execute on function public.recurring_cadences(), public.repeat_entry_every(text, uuid, text, date, date),
  public.change_recurring_every(uuid, text, date, numeric, integer, text, uuid, uuid, date, boolean, date) to authenticated;

notify pgrst, 'reload schema';
