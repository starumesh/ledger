-- Lets a person download everything in their ledger as one file, and add what is in such a file back to a ledger.
-- Run it after 20270114090000_item_insights.sql. It can be run again. It changes no saved entries.
--
-- Importing only ever adds. Anything that is in the ledger already stays exactly as it is, so the same file can be imported
-- twice, and an old file cannot undo later changes. Sharing with Family, sign-in details and what the screens show are not in the file.

/**
 * What a backup holds, in the order it is put back. `source` is the table. A section with a `parent` is part of something
 * else, such as the payments of an expense, and is only added together with it. `same` has the columns that show that an
 * entry was typed in again after it was deleted.
 * A new table with a person's own data has to be listed here. tests/backup.test.ts checks that. A table that a later file
 * adds can be listed already, and is left out until it is there.
 */
create or replace function public.backup_sections()
returns table (place integer, section text, source text, parent text, parent_column text, same text[])
language sql
stable
set search_path = public, pg_temp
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
    (25, 'category_limits', 'category_limits', null, null, null)
  ) as s (place, section, source, parent, parent_column, same)
  where to_regclass('public.' || s.source) is not null
$fn$;

/** Everything in the person's ledger. It is text, so that the browser cannot round a figure on its way to the file. */
create or replace function public.ledger_backup()
returns text
language plpgsql
stable
set search_path = public, pg_temp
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

/**
 * Adds what is in a backup and not in the ledger. With p_save false it does the same and then takes it all back, so that the
 * person can first see what would be added. All of it is added or none of it.
 *
 * A file from the same ledger matches by id. A file from another one gets ids made from its own and this person's, so importing
 * it again still finds everything.
 */
create or replace function public.import_backup(p_file text, p_save boolean)
returns jsonb
language plpgsql
set search_path = public, pg_temp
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

-- These fill in or work out something when a row is added. What comes from a backup already has it.
drop trigger if exists investments_valued on public.investments;
create trigger investments_valued before insert or update on public.investments
for each row when (coalesce(current_setting('ledger.importing', true), '') <> 'on') execute function public.stamp_investment_value();

drop trigger if exists investments_z_closed on public.investments;
create trigger investments_z_closed before insert or update on public.investments
for each row when (coalesce(current_setting('ledger.importing', true), '') <> 'on') execute function public.stamp_investment_closed();

drop trigger if exists investments_keep_value on public.investments;
create trigger investments_keep_value after insert or update on public.investments
for each row when (coalesce(current_setting('ledger.importing', true), '') <> 'on') execute function public.keep_investment_value();

drop trigger if exists investments_pot_note on public.investments;
create trigger investments_pot_note after insert or delete or update of pot_id on public.investments
for each row when (coalesce(current_setting('ledger.importing', true), '') <> 'on') execute function public.note_pot_investment();

drop trigger if exists statement_uploads_entered on public.statement_uploads;
create trigger statement_uploads_entered before insert or update on public.statement_uploads
for each row when (coalesce(current_setting('ledger.importing', true), '') <> 'on') execute function public.note_entered_bill();

drop trigger if exists loan_payments_sync on public.loan_installment_payments;
create trigger loan_payments_sync after insert on public.loan_installment_payments
for each row when (coalesce(current_setting('ledger.importing', true), '') <> 'on') execute function public.sync_installment_paid();

revoke all on function public.backup_sections() from public, anon;
revoke all on function public.ledger_backup() from public, anon;
revoke all on function public.import_backup(text, boolean) from public, anon;
grant execute on function public.backup_sections() to authenticated;
grant execute on function public.ledger_backup() to authenticated;
grant execute on function public.import_backup(text, boolean) to authenticated;

notify pgrst, 'reload schema';
