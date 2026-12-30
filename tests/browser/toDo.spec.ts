import { expect, test, type Page } from '@playwright/test'
import { openLedger } from './person'

/** The 1st of the month after this one, in India. */
const nextMonth = () => {
  const [year, month] = new Date(Date.now() + 5.5 * 3_600_000).toISOString().split('-').map(Number)
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10)
}

async function add(page: Page, type: string, fields: { date?: string; repeat?: boolean; amount?: string }) {
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Add entry' })
  await sheet.getByLabel('Entry type').fill(type)
  await sheet.getByLabel('Amount').fill(fields.amount ?? '100')
  if (fields.date) await sheet.getByLabel('Date', { exact: true }).fill(fields.date)
  if (fields.repeat) await sheet.getByRole('checkbox', { name: 'Repeat this entry' }).check()
  await sheet.getByRole('button', { name: 'Add entry' }).click()
  await expect(sheet).toBeHidden()
}

test('what waits to be confirmed takes a line each, and bills fold away meanwhile', async ({ page }) => {
  await openLedger(page)
  for (const type of ['Rent', 'Water', 'Mobile', 'Internet', 'Fuel', 'Insurance']) await add(page, type, { repeat: true })
  await add(page, 'Medical', { date: nextMonth(), amount: '700' })

  // Nothing waits this month, so its bills are open.
  const bills = page.getByRole('region', { name: 'Still to pay' })
  await expect(bills.getByRole('listitem').first()).toBeVisible()

  await page.getByRole('button', { name: 'Next month' }).click()
  const waiting = page.getByRole('region', { name: 'To confirm' })
  await expect(waiting.getByRole('listitem')).toHaveCount(5)
  for (const row of await waiting.getByRole('listitem').all()) expect((await row.boundingBox())!.height).toBeLessThan(56)
  await expect(waiting.getByRole('button', { name: /^Skip/ })).toHaveCount(0)
  await waiting.getByRole('button', { name: 'Show 1 more' }).click()
  await expect(waiting.getByRole('listitem')).toHaveCount(6)

  // Bills are one line with their total until they are opened.
  await expect(bills).toContainText('₹700.00')
  await expect(bills.getByRole('listitem')).toHaveCount(0)
  await bills.getByRole('button', { name: /^Still to pay/ }).click()
  await bills.getByRole('button', { name: 'Mark as paid: Medical' }).click()
  await expect(page.getByText(/Medical marked paid from Main bank/)).toBeVisible()
  await expect(bills).toHaveCount(0)

  await waiting.getByRole('button', { name: 'More for Rent' }).click()
  await waiting.getByRole('button', { name: 'Skip Rent this month' }).click()
  await expect(waiting.getByRole('listitem')).toHaveCount(5)
  await waiting.getByRole('button', { name: 'Confirm Water' }).click()
  await expect(page.getByText(/Water confirmed, paid from Main bank/)).toBeVisible()
  await expect(waiting.getByRole('listitem')).toHaveCount(4)
})
