import { expect, test } from '@playwright/test'
import { day, entry, goTo, openLedger, openSection } from './person'

const shown = (iso: string) => {
  const [year, month, date] = iso.split('-').map(Number)
  const name = new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })
  return `${date} ${name}${iso.slice(0, 4) === day(0).slice(0, 4) ? '' : ` ${year}`}`
}

test('a recurring payment is in Activity only once it is confirmed, with the day it was paid', async ({ page }) => {
  await openLedger(page)
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, 'people / vendors & loans')
  await page.getByRole('button', { name: /^Add (credit )?card$/ }).click()
  await page.getByLabel('Card name').fill('Travel card')
  await page.getByRole('button', { name: 'Save card' }).click()
  await expect(page.getByText(/ard added\./)).toBeVisible()
  await openSection(page, 'Recurring entries')
  for (const [name, source] of [['Netflix', 'Travel card'], ['Gym', 'Main bank']]) {
    await page.getByRole('button', { name: 'Add recurring payment' }).click()
    const form = page.locator('#settings-recurring form')
    await form.getByLabel('Name').fill(name)
    await form.getByLabel('Amount').fill('649')
    await form.getByLabel('Paid from').selectOption(source)
    await form.getByLabel('Next payment').fill(day(0))
    await form.getByRole('button', { name: 'Save payment' }).click()
    await expect(page.getByText(new RegExp(`${name} added`))).toBeVisible()
  }
  await goTo(page, 'Ledger')

  const waiting = page.getByRole('region', { name: 'To confirm' })
  for (const name of ['Netflix', 'Gym']) {
    await expect(waiting.getByRole('listitem').filter({ hasText: name })).toBeVisible()
    await expect(entry(page, name)).toHaveCount(0)
  }
  for (const name of ['Netflix', 'Gym']) {
    await waiting.getByRole('button', { name: `Confirm ${name}` }).click()
    await expect(entry(page, name).locator('.col-due')).toHaveText(shown(day(0)))
  }
  await expect(waiting).toHaveCount(0)
  await expect(page.getByRole('columnheader', { name: 'Due / expected / paid date' })).toBeVisible()

  // Taking it back returns it to To confirm.
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(entry(page, 'Gym')).toHaveCount(0)
  await expect(waiting.getByRole('listitem').filter({ hasText: 'Gym' })).toBeVisible()
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(waiting.getByRole('listitem')).toHaveCount(2)
  await expect(entry(page, 'Netflix')).toHaveCount(0)
})
