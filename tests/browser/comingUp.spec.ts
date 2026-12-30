import { expect, test } from '@playwright/test'
import { balance, day, entry, goTo, openLedger } from './person'

test('an expense is written down, comes due, moves to the ledger and back', async ({ page }) => {
  await openLedger(page)
  await page.getByRole('button', { name: 'Coming up' }).click()
  const pane = page.getByRole('dialog', { name: 'Coming up' })
  await expect(pane.getByText('Nothing coming up yet')).toBeVisible()

  // It is the icon of Ledger in the top bar, so it opens from any month and any screen.
  await pane.getByRole('button', { name: 'Close' }).click()
  await goTo(page, 'Insights')
  await expect(pane).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Coming up' }).click()
  await expect(pane.getByText('Nothing coming up yet')).toBeVisible()
  await expect(page).toHaveURL(/#\/ledger$/)

  // The word goes to the Ledger and opens nothing.
  await pane.getByRole('button', { name: 'Close' }).click()
  await goTo(page, 'Insights')
  await goTo(page, 'Ledger')
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible()
  await expect(pane).toHaveCount(0)
  await page.getByRole('button', { name: 'Coming up' }).click()

  // A note and a month are needed, and nothing else is.
  await pane.getByRole('button', { name: 'Add expense' }).click()
  await pane.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(pane.getByRole('alert')).toHaveText('Write a note. Choose a month.')
  await pane.getByLabel('Note').fill('Bike service')
  await pane.locator('.coming-months button').first().click()
  await pane.getByLabel('Amount (optional)').fill('2000')
  await expect(pane.getByRole('status')).toContainText('would end with ₹48,000.00.')
  await pane.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(pane.getByText('Month ends with ₹48,000.00')).toBeVisible()
  await pane.getByRole('button', { name: 'Close' }).click()
  await expect(balance(page)).toHaveText('₹50,000.00')

  // Only its month is known, so it is ready from the 1st, and the date is asked for.
  const waiting = page.getByRole('region', { name: 'To confirm' })
  await expect(waiting).toContainText('From Coming up')
  await waiting.getByRole('button', { name: 'Add to ledger Bike service' }).click()
  const sheet = page.getByRole('dialog', { name: 'Add to ledger' })
  await sheet.getByRole('button', { name: 'Add to ledger' }).click()
  await expect(sheet.getByRole('alert')).toHaveText('Choose the date.')
  await sheet.getByLabel('Date', { exact: true }).fill(day(0))
  await sheet.locator('.entry-field-status select').selectOption('paid')
  await sheet.getByRole('button', { name: 'Add to ledger' }).click()
  await expect(balance(page)).toHaveText('₹48,000.00')
  await expect(entry(page, 'Bike service')).toBeVisible()
  await expect(waiting).toHaveCount(0)

  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(balance(page)).toHaveText('₹50,000.00')
  await expect(entry(page, 'Bike service')).toHaveCount(0)

  await waiting.getByRole('button', { name: 'More for Bike service' }).click()
  await waiting.getByRole('button', { name: 'Not now, Bike service' }).click()
  await expect(waiting).toHaveCount(0)
  await page.getByRole('button', { name: 'Coming up' }).click()
  await expect(pane.getByRole('button', { name: 'Add to ledger Bike service' })).toBeVisible()
  await pane.getByRole('button', { name: 'Delete Bike service' }).click()
  await expect(pane.getByText('Nothing coming up yet')).toBeVisible()
})
