import { expect, test, type Page } from '@playwright/test'
import { addEntry, entry, goTo, linkFamily, openLedger, openSection } from './person'

const family = (page: Page) => page.getByRole('switch', { name: 'Family' })

test('two people see one ledger, and who entered what', async ({ page, browser }) => {
  const other = await (await browser.newContext()).newPage()
  const [, theirs] = await Promise.all([openLedger(page), openLedger(other)])
  await linkFamily(page, other, theirs)

  // A bill is shared by itself. What was paid at once from an account that is not selected is not.
  await goTo(page, 'Ledger')
  await addEntry(page, { type: 'Rent', amount: '25000', notes: 'House rent' })
  await addEntry(page, { type: 'Groceries', amount: '700', notes: 'Own snacks', status: 'paid' })
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Add entry' })
  await sheet.getByLabel('Entry type').fill('Gifts')
  await sheet.getByLabel('Amount').fill('900')
  await sheet.locator('.entry-field-notes input').fill('Surprise')
  await sheet.getByRole('checkbox', { name: /^Keep private from/ }).check()
  await sheet.getByRole('button', { name: 'Add entry' }).click()
  await expect(entry(page, 'Surprise')).toBeVisible()

  await goTo(other, 'Ledger')
  await family(other).click()
  const rent = entry(other, 'House rent')
  await expect(rent).toBeVisible()
  await expect(rent.getByRole('button', { name: 'Edit' })).toHaveCount(0)
  await expect(other.getByText('Own snacks')).toHaveCount(0)
  await expect(other.getByText('Surprise')).toHaveCount(0)

  // Taking back a payment that was made with the entry leaves a bill, which is shared. Undoing that hides it again.
  await entry(page, 'Own snacks').getByRole('button', { name: /^Mark as not paid/ }).click()
  await expect(page.getByText(/now counts as a bill/)).toBeVisible()
  await other.reload()
  await family(other).click()
  await expect(entry(other, 'Own snacks')).toBeVisible()
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(entry(page, 'Own snacks').getByRole('button', { name: /^Mark as not paid/ })).toBeVisible()
  await other.reload()
  await family(other).click()
  await expect(rent).toBeVisible()
  await expect(other.getByText('Own snacks')).toHaveCount(0)

  // Noting a payment settles it in Family only.
  await other.getByRole('button', { name: 'I paid House rent' }).click()
  await other.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await expect(entry(other, 'House rent').first()).toContainText('paid')
  await expect(other.locator('.balance-figure')).toHaveText('₹25,000.00')

  // Selecting an account shares all of it, and the other person can add to it.
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Linked with')
  await page.getByRole('switch', { name: 'Main bank' }).click()
  await expect(page.getByRole('switch', { name: 'Main bank' })).toBeChecked()
  await other.reload()
  await family(other).click()
  await expect(entry(other, 'Own snacks')).toBeVisible()
  await expect(other.getByText('Not shown')).toBeVisible()
  await other.getByRole('button', { name: 'Add entry to Main bank' }).click()
  const form = other.getByRole('dialog', { name: 'Add entry to Main bank' })
  await form.getByLabel('Amount').fill('320')
  await form.getByLabel('Note (optional)').fill('Milk')
  await form.getByRole('button', { name: 'Add', exact: true }).click()
  const milk = entry(other, 'Milk')
  await expect(milk).toContainText('You')
  await milk.getByRole('button', { name: 'Edit' }).click()
  await other.getByRole('dialog', { name: 'Edit entry' }).getByLabel('Amount').fill('350')
  await other.getByRole('button', { name: 'Save changes' }).click()
  await expect(milk).toContainText('₹350.00')

  // Both see the same, in the same colors.
  await goTo(page, 'Ledger')
  await family(page).click()
  await expect(entry(page, 'Milk')).toContainText('₹350.00')
  await expect(entry(page, 'Milk').getByRole('button', { name: 'Edit' })).toHaveCount(0)
  await expect(entry(page, 'Own snacks').getByRole('button', { name: 'Edit' })).toBeVisible()
  for (const person of [page, other]) {
    await expect(entry(person, 'Milk')).toHaveClass(/tone-two/)
    await expect(entry(person, 'Own snacks')).toHaveClass(/tone-one/)
    await expect(person.locator('.balance-figure')).toHaveText('₹26,050.00')
  }
  // A repeating entry is only in Activity once its owner has confirmed it.
  await family(page).click()
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  await sheet.getByLabel('Entry type').fill('Internet')
  await sheet.getByLabel('Amount').fill('999')
  await sheet.getByRole('checkbox', { name: 'Repeat this entry' }).check()
  await sheet.getByRole('button', { name: 'Add entry' }).click()
  await expect(sheet).toBeHidden()
  for (const person of [page, other]) await person.getByRole('button', { name: 'Next month' }).click()
  await expect(page.getByRole('region', { name: 'To confirm' })).toContainText('Internet')
  await family(page).click()
  await expect(page.getByRole('region', { name: 'To confirm' })).toContainText('Internet')
  await expect(entry(page, 'Internet')).toHaveCount(0)
  await expect(other.getByRole('region', { name: 'Still to pay' })).toContainText('Internet')
  await expect(entry(other, 'Internet')).toHaveCount(0)
  for (const person of [page, other]) await person.getByRole('button', { name: 'This month' }).click()

  await page.getByRole('group', { name: 'Whose entries' }).getByRole('button', { name: 'You' }).click()
  await expect(entry(page, 'Milk')).toHaveCount(0)
  await expect(entry(page, 'Own snacks')).toBeVisible()
})
