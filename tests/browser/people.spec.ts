import { expect, test } from '@playwright/test'
import { PASSWORD, addEntry, approve, createAccount, day, newName, openLedger, openSection, owner, signIn, goTo } from './person'

/** As for an account made before the app asked for an email. */
async function forgetEmail(username: string) {
  const { data } = await owner.from('profiles').select('id').eq('username', username).single()
  expect((await owner.from('account_emails').delete().eq('user_id', data!.id)).error).toBeNull()
}

test('whoever runs the ledger approves someone, and helps them back in', async ({ page, browser }) => {
  const admin = newName()
  await createAccount(page, admin)
  await approve(admin)
  const { data } = await owner.from('profiles').select('id').eq('username', admin).single()
  expect((await owner.from('account_admins').insert({ user_id: data!.id })).error).toBeNull()
  await forgetEmail(admin)

  // Someone else signs up meanwhile.
  const other = await (await browser.newContext()).newPage()
  const newcomer = newName()
  await createAccount(other, newcomer)

  await page.getByRole('button', { name: 'Back to sign in' }).click()
  await signIn(page, admin)
  // Someone who runs the ledger needs no email for account help, so neither the app nor Settings asks for one.
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible()
  await page.goto('/#/settings')
  await expect(page.getByRole('link', { name: 'Open People' })).toBeVisible()
  await expect(page.getByText('Email for account help')).toBeHidden()
  await goTo(page, 'Ledger')
  await page.getByRole('button', { name: /^Reminders, .*to approve/ }).click()
  await page.getByRole('link', { name: 'Open People' }).click()
  const row = page.getByRole('listitem').filter({ has: page.getByText(newcomer, { exact: true }) })
  await row.getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByText(`${newcomer} can now sign in.`)).toBeVisible()

  await other.getByRole('button', { name: 'Back to sign in' }).click()
  await other.getByRole('button', { name: 'Ask for help' }).click()
  await other.getByLabel('Username').fill(newcomer)
  await other.getByLabel('What went wrong?').fill('I forgot my password')
  await other.getByRole('button', { name: 'Send request' }).click()
  await expect(other.getByRole('heading', { name: 'We’ve received your request' })).toBeVisible()

  await page.reload()
  const request = page.getByRole('region', { name: 'Asked for help' }).getByRole('listitem').filter({ hasText: newcomer })
  await request.getByRole('button', { name: 'Temporary password' }).click()
  await request.getByLabel('Your password', { exact: true }).fill(PASSWORD)
  await request.getByRole('button', { name: 'Make password' }).click()
  const temporary = await request.locator('code').innerText()
  await expect(request.getByRole('link', { name: 'Write the email' })).toHaveAttribute('href', /^mailto:someone%40example\.com\?/)

  await signIn(other, newcomer, temporary)
  await other.getByLabel('New password', { exact: true }).fill('another-horse-2')
  await other.getByLabel('Confirm new password').fill('another-horse-2')
  await other.getByRole('button', { name: 'Save and open ledger' }).click()
  await expect(other.getByRole('heading', { name: 'Activity' })).toBeVisible()
  // The People screen says nothing to anyone else.
  await other.goto('/#/people')
  await expect(other.getByText('This screen is only for the person who runs this ledger.')).toBeVisible()
  // Everyone else is still asked for an email when none is saved.
  await forgetEmail(newcomer)
  await other.reload()
  await expect(other.getByRole('heading', { name: 'Add your email' })).toBeVisible()
  await other.getByRole('button', { name: 'Not now' }).click()
  await other.goto('/#/settings')
  await expect(other.getByRole('button', { name: 'Add email' })).toBeVisible()
  await other.context().close()
})

test('someone deletes their account and everything in it', async ({ page }) => {
  const username = await openLedger(page)
  await addEntry(page, { type: 'Rent', amount: '15000', notes: day(0), status: 'paid' })
  await page.goto('/#/settings')
  await openSection(page, 'Credit cards, people / vendors & loans')
  await page.getByRole('button', { name: 'Add loan' }).click()
  await page.getByLabel('Loan name').fill('Bike loan')
  await page.getByLabel('Outstanding amount').fill('60000')
  await page.getByLabel('Monthly EMI').fill('5000')
  await page.getByRole('button', { name: 'Save loan' }).click()
  await expect(page.getByText('Loan added.')).toBeVisible()

  await goTo(page, 'Ledger')
  await addEntry(page, { type: 'Loan EMI', amount: '5000', loan: 'Bike loan' })
  await page.goto('/#/settings')

  await openSection(page, 'Delete account')
  const form = page.locator('#settings-delete')
  await form.getByLabel('Your password', { exact: true }).fill('not-my-password-1')
  await form.getByRole('checkbox').check()
  await form.getByRole('button', { name: 'Delete my account' }).click()
  await expect(form.getByRole('alert')).toHaveText('That password is not correct.')
  await form.getByLabel('Your password', { exact: true }).fill(PASSWORD)
  await form.getByRole('button', { name: 'Delete my account' }).click()
  await expect(page.getByText('Your account and everything in it has been deleted.')).toBeVisible()
  expect((await owner.from('profiles').select('id').eq('username', username)).data).toEqual([])
  await signIn(page, username)
  await expect(page.getByRole('alert')).toContainText('incorrect')
})
