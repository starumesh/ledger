import { expect, test, type Page } from '@playwright/test'
import { entry, goTo, openLedger, openSection } from './person'

const settings = (page: Page) => page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
const bell = (page: Page) => page.locator('.reminder-bell > button')
/** The card of an account at the top of the ledger. */
const card = (page: Page, name: string) => page.locator('.deck-card').filter({ has: page.locator('header strong', { hasText: name }) })
const held = (page: Page, name: string) => card(page, name).locator('.deck-main b')

/** Adds something paid at once from an account. */
async function pay(page: Page, account: string, type: string, amount: string, more: (sheet: ReturnType<Page['getByRole']>) => Promise<void> = async () => undefined) {
  await page.getByRole('button', { name: 'Add entry', exact: true }).filter({ visible: true }).last().click()
  const sheet = page.getByRole('dialog', { name: 'Add entry' })
  await sheet.getByLabel('Entry type').fill(type)
  await sheet.getByLabel('Amount').fill(amount)
  await sheet.locator('.entry-field-status select').selectOption('paid')
  await sheet.locator('.entry-field-account select').selectOption({ label: account })
  await more(sheet)
  await sheet.getByRole('button', { name: 'Add entry' }).click()
  return sheet
}

test('a couple uses one account, and each keeps their own entries', async ({ page, browser }) => {
  test.setTimeout(150_000)
  const other = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()
  const [mine, theirs] = await Promise.all([openLedger(page), openLedger(other)])

  // The account is made and the partner invited in one go. Nothing is filled in.
  await settings(page)
  await openSection(page, 'Accounts & opening balances')
  await page.getByRole('button', { name: 'Add account' }).click()
  await page.getByLabel('Account name').fill('HDFC Joint')
  await page.getByLabel('Opening balance').fill('80000')
  await page.getByRole('switch', { name: 'Joint account' }).click()
  await expect(page.locator('#settings-accounts').getByLabel('Their username')).toHaveValue('')
  await page.getByRole('button', { name: 'Save account' }).click()
  await expect(page.getByText('Enter the username of the person to invite, or switch off Joint account.')).toBeVisible()
  await page.locator('#settings-accounts').getByLabel('Their username').fill(theirs)
  await page.getByRole('button', { name: 'Save account' }).click()
  await expect(page.getByText('Account saved. If this person uses Ledger, they’ll see your invite.')).toBeVisible()
  await expect(page.getByRole('article').filter({ hasText: 'HDFC Joint' })).toContainText('invite sent')

  // It counts for the partner only once they accept, which also links the two in Family.
  await other.reload()
  await expect(card(other, 'HDFC Joint')).toHaveCount(0)
  await bell(other).click()
  const invite = other.getByRole('article', { name: 'Invite to HDFC Joint' })
  await expect(invite).toContainText('It also links you with')
  await invite.getByRole('button', { name: 'Accept' }).click()
  await expect(held(other, 'HDFC Joint')).toHaveText('₹80,000.00')
  await expect(card(other, 'HDFC Joint')).toContainText('Joint')
  await expect(other.getByRole('switch', { name: 'Family' })).toBeVisible()

  await goTo(page, 'Ledger')
  await page.reload()
  await expect(bell(page)).toHaveAccessibleName(/1 new on joint accounts/)

  // Both add to it at the same moment, and both see one balance.
  const sheets = await Promise.all([pay(page, 'HDFC Joint (joint)', 'Groceries', '1200'), pay(other, 'HDFC Joint (joint)', 'Electricity', '3000')])
  for (const sheet of sheets) await expect(sheet).toBeHidden()
  for (const who of [page, other]) {
    await who.reload()
    await expect(held(who, 'HDFC Joint')).toHaveText('₹75,800.00')
  }
  await expect(card(page, 'HDFC Joint')).toContainText('You spent₹1,200.00')
  await expect(card(page, 'HDFC Joint')).toContainText(`${theirs} spent₹3,000.00`)
  await expect(page.getByText(`${theirs}, from joint accounts: -₹3,000.00`)).toBeVisible()
  await expect(entry(page, 'Groceries')).toBeVisible()
  await expect(entry(page, 'Electricity')).toHaveCount(0)

  // The bell says what the other one added. Tapping it opens the account.
  await bell(page).click()
  await page.getByRole('button', { name: `${theirs} added Electricity ₹3,000.00 on HDFC Joint` }).click()
  const list = page.getByRole('dialog', { name: 'Entries on HDFC Joint' })
  await expect(list.getByRole('listitem').filter({ hasText: 'Electricity' })).toContainText(theirs)
  await expect(list.getByRole('listitem').filter({ hasText: 'Groceries' })).toContainText('You')
  await list.getByRole('button', { name: 'Close' }).click()
  await expect(bell(page)).not.toHaveAccessibleName(/new on joint accounts/)

  // The same purchase is asked about, and a private one shows only its amount.
  const twin = await pay(other, 'HDFC Joint (joint)', 'Food', '1200')
  await expect(twin.getByRole('alert').filter({ hasText: `${mine} already added ₹1,200.00` })).toBeVisible()
  await twin.getByRole('button', { name: 'Cancel' }).click()
  await pay(page, 'HDFC Joint (joint)', 'Surprise gift', '500', (sheet) => sheet.getByRole('checkbox', { name: /^Keep private from/ }).check())
  await other.reload()
  await bell(other).click()
  await other.getByRole('button', { name: `${mine} added a private entry of ₹500.00 on HDFC Joint` }).click()
  await expect(other.getByRole('dialog', { name: 'Entries on HDFC Joint' }).getByRole('listitem').filter({ hasText: 'Private' })).toContainText('₹500.00')
  await expect(other.getByText('Surprise gift')).toHaveCount(0)
  await other.getByRole('dialog').getByRole('button', { name: 'Close' }).click()

  // Family counts it once, for both alike.
  for (const who of [page, other]) {
    await who.reload()
    await who.getByRole('switch', { name: 'Family' }).click()
    await expect(held(who, 'HDFC Joint')).toHaveText('₹75,300.00')
    await expect(who.locator('.balance-figure')).toHaveText('₹4,700.00')
    await expect(card(who, 'HDFC Joint')).toContainText('Spent₹4,700.00')
    await who.getByRole('switch', { name: 'Family' }).click()
  }

  // Net worth has half of it.
  await goTo(page, 'Investments')
  await expect(page.getByText('HDFC Joint is joint, so half counts as yours: ₹37,650.00 of ₹75,300.00.')).toBeVisible()

  // Stopping leaves the balance with the one who made it, and the partner's own entry with the partner.
  await settings(other)
  await openSection(other, 'Accounts & opening balances')
  await other.getByRole('button', { name: 'Edit HDFC Joint' }).click()
  await expect(other.getByLabel('Opening balance')).toHaveCount(0)
  await other.getByRole('button', { name: 'Stop sharing this account' }).click()
  await other.getByRole('button', { name: 'Stop sharing', exact: true }).click()
  await expect(other.getByText('HDFC Joint is no longer joint.')).toBeVisible()
  await goTo(other, 'Ledger')
  await expect(other.locator('#activity').getByText('Electricity').filter({ visible: true }).first()).toBeVisible()
  await expect(card(other, 'HDFC Joint')).toHaveCount(0)
  await goTo(page, 'Ledger')
  await page.reload()
  await expect(held(page, 'HDFC Joint')).toHaveText('₹75,300.00')
  await expect(bell(page)).toHaveAccessibleName(/1 new on joint accounts/)
  await card(page, 'HDFC Joint').getByRole('button', { name: 'Entries' }).click()
  await expect(list.getByRole('listitem').filter({ hasText: 'Spent while this was joint' })).toContainText(theirs)
  await expect(list.getByText('Electricity')).toHaveCount(0)
})
