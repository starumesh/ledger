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

  // Paying the other person's bill asks for an account of one's own, and moves the bill.
  await other.getByRole('button', { name: 'I paid House rent' }).click()
  const pay = other.getByRole('dialog', { name: 'Pay House rent' })
  await pay.getByLabel('Paid from your account or card').selectOption({ label: 'Main bank' })
  await pay.getByRole('button', { name: 'Mark as paid' }).click()
  await expect(other.getByText(/It is now in your ledger/)).toBeVisible()
  await expect(rent).toContainText('paid')
  await expect(rent).toHaveClass(/tone-two/)
  await expect(other.locator('.balance-figure')).toHaveText('₹25,000.00')

  // Its owner can take it back, and it is then still to pay again.
  await goTo(page, 'Ledger')
  await family(page).click()
  await page.getByRole('button', { name: 'Take back House rent' }).filter({ visible: true }).click()
  await expect(page.getByText(/House rent is back in your ledger/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Mark as paid: House rent' }).filter({ visible: true }).first()).toBeVisible()
  await family(page).click()
  await other.reload()
  await family(other).click()
  await other.getByRole('button', { name: 'I paid House rent' }).click()
  await pay.getByLabel('Paid from your account or card').selectOption({ label: 'Main bank' })
  await pay.getByRole('button', { name: 'Mark as paid' }).click()
  await expect(other.getByText(/It is now in your ledger/)).toBeVisible()

  // Selecting an account shares all of it, and the other person can add to it.
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Linked with')
  await page.getByRole('switch', { name: 'Main bank' }).click()
  await expect(page.getByRole('switch', { name: 'Main bank' })).toBeChecked()
  await other.reload()
  await family(other).click()
  await expect(entry(other, 'Own snacks')).toBeVisible()
  await expect(other.getByText('Not shown')).toBeVisible()
  // Only its owner uses it.
  await expect(other.getByRole('button', { name: 'Add entry to Main bank' })).toHaveCount(0)

  // Both see the same, in the same colors.
  await goTo(page, 'Ledger')
  await family(page).click()
  await expect(entry(page, 'Own snacks').getByRole('button', { name: 'Edit' })).toBeVisible()
  for (const person of [page, other]) {
    await expect(entry(person, 'House rent')).toHaveClass(/tone-two/)
    await expect(entry(person, 'Own snacks')).toHaveClass(/tone-one/)
    await expect(person.locator('.balance-figure')).toHaveText('₹25,700.00')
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
  await expect(entry(other, 'Internet')).toHaveCount(0)
  // Both see it wait, and either can confirm it, in the ledger of its owner.
  const waits = other.getByRole('region', { name: 'To confirm' })
  await expect(waits.getByRole('listitem').filter({ hasText: 'Internet' })).toHaveClass(/tone-one/)
  await expect(other.getByRole('region', { name: /to pay$/ }).getByText('Internet')).toHaveCount(0)
  await expect(waits.getByRole('button', { name: 'More for Internet' })).toHaveCount(0)
  const confirm = async () => {
    await waits.getByRole('button', { name: 'Confirm Internet' }).click()
    const form = other.getByRole('dialog', { name: 'Confirm Internet' })
    await form.getByLabel('Paid from your account or card').selectOption({ label: 'Main bank' })
    await form.getByRole('button', { name: 'Confirm' }).click()
  }
  await confirm()
  await expect(other.getByText(/Internet paid from Main bank/)).toBeVisible()
  await expect(entry(other, 'Internet')).toContainText('paid')
  await other.getByRole('button', { name: 'Undo' }).click()
  await expect(waits).toContainText('Internet')
  await confirm()
  await expect(entry(other, 'Internet')).toContainText('paid')
  await page.reload()
  await page.getByRole('button', { name: 'Next month' }).click()
  await family(page).click()
  await expect(entry(page, 'Internet')).toContainText('paid')
  for (const person of [page, other]) await person.getByRole('button', { name: 'This month' }).click()

  // The colors speak for themselves: nothing explains them.
  await expect(entry(page, 'House rent')).toBeVisible()
  await expect(page.getByRole('group', { name: 'Whose entries' })).toHaveCount(0)
  await expect(page.getByText('The color shows who entered it.')).toHaveCount(0)
})
