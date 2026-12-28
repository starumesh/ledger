import { expect, test } from '@playwright/test'
import { goTo, openLedger, openSection } from './person'

test('a card EMI takes from the limit until its months run out', async ({ page }) => {
  await openLedger(page)
  const settings = async () => {
    await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
    await openSection(page, 'Cards, people / vendors & loans')
  }
  await settings()
  await page.getByRole('button', { name: 'Add card' }).click()
  await page.getByLabel('Card name').fill('Travel card')
  await page.getByLabel('Credit limit').fill('100000')
  await page.getByRole('button', { name: 'Save card' }).click()
  await expect(page.getByText('Card added.')).toBeVisible()

  await page.getByRole('button', { name: 'Add loan' }).click()
  await page.getByLabel('Paid from').selectOption('Credit card')
  await page.getByLabel('Name', { exact: true }).fill('Phone')
  await page.getByLabel('Monthly EMI').fill('5000')
  await page.getByLabel('Months left').fill('6')
  await expect(page.getByLabel('Outstanding amount')).toHaveValue('30000.00')
  await page.getByRole('button', { name: 'Save card EMI' }).click()
  await expect(page.getByText('Card EMI added.')).toBeVisible()
  const row = page.locator('.settings-directory tr').filter({ hasText: 'Phone' })
  await expect(row).toContainText('Travel card')
  await expect(row).toContainText('₹30,000.00')
  await expect(row).toContainText(/6Closes \w{3} \d{4}/)

  await goTo(page, 'Ledger')
  const card = page.locator('.deck-card').filter({ hasText: 'Travel card' })
  await expect(card).toContainText('Available limit ₹70,000.00 of ₹1,00,000.00')
  await expect(card).toContainText(/Card EMIs ₹30,000\.00 left, 6 months, closes/)
  await card.getByRole('button', { name: /Card health/ }).click()
  await expect(page.getByRole('dialog')).toContainText('₹30,000.00 of ₹1,00,000.00 owed')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(page.locator('#activity tbody tr').filter({ hasText: 'Phone' })).toHaveCount(1)
  await page.getByRole('button', { name: 'Previous month' }).click()

  // A prepayment leaves fewer months, and what is left follows.
  await settings()
  await page.getByRole('button', { name: 'Edit Phone' }).click()
  await page.getByLabel('Months left').fill('2')
  await expect(page.getByLabel('Outstanding amount')).toHaveValue('10000.00')
  await page.getByRole('button', { name: 'Save card EMI' }).click()
  await expect(page.getByText('Card EMI updated.')).toBeVisible()
  await goTo(page, 'Ledger')
  await expect(card).toContainText('Available limit ₹90,000.00')

  await settings()
  await page.getByRole('button', { name: 'Delete Phone' }).click()
  await row.getByRole('button').last().click()
  await expect(page.getByText('Card EMI deleted.')).toBeVisible()
  await goTo(page, 'Ledger')
  await expect(card).toContainText('Available limit ₹1,00,000.00')
  await expect(card).not.toContainText('Card EMIs')
})
