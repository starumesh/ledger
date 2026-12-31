import { expect, test, type Page } from '@playwright/test'
import { addEntry, entry, goTo, linkFamily, openLedger, openSection } from './person'

const family = (page: Page) => page.getByRole('switch', { name: 'Family' })
const settings = (page: Page) => page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()

test('everything is shared unless it is private, and a bill goes to whoever paid it', async ({ page, browser }) => {
  const other = await (await browser.newContext()).newPage()
  const [, theirs] = await Promise.all([openLedger(page), openLedger(other)])
  await linkFamily(page, other, theirs, true)

  await goTo(page, 'Ledger')
  await addEntry(page, { type: 'Groceries', amount: '700', notes: 'Own snacks', status: 'paid' })
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Add entry' })
  await sheet.getByLabel('Entry type').fill('Salary')
  await sheet.getByLabel('Amount').fill('5000')
  await sheet.locator('.entry-field-notes input').fill('Side job')
  await sheet.getByRole('checkbox', { name: /^Keep private from/ }).check()
  await sheet.getByRole('button', { name: 'Add entry' }).click()
  await expect(entry(page, 'Side job')).toBeVisible()

  // A bill that is not tied to an account.
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  await sheet.getByLabel('Entry type').fill('Internet')
  await sheet.getByLabel('Amount').fill('999')
  await sheet.getByLabel('Account').selectOption('')
  await sheet.getByRole('checkbox', { name: 'Repeat this entry' }).check()
  await expect(sheet.getByText('You choose the account each time')).toBeVisible()
  await sheet.getByRole('button', { name: 'Add entry' }).click()
  await expect(sheet).toBeHidden()

  await goTo(other, 'Ledger')
  await family(other).click()
  await expect(entry(other, 'Own snacks')).toBeVisible()
  await expect(other.getByText('Side job')).toHaveCount(0)

  // The other person pays it this time, from their own account.
  await other.getByRole('button', { name: 'Next month' }).click()
  const waits = other.getByRole('region', { name: 'To confirm' })
  await waits.getByRole('button', { name: 'Confirm Internet' }).click()
  const form = other.getByRole('dialog', { name: 'Confirm Internet' })
  await form.getByLabel('Who paid').selectOption('me')
  await form.getByRole('button', { name: 'Confirm' }).click()
  await expect(form.getByText('Choose the account or card it was paid from.')).toBeVisible()
  await form.getByLabel('Paid from').selectOption({ label: 'Main bank' })
  await form.getByRole('button', { name: 'Confirm' }).click()
  await expect(other.getByText(/It is now in your ledger/)).toBeVisible()
  await expect(entry(other, 'Internet')).toHaveClass(/tone-two/)
  await family(other).click()
  await expect(entry(other, 'Internet')).toContainText('paid')
  await page.reload()
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'To confirm' })).toHaveCount(0)

  // Taking it back returns the bill to its owner.
  await family(other).click()
  await entry(other, 'Internet').getByRole('button', { name: 'Delete' }).click()
  await entry(other, 'Internet').getByRole('button', { name: /delete/i }).first().click()
  await expect(waits).toContainText('Internet')

  // Turned off, only what is chosen is shared, and bills.
  await settings(page)
  await openSection(page, 'Linked with')
  await expect(page.getByRole('switch', { name: 'Main bank' })).toBeDisabled()
  await page.getByRole('switch', { name: 'Share everything' }).click()
  await expect(page.getByRole('switch', { name: 'Main bank' })).toBeEnabled()
  await expect(page.getByRole('switch', { name: 'Main bank' })).not.toBeChecked()
  await other.getByRole('button', { name: 'This month' }).click()
  await expect(other.getByRole('heading', { name: 'Activity' })).toBeVisible()
  await expect(entry(other, 'Own snacks')).toHaveCount(0)
})
