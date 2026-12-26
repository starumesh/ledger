/**
 * Brings a database up to date with supabase/migrations. Each file runs once, and is written down in the same table the
 * Supabase CLI uses, so `supabase migration list` shows the same thing.
 *
 * The first files were pasted into the SQL editor by hand, so nothing wrote them down. RUN_BY_HAND says how to see that
 * each of those has run. Files added later need nothing here.
 */

const relation = (name) => `to_regclass('public.${name}') is not null`
const routine = (signature) => `to_regprocedure('public.${signature}') is not null`
const column = (table, name) => `exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = '${table}' and column_name = '${name}')`
const trigger = (name) => `exists (select 1 from pg_trigger where tgname = '${name}')`

/** Something the file adds and no earlier one does. */
export const RUN_BY_HAND = {
  '20261218120000': relation('profiles'),
  '20261218120100': relation('receivables_v'),
  '20261218120200': `exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'preferences_update')`,
  '20261218130000': `coalesce(not has_function_privilege('authenticated', to_regprocedure('public.username_available(text)'), 'execute'), false)`,
  '20261218140000': routine('build_obligation_installments(uuid, numeric, integer, date)'),
  '20261218150000': relation('people'),
  '20261218160000': column('expenses', 'person_name'),
  '20261218170000': trigger('card_statement_payments_touch'),
  '20261218180000': routine('adjust_projection_for_opening(jsonb, date, date)'),
  '20261218190000': relation('month_opening_balances'),
  '20261225120000': column('expenses', 'purchase_date'),
  '20261225130000': routine('card_purchase_balances(date)'),
  '20261226090000': trigger('card_payments_statement_cleanup'),
  '20261226120000': relation('statement_uploads'),
  '20261227090000': relation('investments'),
  '20261228090000': routine('add_recurring_entries(date)'),
  '20261228150000': relation('investment_values'),
  '20261229090000': relation('savings_pots'),
  '20261230090000': relation('family_links'),
  '20261230120000': routine('recurring_cadences()'),
  '20261231090000': relation('account_approvals'),
  '20261231120000': relation('help_requests'),
  '20261231150000': routine('pay_card_bill(uuid, uuid, numeric, date, uuid)'),
  '20261231160000': relation('account_tries'),
  '20261231180000': routine('insights_activity(date, date, text[])'),
}

const quoted = (value) => `'${value.replaceAll("'", "''")}'`

/** Dollar quotes around a file, with a tag that is not in it. */
function whole(text) {
  let tag = 'file'
  while (text.includes(`$${tag}$`)) tag += '_'
  return `$${tag}$${text}$${tag}$`
}

/**
 * `files` is a list of { name, sql }. `query` runs SQL and gives back the rows of its last statement. The statements of one
 * query must succeed or fail together, as PostgreSQL does with several statements sent at once.
 * Gives back the names of the files it ran.
 */
export async function updateDatabase({ query, files, log = () => undefined }) {
  const all = files
    .map((file) => ({ ...file, version: file.name.split('_')[0], title: file.name.replace(/^\d+_/, '').replace(/\.sql$/, '') }))
    .sort((left, right) => left.version.localeCompare(right.version))
  const twice = all.find((file, index) => file.version === all[index + 1]?.version)
  if (twice) throw new Error(`Two database files start with ${twice.version}. Give one of them another number.`)

  await query(`
    create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
    alter table supabase_migrations.schema_migrations add column if not exists statements text[], add column if not exists name text;
  `)
  const recorded = new Set((await query('select version from supabase_migrations.schema_migrations')).map((row) => row.version))

  // Files that were run by hand are written down, not run again.
  const unknown = all.filter((file) => !recorded.has(file.version) && RUN_BY_HAND[file.version])
  const present = []
  if (unknown.length) {
    const [found] = await query(`select ${unknown.map((file) => `(${RUN_BY_HAND[file.version]}) as "${file.version}"`).join(', ')}`)
    present.push(...unknown.filter((file) => found[file.version]))
    for (const file of present) recorded.add(file.version)
  }

  const waiting = all.filter((file) => !recorded.has(file.version))
  const newest = [...recorded].sort().at(-1) ?? ''
  const skipped = waiting.filter((file) => file.version < newest)
  // An older file could undo part of a newer one, so a person has to decide.
  if (skipped.length) throw new Error(`These database files have not run, but newer ones have: ${skipped.map((file) => file.name).join(', ')}. Nothing was changed. See "Migrations" in docs/SUPABASE_SETUP.md.`)

  if (present.length) {
    await query(`insert into supabase_migrations.schema_migrations (version, name) values ${present.map((file) => `(${quoted(file.version)}, ${quoted(file.title)})`).join(', ')} on conflict (version) do nothing`)
    log(`Already in the database: ${present.map((file) => file.name).join(', ')}`)
  }
  for (const file of waiting) {
    log(`Running ${file.name}`)
    try {
      await query(`${file.sql}\n;\ninsert into supabase_migrations.schema_migrations (version, name, statements) values (${quoted(file.version)}, ${quoted(file.title)}, array[${whole(file.sql)}]);`)
    } catch (error) {
      throw new Error(`${file.name} failed, and nothing from it was kept: ${error.message}`, { cause: error })
    }
  }
  if (!waiting.length) log('The database is up to date.')
  return waiting.map((file) => file.name)
}
