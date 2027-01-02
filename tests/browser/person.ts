import { expect, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'

export const PASSWORD = 'correct-horse-1'

/** What the project owner can do. The key only works on the local Supabase. */
export const owner = createClient(process.env.API_URL ?? 'http://127.0.0.1:54321', process.env.SECRET_KEY || 'missing', { auth: { persistSession: false } })

let made = 0
/** A username nobody has, so that tests can run at the same time and more than once. */
export const newName = () => `t${Date.now().toString(36)}_${process.pid}_${made += 1}`

export async function createAccount(page: Page, username: string) {
  // The app allows 20 new accounts an hour from one address, which all of these tests share.
  expect((await owner.from('account_tries').delete().eq('kind', 'sign_up')).error).toBeNull()
  await page.goto('/#/register')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Email').fill('someone@example.com')
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByLabel('Confirm password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'Your account has been sent for approval' })).toBeVisible()
}

export async function approve(username: string) {
  const { data, error } = await owner.from('account_approvals').update({ approved: true }).eq('username', username).select()
  expect(error).toBeNull()
  expect(data).toHaveLength(1)
}

export async function signIn(page: Page, username: string, password = PASSWORD) {
  await page.goto('/#/login')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

/** An approved person with one bank account, looking at their ledger. */
export async function openLedger(page: Page): Promise<string> {
  const username = newName()
  await createAccount(page, username)
  await approve(username)
  await page.getByRole('button', { name: 'Back to sign in' }).click()
  await signIn(page, username)
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible()
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Accounts & opening balances')
  await page.getByRole('button', { name: 'Add account' }).click()
  await page.getByLabel('Account name').fill('Main bank')
  await page.getByLabel('Opening balance').fill('50000')
  await page.getByLabel('Opening date').fill(day(-60))
  await page.getByRole('button', { name: 'Save account' }).click()
  await expect(page.getByText('Account added.')).toBeVisible()
  await goTo(page, 'Ledger')
  await expect(balance(page)).toHaveText('₹50,000.00')
  return username
}

export const openSection = (page: Page, title: string) => page.locator('summary').filter({ hasText: title }).click()

export const goTo = (page: Page, screen: 'Ledger' | 'Investments' | 'Insights') => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: screen }).click()

/** The money in Main bank, on its card at the top of the ledger. */
export const balance = (page: Page) => page.locator('article, li, section, div').filter({ has: page.locator('> header', { hasText: 'Main bank' }) }).last().locator('.deck-main b')

/** The row of an entry in the Activity table. */
export const entry = (page: Page, name: string) => page.locator('#activity tbody tr').filter({ hasText: name })

/** A date some days from today, as India sees today. */
export const day = (offset: number) => new Date(Date.now() + 5.5 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10)

export async function addEntry(page: Page, fields: { type: string; amount: string; notes?: string; status?: string; loan?: string; card?: string; date?: string }) {
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Add entry' })
  await sheet.getByLabel('Entry type').fill(fields.type)
  await sheet.getByLabel('Amount').fill(fields.amount)
  if (fields.notes) await sheet.locator('.entry-field-notes input, .entry-field-notes textarea').fill(fields.notes)
  if (fields.loan) await sheet.locator('.entry-field-loan select').selectOption(fields.loan)
  if (fields.card) await sheet.locator('.entry-field-card select').selectOption(fields.card)
  // A card purchase starts without a date.
  if (fields.card || fields.date) await sheet.locator('.entry-field-date input').fill(fields.date ?? day(0))
  if (fields.status) await sheet.locator('.entry-field-status select').selectOption(fields.status)
  await sheet.getByRole('button', { name: 'Add entry' }).click()
  await expect(sheet).toBeHidden()
}

/** Links two people in Family. `page` ends on Settings, and `other` too. Both share everything, or only their bills. */
export async function linkFamily(page: Page, other: Page, theirs: string, everything = false): Promise<void> {
  const settings = (who: Page) => who.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await settings(page)
  await openSection(page, 'Share your ledger with one other person')
  await page.getByLabel('Their username').fill(theirs)
  await page.getByRole('switch', { name: 'Share everything' }).setChecked(everything)
  await page.getByRole('button', { name: 'Send invite' }).click()
  await expect(page.getByText('Invite sent', { exact: true })).toBeVisible()
  // The invite is looked for again when the page opens.
  await other.reload()
  await settings(other)
  await openSection(other, 'You have an invite')
  await expect(other.locator('#settings-family .family-invites')).toContainText('Nothing of yours is shared unless')
  await other.locator('#settings-family').getByRole('button', { name: 'Accept' }).click()
  await expect(other.getByText(/You are linked with/)).toBeVisible()
  // Accepting shares nothing back until it is chosen.
  await expect(other.getByRole('switch', { name: 'Bills' })).not.toBeChecked()
  const saved = other.waitForResponse(everything ? /set_family_everything/ : /set_family_bills/)
  await other.getByRole('switch', { name: everything ? 'Share everything' : 'Bills' }).click()
  expect((await saved).ok()).toBe(true)
  await page.reload()
}
