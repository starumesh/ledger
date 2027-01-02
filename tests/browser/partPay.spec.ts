import { expect, test } from '@playwright/test'
import { addEntry, balance, entry, openLedger } from './person'

test('a bill is paid in parts, and a part can be taken back', async ({ page }) => {
  await openLedger(page)
  await addEntry(page, { type: 'Rent', amount: '1000', notes: 'Flat' })
  const bills = page.getByRole('region', { name: 'Still to pay' })
  const sheet = page.getByRole('dialog', { name: 'Pay part of Flat' })
  const pay = async (amount: string) => {
    await sheet.getByLabel('Amount paid').fill(amount)
    await sheet.getByRole('button', { name: 'Save payment' }).click()
  }

  await bills.getByRole('button', { name: 'Pay part: Flat' }).click()
  await pay('1000.01')
  await expect(sheet.getByText('This is more than what is left to pay.')).toBeVisible()
  await pay('400')
  await expect(page.getByText('Flat part paid from Main bank.')).toBeVisible()
  await expect(balance(page)).toHaveText('₹49,600.00')
  await expect(bills).toContainText('₹600.00')
  await expect(bills).toContainText('part paid of ₹1,000.00')
  await expect(entry(page, 'Flat')).toContainText('₹600.00 left to pay')

  // An amount below what is paid already is refused.
  await entry(page, 'Flat').getByRole('button', { name: 'Edit' }).click()
  const form = page.getByRole('dialog', { name: 'Edit entry' })
  await form.getByLabel('Amount').fill('300')
  await form.getByRole('button', { name: 'Save changes' }).click()
  await expect(form.getByText(/You have already paid ₹400.00 of this/)).toBeVisible()
  await form.getByRole('button', { name: 'Cancel' }).click()

  // From the list as well, where the earlier part shows.
  await entry(page, 'Flat').getByRole('button', { name: 'Pay part: Flat' }).click()
  await expect(sheet.getByRole('region', { name: 'Paid so far' }).getByRole('listitem')).toHaveCount(1)
  await pay('600')
  await expect(page.getByText('Flat paid from Main bank.')).toBeVisible()
  await expect(bills.getByRole('listitem')).toHaveCount(0)
  await expect(balance(page)).toHaveText('₹49,000.00')

  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(balance(page)).toHaveText('₹49,600.00')
  await bills.getByRole('button', { name: 'Pay part: Flat' }).click()
  await sheet.getByRole('button', { name: /^Remove the payment/ }).click()
  await expect(page.getByText(/^Payment of .* removed from Flat\./)).toBeVisible()
  await expect(balance(page)).toHaveText('₹50,000.00')
  await expect(entry(page, 'Flat')).not.toContainText('left to pay')
})

test('a repeating bill can be paid in part before it is confirmed', async ({ page }) => {
  await openLedger(page)
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'Add entry' })
  await form.getByLabel('Entry type').fill('Water')
  await form.getByLabel('Amount').fill('500')
  await form.getByRole('checkbox', { name: 'Repeat this entry' }).check()
  await form.getByRole('button', { name: 'Add entry' }).click()
  await expect(form).toBeHidden()
  await page.getByRole('button', { name: 'Next month' }).click()

  const waiting = page.getByRole('region', { name: 'To confirm' })
  await waiting.getByRole('button', { name: 'More for Water' }).click()
  await waiting.getByRole('button', { name: 'Pay part: Water' }).click()
  const sheet = page.getByRole('dialog', { name: 'Pay part of Water' })
  await sheet.getByLabel('Amount paid').fill('200')
  await sheet.getByRole('button', { name: 'Save payment' }).click()
  // The rest is a bill like any other.
  await expect(waiting).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Still to pay' })).toContainText('₹300.00')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(waiting.getByRole('listitem')).toHaveCount(1)
})
