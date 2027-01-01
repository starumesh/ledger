import { expect, test, type Page } from '@playwright/test'
import { addEntry, goTo, openLedger } from './person'

const figure = (page: Page, label: string) => page.locator('.stat-row dt').getByText(label, { exact: true }).locator('xpath=following-sibling::dd')

test('Insights shows accounts and people, one or several at a time', async ({ page }) => {
  await openLedger(page)
  await addEntry(page, { type: 'Groceries', amount: '700', status: 'paid' })
  await goTo(page, 'Insights')
  const pages = page.getByRole('group', { name: 'Insights by' })
  await expect(pages.getByRole('button', { name: 'Overall' })).toHaveAttribute('aria-pressed', 'true')

  await pages.getByRole('button', { name: 'Accounts' }).click()
  await expect(figure(page, 'Spent')).toContainText('₹700.00')
  await expect(figure(page, 'Balance today')).toContainText('₹49,300.00')
  const account = page.getByRole('button', { name: /^Main bank/ })
  await account.click()
  await expect(account).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Only Main bank.')).toBeVisible()
  await expect(page.locator('.item-entries tbody tr')).toHaveCount(1)
  await account.click()
  await expect(page.getByRole('button', { name: 'All accounts' })).toHaveAttribute('aria-pressed', 'true')

  await pages.getByRole('button', { name: 'Loans' }).click()
  await expect(page.getByText('No loans yet')).toBeVisible()
  await pages.getByRole('button', { name: 'Overall' }).click()
  await expect(page.getByText('Actual closing cash')).toBeVisible()
})
