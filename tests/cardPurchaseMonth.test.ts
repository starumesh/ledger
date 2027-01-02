import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'

const user = '11111111-1111-1111-1111-111111111111'
const added = '20261225120000_card_purchase_date.sql'
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
  `)
  for (const file of readdirSync('supabase/migrations').sort()) {
    // The others read purchase dates, or build on the one that does, so they are left out as well.
    if (![added, '20261231180000_lighter_loading.sql', '20270103090000_last_four_digits.sql', '20270107090000_entered_card_bills.sql', '20270108090000_account_types_and_transfers.sql', '20270109090000_family_ledger.sql', '20270110090000_family_everything.sql', '20270111090000_family_pots.sql', '20270112090000_private_one_entry.sql', '20270113090000_confirmed_card_bills.sql', '20270114090000_item_insights.sql', '20270116090000_extra_loan_payments.sql', '20270118090000_backup.sql', '20270120090000_category_spending.sql', '20270121090000_expense_tags.sql', '20270122090000_joint_accounts.sql', '20270123090000_shared_cards.sql'].includes(file)) await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  }
  await db.exec(`
    grant usage on schema auth to authenticated;
    grant execute on function auth.uid() to authenticated;
    -- New accounts here are approved. tests/approval.test.ts covers the ones that are not.
    alter table account_approvals alter approved set default true;
    insert into auth.users values ('${user}', 'a@example.com', '{"username":"usera","display_name":"User A"}');
    insert into credit_cards (user_id, name, bank, credit_limit, billing_day, due_day) values ('${user}', 'Old card', 'Bank', 100000, 15, 5);
    insert into expenses (user_id, card_id, name, amount, payment_method, billing_date, due_date, created_at, updated_at)
    select '${user}', id, v.name, 10, 'credit_card', v.bill::date, v.due::date, v.at::timestamptz, v.at::timestamptz
    from credit_cards, (values
      ('Entered same cycle', '2026-06-15', '2026-07-05', '2026-05-24 20:00+00'),
      ('Entered later', '2026-06-15', '2026-07-05', '2026-06-20 08:00+00')
    ) as v(name, bill, due, at);
  `)
  await db.exec(readFileSync(`supabase/migrations/${added}`, 'utf8'))
  await db.exec(`
    select set_config('request.jwt.claim.sub', '${user}', false);
    set role authenticated;
    insert into credit_cards (name, bank, credit_limit, billing_day, due_day) values ('Card', 'Bank', 100000, 15, 5);
  `)
}, 60000)

async function cardPurchases(month: string): Promise<string> {
  const { rows } = await db.query<{ total: string }>(`select month_report('${month}')->>'cardPurchases' as total`)
  return rows[0].total
}

describe('card purchase date in Postgres', () => {
  it('fills in older purchases only when the day they were entered fits the saved bill', async () => {
    const { rows } = await db.query<{ name: string; day: string | null; kept: boolean }>(`select name, purchase_date::text as day, updated_at = created_at as kept from expenses where name like 'Entered%' order by name`)
    expect(rows).toEqual([
      { name: 'Entered later', day: null, kept: true },
      { name: 'Entered same cycle', day: '2026-05-25', kept: true },
    ])
  })

  it('reports a purchase in the month it was bought, and an older one by its bill date', async () => {
    await db.exec(`
      insert into expenses (card_id, name, amount, payment_method, purchase_date, billing_date, due_date)
      select id, 'New', 103, 'credit_card', '2026-12-25', '2027-01-15', '2027-02-05' from credit_cards where name = 'Card';
      insert into expenses (card_id, name, amount, payment_method, billing_date, due_date)
      select id, 'Older', 50, 'credit_card', '2027-01-15', '2027-02-05' from credit_cards where name = 'Card';
    `)
    expect(await cardPurchases('2026-12-01')).toBe('103.00')
    expect(await cardPurchases('2027-01-01')).toBe('50.00')
    const { rows } = await db.query<{ day: string }>(`select purchase_date::text as day from expenses_v where name = 'New'`)
    expect(rows[0].day).toBe('2026-12-25')
  })
})
