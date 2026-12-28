import { expect, test } from '@playwright/test'
import { addEntry, entry, goTo, openLedger, openSection } from './person'

test('two cards with the same name are told apart by their last 4 digits', async ({ page }) => {
  await openLedger(page)
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Accounts & opening balances')
  await page.getByRole('button', { name: 'Edit Main bank' }).click()
  await page.getByLabel('Last 4 digits').fill('9012')
  await page.getByRole('button', { name: 'Save account' }).click()
  await expect(page.getByText('Account updated.')).toBeVisible()

  await openSection(page, 'Credit cards, people / vendors & loans')
  for (const [typed, kept] of [['1111', '1111'], ['4000 0000 0000 2222', '2222']]) {
    await page.getByRole('button', { name: 'Add credit card' }).click()
    await page.getByLabel('Card name').fill('Travel card')
    await page.getByLabel('Last 4 digits').fill('12')
    await page.getByRole('button', { name: 'Save card' }).click()
    await expect(page.getByText('Enter all of the last 4 digits')).toBeVisible()
    await page.getByLabel('Last 4 digits').fill(typed)
    await expect(page.getByLabel('Last 4 digits')).toHaveValue(kept)
    await page.getByRole('button', { name: 'Save card' }).click()
    // The form also shows the digits, so wait until it has closed.
    await expect(page.getByRole('button', { name: 'Save card' })).toHaveCount(0)
    await expect(page.getByRole('cell', { name: kept, exact: true })).toBeVisible()
  }
  await page.getByRole('button', { name: 'Add loan' }).click()
  await expect(page.getByLabel('Loan name')).toHaveCount(0)
  await page.getByLabel('Lender').selectOption('Main bank ••9012')
  await page.getByLabel('Loan name').fill('Bike loan')
  await page.getByLabel('Last 4 digits').fill('7788')
  await page.getByLabel('Outstanding amount').fill('60000')
  await page.getByLabel('Monthly EMI').fill('5000')
  await page.getByRole('button', { name: 'Save loan' }).click()
  await expect(page.getByText('Loan added.')).toBeVisible()
  await goTo(page, 'Ledger')

  for (const digits of ['••1111', '••2222', '••7788', '••9012']) await expect(page.locator('.deck-card header').filter({ hasText: digits })).toHaveCount(1)
  await addEntry(page, { type: 'Card expense', amount: '750', notes: 'Shoes', card: 'Travel card ••2222' })
  await expect(entry(page, 'Shoes')).toContainText('Travel card ••2222')
  await expect(entry(page, 'Bike loan')).toContainText('Bike loan ••7788')

  // Editing keeps the entry on its own card.
  await entry(page, 'Shoes').getByRole('button', { name: 'Edit' }).click()
  await expect(page.getByRole('dialog', { name: 'Edit entry' }).locator('.entry-field-card select option:checked')).toHaveText('Travel card ••2222')
  await page.getByRole('dialog', { name: 'Edit entry' }).getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await page.getByLabel('Search entries').fill('1111')
  await expect(entry(page, 'Shoes')).toHaveCount(0)
  await page.getByLabel('Search entries').fill('2222')
  await expect(entry(page, 'Shoes')).toBeVisible()
})
