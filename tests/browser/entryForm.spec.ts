import { expect, test, type Locator, type Page } from '@playwright/test'
import { day, entry, openLedger } from './person'

const open = async (page: Page) => {
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  return page.getByRole('dialog', { name: 'Add entry' })
}
const box = async (part: Locator) => (await part.boundingBox())!

test('an entry type can be picked, searched for with the keyboard, or typed', async ({ page }) => {
  await openLedger(page)
  const sheet = await open(page)
  const type = sheet.getByLabel('Entry type', { exact: true })
  const list = sheet.getByRole('listbox')
  await type.click()
  await list.getByRole('option', { name: 'Electricity' }).click()
  await expect(type).toHaveValue('Electricity')
  await expect(list).toBeHidden()

  // The form stays as it is while a name is only half typed, and Enter picks the match without saving.
  await type.click()
  await type.pressSequentially('sala')
  await expect(sheet.locator('.entry-field-dueDate')).toBeVisible()
  await expect(list.getByRole('option')).toHaveText(['Salary', 'Use “sala” as its own type'])
  await type.press('Enter')
  await expect(type).toHaveValue('Salary')
  await expect(sheet.locator('.entry-field-dueDate')).toHaveCount(0)
  await expect(sheet.getByRole('alert')).toHaveCount(0)

  await type.click()
  await type.pressSequentially('elec')
  await list.getByRole('option', { name: 'Electricity' }).click()
  await expect(type).toHaveValue('Electricity')

  // The match that starts with the letters comes before one that has them further in, such as Medical.
  await type.click()
  await type.pressSequentially('ca')
  await expect(list.locator('.is-active')).toHaveText('Card expense')
  await type.press('Escape')

  // Typing again replaces the chosen type, and Escape closes only the list.
  await type.press('ArrowDown')
  await type.press('ArrowDown')
  await type.press('Escape')
  await expect(type).toHaveValue('Electricity')
  await expect(sheet).toBeVisible()
  await type.press('ArrowDown')
  await type.pressSequentially('Pet care')
  await sheet.getByLabel('Amount').fill('300')
  await expect(type).toHaveValue('Pet care')
  await sheet.getByRole('button', { name: 'Add entry' }).click()
  await expect(sheet).toBeHidden()
  await expect(entry(page, 'Pet care')).toContainText('₹300.00')
})

for (const width of [360, 1280]) {
  test(`fields side by side are the same size at a width of ${width}`, async ({ page }) => {
    // The form is measured at rest, not while it slides in.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openLedger(page)
    await page.setViewportSize({ width, height: 800 })
    const sheet = await open(page)
    await sheet.getByLabel('Entry type', { exact: true }).fill('Rent')
    await sheet.getByLabel('Amount').fill('100')
    const level = async (left: Locator, right: Locator) => {
      const [one, other] = [await box(left), await box(right)]
      expect(other.y).toBe(one.y)
      expect(other.height).toBe(one.height)
      expect(Math.abs(other.width - one.width)).toBeLessThan(1)
    }
    await level(sheet.locator('.entry-field-account select'), sheet.locator('.entry-field-person input'))
    await level(sheet.locator('.entry-field-date input'), sheet.locator('.entry-field-dueDate input'))
    expect((await box(sheet.locator('.entry-field-status select'))).width).toBeCloseTo((await box(sheet.locator('.entry-rows').first())).width, 0)
    await sheet.getByRole('checkbox', { name: 'Repeat this entry' }).check()
    await level(sheet.getByLabel('Repeats'), sheet.getByLabel('End date (optional)'))
  })
}

test('a card expense starts without a date and asks for it', async ({ page }) => {
  await openLedger(page)
  const sheet = await open(page)
  const date = sheet.getByLabel('Date', { exact: true })
  const type = sheet.getByLabel('Entry type', { exact: true })
  await expect(date).toHaveValue(day(0))
  await type.fill('Card expense')
  await expect(date).toHaveValue('')
  await sheet.getByLabel('Amount').fill('100')
  await sheet.getByRole('button', { name: 'Add entry' }).click()
  await expect(sheet.getByRole('alert')).toContainText('Choose the date.')
  await type.fill('Rent')
  await expect(date).toHaveValue(day(0))
  // A date the person chose stays.
  await date.fill(day(-3))
  await type.fill('Card expense')
  await expect(date).toHaveValue(day(-3))
})
