import { expect, test, type Page } from '@playwright/test'
import { PASSWORD, newName } from './person'

test.use({ baseURL: 'http://127.0.0.1:5189' })
const SCRIPT = 'https://challenges.cloudflare.com/**'

async function fill(page: Page, username: string) {
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Email').fill('someone@example.com')
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByLabel('Confirm password').fill(PASSWORD)
}

/** Cloudflare is a stand-in here. It gives new proof each time it is shown, when its button is pressed. */
test('creating an account needs new proof for each try', async ({ page }) => {
  await page.route(SCRIPT, (route) => route.fulfill({ contentType: 'text/javascript', body: `
    let count = 0
    window.turnstile = {
      render(box, options) { const button = document.createElement('button'); button.type = 'button'; button.textContent = 'I am a person'; button.onclick = () => options.callback('proof-' + (count += 1)); box.append(button); return 'id' },
      remove() { },
    }` }))
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  const username = newName()
  await fill(page, username)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByText('Wait for the check that you are not a robot, then try again.')).toBeVisible()

  const sent: string[] = []
  await page.route('**/functions/v1/username-signup', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    sent.push(route.request().postDataJSON().robot)
    if (sent.length > 1) return route.continue()
    return route.fulfill({ status: 400, headers: { 'Access-Control-Allow-Origin': '*' }, json: { error: 'The robot check failed.', code: 'robot_check' } })
  })
  await page.getByRole('button', { name: 'I am a person' }).click()
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByText('We could not check that you are not a robot. Reload the page and try again.')).toBeVisible()
  await page.getByRole('button', { name: 'I am a person' }).click()
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'Your account has been sent for approval' })).toBeVisible()
  expect(sent).toEqual(['proof-1', 'proof-2'])
})

test('someone whose browser blocks the check is told what to do', async ({ page }) => {
  await page.route(SCRIPT, (route) => route.abort())
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await expect(page.getByText('The check that you are not a robot did not load.')).toBeVisible()
})
