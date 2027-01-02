import { expect, test } from '@playwright/test'
import { addEntry, goTo, openLedger, openSection } from './person'

test('a category shows what was spent, warns about its limit, and can be merged', async ({ page }) => {
  await openLedger(page)
  await addEntry(page, { type: 'Groceries', amount: '700', status: 'paid' })
  await addEntry(page, { type: 'Food', amount: '100' })

  await goTo(page, 'Insights')
  await page.getByRole('group', { name: 'Insights by' }).getByRole('button', { name: 'Categories' }).click()
  await expect(page.locator('.category-spent b')).toHaveText('₹800.00')
  await page.getByRole('button', { name: /^Groceries/ }).click()
  await page.getByRole('button', { name: 'Set a limit' }).click()
  await page.getByLabel('Limit for each month').fill('0')
  await page.getByRole('button', { name: 'Save limit' }).click()
  await expect(page.getByText('Enter a limit above zero.')).toBeVisible()
  await page.getByLabel('Limit for each month').fill('850')
  await page.getByRole('button', { name: 'Save limit' }).click()
  await expect(page.getByText('Limit saved for Groceries.')).toBeVisible()

  await goTo(page, 'Ledger')
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Add entry' })
  await sheet.getByLabel('Entry type').fill('Groceries')
  await sheet.getByLabel('Amount').fill('200')
  await expect(sheet.locator('.limit-note')).toHaveText('Groceries will be ₹50.00 over its limit of ₹850.00 for this month.')
  await sheet.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Categories')
  await page.getByRole('button', { name: 'Rename or merge Food' }).click()
  await page.getByLabel('Merge into').selectOption('Groceries')
  await page.getByRole('button', { name: 'Merge into Groceries' }).click()
  await expect(page.getByText('Food is now part of Groceries.')).toBeVisible()

  // ₹800 of ₹850 is close to the limit, which the bell lists.
  await goTo(page, 'Ledger')
  await page.getByRole('button', { name: /^Reminders, .*1 category near or over the limit/ }).click()
  await page.getByRole('button', { name: 'See Groceries' }).click()
  await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible()
  await expect(page.locator('.category-limit')).toContainText('₹50.00 left of ₹850.00')
  await expect(page.locator('.category-entries li')).toHaveCount(2)
})
