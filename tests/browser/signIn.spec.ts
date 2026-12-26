import { expect, test } from '@playwright/test'
import { PASSWORD, approve, createAccount, newName, signIn } from './person'

test('a new account waits for approval, then opens', async ({ page }) => {
  const username = newName()
  await createAccount(page, username)
  await page.getByRole('button', { name: 'Back to sign in' }).click()
  await signIn(page, username)
  await expect(page.getByRole('heading', { name: 'Your account has been sent for approval' })).toBeVisible()

  await approve(username)
  await page.getByRole('button', { name: 'Back to sign in' }).click()
  await signIn(page, username)
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible()

  await page.reload()
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
})

test('a wrong password and an unknown username look the same', async ({ page }) => {
  const username = newName()
  await createAccount(page, username)
  await page.getByRole('button', { name: 'Back to sign in' }).click()
  const told: string[] = []
  for (const [name, password] of [[username, `${PASSWORD}x`], [newName(), PASSWORD]]) {
    await page.reload()
    await signIn(page, name, password)
    told.push(await page.getByRole('alert').innerText())
  }
  expect(told[0]).toMatch(/incorrect/i)
  expect(told[1]).toBe(told[0])
})
