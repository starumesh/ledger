import { expect, test } from '@playwright/test'
import { goTo, openLedger, openSection } from './person'

test('a card bill is typed on the card, edited and undone', async ({ page }) => {
  await openLedger(page)
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Cards, people / vendors & loans')
  await page.getByRole('button', { name: 'Add card' }).click()
  await page.getByLabel('Card name').fill('Travel card')
  await page.getByRole('button', { name: 'Save card' }).click()
  await expect(page.getByText('Card added.')).toBeVisible()
  await goTo(page, 'Ledger')

  const card = page.locator('.deck-card').filter({ hasText: 'Travel card' })
  const due = card.locator('.deck-main b')
  const sheet = page.getByRole('dialog', { name: 'Travel card bill' })
  await card.getByRole('button', { name: 'Enter bill' }).click()
  await sheet.getByRole('button', { name: 'Save bill' }).click()
  await expect(sheet.getByRole('alert')).toContainText('Enter the total due')
  await sheet.getByLabel('Total due').fill('25,000')
  const dueDate = await sheet.getByLabel('Due date').inputValue()
  await sheet.getByLabel('Due date').fill('2020-01-05')
  await sheet.getByRole('button', { name: 'Save bill' }).click()
  await expect(sheet.getByRole('alert')).toContainText('Choose a due date in')
  await sheet.getByLabel('Due date').fill(dueDate)
  await expect(sheet.getByRole('status')).toContainText('becomes ₹25,000.00')
  await sheet.getByRole('button', { name: 'Save bill' }).click()
  await expect(due).toHaveText('₹25,000.00')

  await card.getByRole('button', { name: 'Edit bill' }).click()
  await expect(sheet.getByLabel('Total due')).toHaveValue('25000')
  await sheet.getByLabel('Total due').fill('18000')
  await sheet.getByRole('button', { name: 'Save bill' }).click()
  await expect(due).toHaveText('₹18,000.00')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(due).toHaveText('₹25,000.00')

  await card.getByRole('button', { name: 'Edit bill' }).click()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()

  // On a phone the form sits at the bottom, where the tabs must not cover it.
  await page.setViewportSize({ width: 375, height: 812 })
  await card.getByRole('button', { name: 'Edit bill' }).click()
  await sheet.getByLabel('Total due').fill('19000')
  await sheet.getByRole('button', { name: 'Save bill' }).click({ timeout: 5000 })
  await expect(due).toHaveText('₹19,000.00')
})
