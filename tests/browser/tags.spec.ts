import { expect, test } from '@playwright/test'
import { entry, goTo, openLedger, openSection } from './person'

test('a tag can be added, filtered by in Insights, added later, renamed and deleted', async ({ page }) => {
  await openLedger(page)
  const add = async (type: string, amount: string, tag?: string) => {
    await page.getByRole('button', { name: 'Add entry', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'Add entry' })
    await sheet.getByLabel('Entry type').fill(type)
    await sheet.getByLabel('Amount').fill(amount)
    if (tag) {
      await sheet.getByRole('button', { name: 'Add a tag' }).click()
      await sheet.getByLabel('Tag', { exact: true }).fill(tag)
      await sheet.getByLabel('Tag', { exact: true }).press('Enter')
      await expect(sheet.getByRole('button', { name: `Tag: ${tag}` })).toBeVisible()
      await expect(sheet.getByLabel('Tag', { exact: true })).toBeHidden()
    }
    await sheet.getByRole('button', { name: 'Add entry' }).click()
    await expect(sheet).toBeHidden()
  }
  await add('Groceries', '700')
  await add('Clothes', '300', 'Child')
  await expect(page.locator('#activity')).not.toContainText('Child')

  const people = page.getByRole('group', { name: 'Who it was for' })
  const openCategories = async () => {
    await goTo(page, 'Insights')
    await page.getByRole('group', { name: 'Insights by' }).getByRole('button', { name: 'Categories' }).click()
  }
  await openCategories()
  await expect(people.getByRole('button')).toHaveText(['All₹1,000.00', 'Child₹300.00', 'No tag₹700.00'])
  await people.getByRole('button', { name: 'Child' }).click()
  await expect(page.locator('.category-spent')).toContainText('Spent for Child')
  await expect(page.locator('.category-spent b')).toHaveText('₹300.00')
  await expect(page.locator('.category-list li')).toHaveCount(1)
  await page.getByRole('button', { name: /^Clothes/ }).click()
  await expect(page.locator('.category-entries li')).toHaveCount(1)
  await expect(page.locator('.category-limit')).toHaveCount(0)

  // The tag of an entry that had none, in another case.
  await goTo(page, 'Ledger')
  await entry(page, 'Groceries').getByRole('button', { name: /^Edit/ }).click()
  const edit = page.getByRole('dialog', { name: 'Edit entry' })
  await edit.getByRole('button', { name: 'Add a tag' }).click()
  await edit.getByLabel('Tag', { exact: true }).fill('child')
  await edit.getByRole('button', { name: 'Save changes' }).click()
  await expect(edit).toBeHidden()
  await entry(page, 'Groceries').getByRole('button', { name: /^Edit/ }).click()
  await edit.getByRole('button', { name: 'Tag: Child' }).click()
  await edit.getByRole('button', { name: 'Remove the tag' }).click()
  await expect(edit.getByRole('button', { name: 'Add a tag' })).toBeVisible()
  await edit.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Tags')
  await page.getByRole('button', { name: 'Rename tag Child' }).click()
  await page.getByLabel('Tag name').fill('Mia')
  await page.getByRole('button', { name: 'Save tag' }).click()
  await expect(page.getByText('Tag saved as Mia.')).toBeVisible()
  await openCategories()
  await expect(people.getByRole('button')).toHaveText(['All₹1,000.00', 'Mia₹1,000.00'])

  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'Tags')
  await page.getByRole('button', { name: 'Delete tag Mia', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm Delete tag Mia' }).click()
  await expect(page.getByText('Mia deleted. Its entries are kept.')).toBeVisible()
  await openCategories()
  await expect(people).toHaveCount(0)
  await expect(page.locator('.category-spent b')).toHaveText('₹1,000.00')
})
