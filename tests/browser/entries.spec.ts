import { expect, test } from '@playwright/test'
import { addEntry, balance, day, entry, goTo, openLedger, openSection } from './person'

test('an expense is added, paid, undone and deleted', async ({ page }) => {
  await openLedger(page)
  await addEntry(page, { type: 'Electricity', amount: '1250.50', notes: 'December bill' })
  const row = entry(page, 'December bill')
  await expect(row).toContainText('₹1,250.50')
  await expect(balance(page)).toHaveText('₹50,000.00')

  await row.getByRole('button', { name: /^Mark as paid/ }).click()
  await expect(page.getByText(/marked paid from Main bank/)).toBeVisible()
  await expect(balance(page)).toHaveText('₹48,749.50')

  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(balance(page)).toHaveText('₹50,000.00')

  await row.getByRole('button', { name: 'Edit' }).click()
  const sheet = page.getByRole('dialog', { name: 'Edit entry' })
  await sheet.getByLabel('Amount').fill('1000')
  await sheet.locator('.entry-field-status select').selectOption('paid')
  await sheet.getByRole('button', { name: 'Save changes' }).click()
  await expect(balance(page)).toHaveText('₹49,000.00')

  await row.getByRole('button', { name: 'Delete' }).click()
  await row.getByRole('button', { name: 'Confirm delete' }).click()
  await expect(row).toHaveCount(0)
  await expect(balance(page)).toHaveText('₹50,000.00')
})

test('income received goes into the account', async ({ page }) => {
  await openLedger(page)
  await addEntry(page, { type: 'Salary', amount: '80000', notes: 'Pay' })
  await expect(balance(page)).toHaveText('₹50,000.00')
  await entry(page, 'Pay').getByRole('button', { name: /^Mark as received/ }).click()
  await expect(balance(page)).toHaveText('₹1,30,000.00')
})

test('a loan EMI is paid from the entry form', async ({ page }) => {
  await openLedger(page)
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Credit cards, people / vendors & loans')
  await page.getByRole('button', { name: 'Add loan' }).click()
  await page.getByLabel('Loan name').fill('Bike loan')
  await page.getByLabel('Outstanding amount').fill('60000')
  await page.getByLabel('Monthly EMI').fill('5000')
  await page.getByLabel('Interest rate').fill('12')
  await page.getByRole('button', { name: 'Save loan' }).click()
  await expect(page.getByText('Loan added.')).toBeVisible()
  await goTo(page, 'Ledger')

  await addEntry(page, { type: 'Loan EMI', amount: '5000', loan: 'Bike loan' })
  await expect(page.getByText(/Bike loan EMI due .* paid from Main bank/)).toBeVisible()
  await expect(balance(page)).toHaveText('₹45,000.00')

  // The money left the bank, so deleting the loan does not give it back.
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Credit cards, people / vendors & loans')
  const loan = page.getByRole('row').filter({ hasText: 'Bike loan' })
  await expect(loan).toContainText('12%')
  await loan.getByRole('button', { name: 'Delete loan' }).click()
  await loan.getByRole('button').last().click()
  await expect(page.getByText('Loan deleted. EMIs you already paid stay in your ledger.')).toBeVisible()
  await expect(loan).toHaveCount(0)
  await goTo(page, 'Ledger')
  await expect(balance(page)).toHaveText('₹45,000.00')
  await expect(entry(page, 'Bike loan')).toBeVisible()
  await goTo(page, 'Insights')
  await expect(page.getByText('EMI interest paid').locator('xpath=following-sibling::dd')).toHaveText(/600/)
})

test('every screen opens without an error', async ({ page }) => {
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()) })
  await openLedger(page)
  await addEntry(page, { type: 'Mutual fund', amount: '2000', notes: day(0) })
  for (const screen of ['Investments', 'Insights', 'Ledger'] as const) {
    await goTo(page, screen)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('main h1')).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
  }
  expect(problems).toEqual([])
})
