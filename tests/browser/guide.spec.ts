import { expect, test } from '@playwright/test'
import { day, goTo, openLedger } from './person'

test('a pot with nothing linked shows what fits, and the investment chosen counts towards it', async ({ page }) => {
  await openLedger(page)
  await goTo(page, 'Investments')
  await page.getByRole('button', { name: 'Guide', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: /National Savings Certificate/ }).click()
  await expect(page.getByRole('dialog').getByText('Check before you choose')).toBeVisible()
  await expect(page.getByRole('dialog').getByText(/Check today’s rate on the official page below, or ask your bank/)).toBeVisible()
  await page.getByRole('button', { name: 'Back' }).click()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Add pot' }).first().click()
  const form = page.getByRole('dialog', { name: 'Add pot' })
  await form.getByLabel('What is it for?').fill('New bike')
  await form.getByLabel('Target amount').fill('90000')
  await form.getByLabel('Target date (optional)').fill(day(3 * 366))
  await form.getByRole('button', { name: 'Add pot' }).click()

  await page.getByRole('button', { name: 'See what fits New bike' }).click()
  const fits = page.getByRole('dialog', { name: 'What fits New bike' })
  const list = (title: string) => fits.locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  await expect(list('Fits this pot').getByText('Post office time deposit')).toBeVisible()
  await expect(list('Does not fit').getByText('Gold funds (ETF)')).toBeVisible()
  await fits.getByRole('group', { name: /value falls/ }).getByRole('button', { name: 'Yes' }).click()
  await expect(list('Fits this pot').getByText('Gold funds (ETF)')).toBeVisible()
  await list('Fits this pot').getByRole('button', { name: /Gold funds/ }).click()
  await page.getByRole('button', { name: 'Add one to this pot' }).click()

  const add = page.getByRole('dialog', { name: 'Add investment' })
  await expect(add.getByText('It will count towards your New bike pot.')).toBeVisible()
  await expect(add.getByLabel('Section')).toHaveValue('Gold')
  await add.getByLabel('Investment name').fill('Gold units')
  // The guide opens over the form, and closing it keeps what was typed.
  await add.getByRole('button', { name: 'About this type' }).click()
  await expect(page.getByRole('dialog', { name: 'Gold funds (ETF)' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(add.getByLabel('Investment name')).toHaveValue('Gold units')
  await add.getByLabel('Invested so far').fill('9000')
  await add.getByRole('button', { name: 'Add investment' }).click()

  await expect(page.getByText('Gold units added.')).toBeVisible()
  await expect(page.getByText('10% saved')).toBeVisible()
  await expect(page.getByText('Not sure where to keep this money?')).toHaveCount(0)
})
