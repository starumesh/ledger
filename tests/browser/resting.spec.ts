import { expect, test, type Page } from '@playwright/test'
import { PASSWORD, balance, newName, openLedger, signIn } from './person'

const LEDGER = /\/(rest|auth|functions)\/v1\//
const resting = (page: Page) => page.getByRole('status').filter({ hasText: 'Ledger is resting' })

test('signing in while Ledger is out of reach says so, and recovers', async ({ page }) => {
  await page.route(LEDGER, (route) => route.abort('namenotresolved'))
  await signIn(page, newName())
  await expect(resting(page)).toContainText('does not remove anything you have already saved')
  await expect(page.getByLabel('Username')).not.toHaveValue('')

  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(resting(page)).toBeVisible()

  await page.unroute(LEDGER)
  await page.route(LEDGER, (route) => route.fulfill({ status: 401, json: {}, headers: { 'Access-Control-Allow-Origin': '*' } }))
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(resting(page)).toBeHidden()
})

test('someone offline is told about their own connection', async ({ page, context }) => {
  await page.goto('/#/login')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await context.setOffline(true)
  await page.getByLabel('Username').fill(newName())
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'You seem to be offline' })).toBeVisible()
  await context.setOffline(false)
  await expect(page.getByText('You seem to be offline')).toBeHidden()
})

for (const [when, expired] of [['a moment ago', false], ['long ago', true]] as const) test(`a pause keeps someone who signed in ${when} signed in, and their ledger opens once it is over`, async ({ page }) => {
  await openLedger(page)
  await page.route(LEDGER, (route) => route.fulfill({ status: 540, body: 'Project paused', headers: { 'Access-Control-Allow-Origin': '*' } }))
  // A sign-in is renewed every hour, which cannot happen during a pause.
  if (expired) await page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => /^sb-.+-auth-token$/.test(name))!
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), expires_at: 1 }))
  })
  await page.reload()
  await expect(resting(page)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeHidden()

  await page.unroute(LEDGER)
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(balance(page)).toHaveText('₹50,000.00')
  await expect(resting(page)).toBeHidden()
})
