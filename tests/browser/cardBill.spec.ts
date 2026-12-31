import { expect, test } from '@playwright/test'
import { entry, goTo, openLedger, openSection } from './person'

test('a card bill is typed on the card, edited and undone', async ({ page }) => {
  await openLedger(page)
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Credit cards, people / vendors & loans')
  await page.getByRole('button', { name: 'Add credit card' }).click()
  await page.getByLabel('Card name').fill('Travel card')
  // Billed on the 1st and due on the 28th, so this month's bill is always out and next month's never is.
  await page.getByLabel('Due day').fill('28')
  await page.getByRole('button', { name: 'Save card' }).click()
  await expect(page.getByText('Credit card added.')).toBeVisible()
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
  await page.setViewportSize({ width: 1280, height: 900 })

  // An entry on the card is only a record while the bill is entered.
  const bill = entry(page, 'Card bill due')
  await expect(bill).toContainText('Entered by you')
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  const add = page.getByRole('dialog', { name: 'Add entry' })
  // What is bought on the 1st is still on this month's bill, so on that day the entry is dated the 2nd.
  const afterBillDay = async () => {
    const date = add.getByLabel('Date', { exact: true })
    await date.fill((await date.inputValue()).replace(/-01$/, '-02'))
  }
  await add.getByLabel('Entry type').fill('Card expense')
  await add.getByLabel('Amount').fill('30000')
  await add.locator('.entry-field-card select').selectOption({ index: 1 })
  await afterBillDay()
  await add.getByRole('button', { name: 'Add entry' }).click()
  await expect(add).toBeHidden()
  await expect(due).toHaveText('₹19,000.00')

  // Next month's bill is not out yet. The entry above belongs to it, and adds up to it until an amount is entered.
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(bill).toContainText('Added up from your entries')
  await expect(due).toHaveText('₹30,000.00')
  await card.getByRole('button', { name: 'Enter outstanding' }).click()
  await sheet.getByLabel('Outstanding amount').fill('12000')
  await sheet.getByRole('button', { name: 'Save outstanding' }).click()
  await expect(due).toHaveText('₹12,000.00')
  await expect(card.getByRole('button', { name: 'Edit outstanding' })).toBeVisible()
  await expect(bill).toContainText('Outstanding entered by you')

  // Until the bill date, a new entry is added on top, and comes off again when it is deleted.
  const addExpense = async (amount: string) => {
    await page.getByRole('button', { name: 'Add entry', exact: true }).click()
    await add.getByLabel('Entry type').fill('Card expense')
    await add.getByLabel('Amount').fill(amount)
    await add.locator('.entry-field-card select').selectOption({ index: 1 })
    await afterBillDay()
    await add.getByRole('button', { name: 'Add entry' }).click()
    await expect(add).toBeHidden()
  }
  await addExpense('500')
  await expect(due).toHaveText('₹12,500.00')
  await expect(bill).toContainText('Added up from your outstanding amount and entries')
  await expect(bill).toContainText('You entered ₹12,000.00')
  await page.getByRole('button', { name: 'Previous month' }).click()
  const small = entry(page, 'Card expense').filter({ hasText: '₹500.00' })
  await small.getByRole('button', { name: 'Delete' }).click()
  await expect(small).toContainText('This also takes ₹500.00 off the card bill.')
  await small.getByRole('button', { name: 'Confirm delete' }).click()
  await expect(small).toHaveCount(0)
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(due).toHaveText('₹12,000.00')
  await expect(bill).toContainText('Outstanding entered by you')

  await bill.getByRole('button', { name: 'Delete' }).click()
  await expect(bill).toContainText('The bill goes back to ₹30,000.00')
  await bill.getByRole('button', { name: 'Keep entry' }).click()

  await page.getByRole('button', { name: 'Previous month' }).click()
  const record = entry(page, 'Card expense')
  await record.getByRole('button', { name: 'Delete' }).click()
  await expect(record).toContainText('The card bill stays at ₹12,000.00.')
  await record.getByRole('button', { name: 'Confirm delete' }).click()
  await expect(record).toHaveCount(0)
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(due).toHaveText('₹12,000.00')
})
