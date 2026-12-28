import { expect, test, type Page } from '@playwright/test'
import { balance, entry, goTo, openLedger, openSection } from './person'

const cardOf = (page: Page, name: string) => page.locator('.deck-card').filter({ has: page.locator('header strong', { hasText: name }) })

test('money moves from the bank to a wallet and an overdraft', async ({ page }) => {
  await openLedger(page)
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Accounts & opening balances')
  const accounts = page.locator('#settings-accounts')
  await expect(accounts).toContainText('Savings')
  const add = async (name: string, type: string, fill: () => Promise<void>) => {
    await accounts.getByRole('button', { name: 'Add account' }).click()
    await accounts.getByLabel('Account name').fill(name)
    await accounts.getByLabel(/^Type/).selectOption(type)
    await fill()
    await accounts.getByRole('button', { name: 'Save account' }).click()
    await expect(accounts.locator('.settings-record').filter({ hasText: name })).toBeVisible()
  }
  await add('Paytm', 'Wallet', async () => { await expect(accounts.getByLabel('Last 4 digits')).toHaveCount(0) })
  await add('Business OD', 'Overdraft', async () => {
    await accounts.getByLabel('Opening balance', { exact: true }).fill('3000')
    await accounts.getByLabel('Overdraft limit').fill('10,000')
  })
  await expect(accounts.locator('.settings-record').filter({ hasText: 'Business OD' })).toContainText('-₹3,000.00')

  await goTo(page, 'Ledger')
  const spent = page.locator('.balance-parts > div').filter({ hasText: 'Outgoing' }).locator('dd')
  const before = await spent.innerText()
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Add entry' })
  await sheet.getByLabel('Entry type').fill('Transfer')
  await sheet.getByLabel('Amount').fill('2000')
  await sheet.getByLabel('From').selectOption({ label: 'Main bank' })
  await sheet.getByRole('button', { name: 'Add entry' }).click()
  await expect(sheet.getByRole('alert')).toContainText('Choose the account the money went to.')
  await sheet.getByLabel(/^To/).selectOption({ label: 'Paytm' })
  await sheet.getByRole('button', { name: 'Add entry' }).click()
  await expect(sheet).toBeHidden()
  await expect(balance(page)).toHaveText('₹48,000.00')
  await expect(cardOf(page, 'Paytm').locator('.deck-main b')).toHaveText('₹2,000.00')
  await expect(spent).toHaveText(before)
  await page.getByRole('button', { name: /^Money out/ }).click()
  await expect(entry(page, 'Main bank to Paytm')).toHaveCount(0)
  await page.getByRole('button', { name: /^All/ }).click()

  const row = entry(page, 'Main bank to')
  await row.getByRole('button', { name: 'Edit' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit entry' })
  await edit.getByLabel(/^To/).selectOption({ label: 'Business OD' })
  await edit.getByRole('button', { name: 'Save changes' }).click()
  await expect(cardOf(page, 'Business OD').locator('.deck-main')).toContainText('You owe ₹1,000.00, ₹9,000.00 of the limit left')
  await expect(cardOf(page, 'Paytm').locator('.deck-main b')).toHaveText('₹0.00')

  await row.getByRole('button', { name: 'Delete' }).click()
  await row.getByRole('button', { name: 'Confirm delete' }).click()
  await expect(balance(page)).toHaveText('₹50,000.00')
})
