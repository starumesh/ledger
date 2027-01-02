import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { addEntry, balance, entry, goTo, openLedger, openSection } from './person'

const openSettings = (page: Page) => page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()

test('a backup brings a ledger back, and adds nothing twice', async ({ page, browser }) => {
  await openLedger(page)
  await addEntry(page, { type: 'Groceries', amount: '1200', notes: 'From the market', status: 'paid' })
  await expect(balance(page)).toHaveText('₹48,800.00')

  await openSettings(page)
  await openSection(page, 'Export data')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download backup' }).click()
  const file = await (await download).path()
  expect(readFileSync(file, 'utf8')).toContain('From the market')
  const choose = (on: Page, path = file) => on.locator('#settings-import input[type=file]').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: readFileSync(path) })

  await openSection(page, 'Import data')
  const preview = page.getByRole('group', { name: 'What this backup adds' })
  await choose(page)
  await expect(preview).toContainText('there is nothing to add')
  await preview.getByRole('button', { name: 'Close' }).click()
  await page.locator('#settings-import input[type=file]').setInputFiles({ name: 'entries.csv', mimeType: 'text/csv', buffer: Buffer.from('Date,Type') })
  await expect(page.getByRole('alert')).toContainText('A CSV file is for spreadsheets')

  await goTo(page, 'Ledger')
  await entry(page, 'From the market').getByRole('button', { name: 'Delete' }).click()
  await entry(page, 'From the market').getByRole('button', { name: 'Confirm delete' }).click()
  await expect(balance(page)).toHaveText('₹50,000.00')
  await openSettings(page)
  await openSection(page, 'Import data')
  await choose(page)
  await expect(preview).toContainText('1 entry')
  await expect(preview).toContainText('deleted on purpose')
  await preview.getByRole('button', { name: 'Add to my ledger' }).click()
  await expect(page.getByText('Added 1 entry.')).toBeVisible()
  await goTo(page, 'Ledger')
  await expect(balance(page)).toHaveText('₹48,800.00')

  // Someone else's ledger, which already has an account of the same name.
  const other = await (await browser.newContext()).newPage()
  await openLedger(other)
  await openSettings(other)
  await openSection(other, 'Import data')
  await choose(other)
  await expect(other.getByRole('group', { name: 'What this backup adds' })).toContainText('This backup is from another ledger')
  await other.getByRole('button', { name: 'Add to my ledger' }).click()
  await expect(other.getByText('Added 1 account, 1 entry.')).toBeVisible()
  await expect(other.locator('#settings-accounts summary')).toContainText('2 accounts')
})

test('investments and pots download for a spreadsheet', async ({ page }) => {
  await openLedger(page)
  await openSettings(page)
  await openSection(page, 'Export data')
  await page.getByLabel('What to download').selectOption({ label: 'Savings pots' })
  await expect(page.getByLabel('Period')).toHaveCount(0)
  await page.getByRole('button', { name: 'Download CSV' }).click()
  await expect(page.getByText('There are no savings pots to download yet.')).toBeVisible()
})
