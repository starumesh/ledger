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

test('what waits to be confirmed and what is left to pay take a line each, and both fold', async ({ page }) => {
  await openLedger(page)
  for (const type of ['Rent', 'Water', 'Mobile', 'Internet', 'Fuel', 'Insurance', 'Food', 'Transport', 'Groceries', 'Household', 'Education']) await add(page, type, { repeat: true })
  await add(page, 'Medical', { date: nextMonth(), amount: '700' })

  const bills = page.getByRole('region', { name: 'Still to pay' })
  // Five at a time, until all are there.
  const rows = async (section: typeof bills, counts: number[]) => {
    await expect(section.getByRole('listitem')).toHaveCount(counts[0])
    for (const [index, count] of counts.slice(1).entries()) {
      await section.getByRole('button', { name: `Show ${count - counts[index]} more` }).click()
      await expect(section.getByRole('listitem')).toHaveCount(count)
    }
    await expect(section.getByRole('button', { name: /^Show \d/ })).toHaveCount(0)
    await section.getByRole('button', { name: 'Show fewer' }).click()
    await expect(section.getByRole('listitem')).toHaveCount(5)
  }
  await rows(bills, [5, 10, 11])

  await page.getByRole('button', { name: 'Next month' }).click()
  const waiting = page.getByRole('region', { name: 'To confirm' })
  await expect(waiting.getByRole('listitem')).toHaveCount(5)
  for (const row of await waiting.getByRole('listitem').all()) expect((await row.boundingBox())!.height).toBeLessThan(56)
  await expect(waiting.getByRole('button', { name: /^Skip/ })).toHaveCount(0)
  await rows(waiting, [5, 10, 11])

  // Both start open. Folded, each is one line with its count.
  await expect(bills.getByRole('listitem')).toHaveCount(1)
  for (const [section, title] of [[bills, /^Still to pay 1/], [waiting, /^To confirm 11/]] as const) {
    await section.getByRole('button', { name: title }).click()
    await expect(section.getByRole('listitem')).toHaveCount(0)
    await expect(section).not.toContainText('₹')
    expect((await section.boundingBox())!.height).toBeLessThan(64)
    await section.getByRole('button', { name: title }).click()
  }
  await expect(waiting.getByRole('listitem')).toHaveCount(5)
  await bills.getByRole('button', { name: 'Mark as paid: Medical' }).click()
  await expect(page.getByText(/Medical marked paid from Main bank/)).toBeVisible()
  await expect(bills).toHaveCount(0)

  await expect(waiting).toContainText('5 of 11')
  const first = waiting.getByRole('listitem').first()
  await first.getByRole('button', { name: /^More for/ }).click()
  await first.getByRole('button', { name: /^Skip/ }).click()
  await expect(waiting).toContainText('5 of 10')
  await first.getByRole('button', { name: /^Confirm/ }).click()
  await expect(page.getByText(/confirmed, paid from Main bank/)).toBeVisible()
  await expect(waiting).toContainText('5 of 9')
})
