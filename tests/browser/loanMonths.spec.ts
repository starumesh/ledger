import { expect, test, type Page } from '@playwright/test'
import { day, goTo, openLedger, openSection } from './person'

/** What the app says for a loan with this many months left, counting this one. */
const closes = (months: number) => {
  const [year, month] = day(0).split('-').map(Number)
  return `Closes ${new Date(Date.UTC(year, month - 2 + months, 1)).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })}`
}

const settings = async (page: Page, section: string) => {
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await openSection(page, section)
}

/** `from` is only needed when there is more than one account or card. */
async function addLoan(page: Page, months: string, from?: string) {
  await page.getByRole('button', { name: 'Add loan' }).click()
  if (from) await page.getByLabel('Lender').selectOption(from)
  await page.getByLabel('Loan name').fill('Bike loan')
  await page.getByLabel('Outstanding amount').fill('60000')
  await page.getByLabel('Monthly EMI').fill('5000')
  await page.getByLabel('Months left').fill(months)
  await page.getByRole('button', { name: 'Save loan' }).click()
}

test('an account needs no opening date, and a loan is kept by its months left', async ({ page }) => {
  await openLedger(page)
  await settings(page, 'Accounts & opening balances')
  await page.getByRole('button', { name: 'Add account' }).click()
  await page.getByRole('button', { name: 'Save account' }).click()
  const problem = page.getByText('Enter an account name and a valid opening balance.')
  await expect(problem).toBeVisible()
  await page.getByLabel('Account name').fill('Second bank')
  await page.getByLabel('Opening balance').fill('700')
  await page.getByRole('button', { name: 'Save account' }).click()
  await expect(page.getByText('Account added.')).toBeVisible()
  // The error goes once it has worked.
  await expect(problem).toBeHidden()

  await openSection(page, 'Credit cards, people / vendors & loans')
  await addLoan(page, '4.5', 'Second bank')
  const wrong = page.getByText('Enter the months left as a whole number')
  await expect(wrong).toBeVisible()
  // It also goes by itself.
  await expect(wrong).toBeHidden({ timeout: 14_000 })
  await page.getByLabel('Months left').fill('48')
  await expect(page.getByText(closes(48))).toBeVisible()
  await page.getByRole('button', { name: 'Save loan' }).click()
  const loan = page.getByRole('row').filter({ hasText: 'Bike loan' })
  await expect(loan.getByRole('cell', { name: `48 ${closes(48)}` })).toBeVisible()

  await expect(loan.getByRole('cell', { name: 'Second bank' })).toBeVisible()

  await loan.getByRole('button', { name: 'Edit loan' }).click()
  await page.getByLabel('Lender').selectOption('')
  await page.getByRole('button', { name: 'Save loan' }).click()
  await expect(page.getByText('Choose the lender.')).toBeVisible()
  await page.getByLabel('Lender').selectOption('Second bank')
  await page.getByLabel('Months left').fill('30')
  await expect(page.getByText(closes(30))).toBeVisible()
  await page.getByRole('button', { name: 'Save loan' }).click()
  await expect(loan.getByRole('cell', { name: `30 ${closes(30)}` })).toBeVisible()
  await goTo(page, 'Ledger')
  await expect(page.locator('.deck-card').filter({ hasText: 'Bike loan' })).toContainText('30 of 30')

  // Paying an EMI starts with the loan's own account.
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  await page.getByLabel('Entry type').fill('Loan EMI')
  await page.locator('.entry-field-loan select').selectOption('Bike loan')
  await expect(page.locator('.entry-field-account select option:checked')).toHaveText('Second bank')
})

test('Family shows no loan balance and has no Settings', async ({ page, browser }) => {
  const other = await (await browser.newContext()).newPage()
  const [, theirs] = await Promise.all([openLedger(page), openLedger(other)])
  await settings(page, 'Credit cards, people / vendors & loans')
  await addLoan(page, '12')
  await expect(page.getByText('Loan added.')).toBeVisible()
  await openSection(page, 'Share chosen items with one other person')
  await page.getByLabel('Their username').fill(theirs)
  await page.getByRole('button', { name: 'Send invite' }).click()
  await expect(page.getByText('Invite sent', { exact: true })).toBeVisible()
  await settings(other, 'You have an invite')
  await other.locator('#settings-family').getByRole('button', { name: 'Accept' }).click()
  await expect(other.getByText(/You are linked with/)).toBeVisible()
  await page.reload()
  await openSection(page, 'Linked with')
  await page.getByRole('switch', { name: 'Bike loan' }).click()
  await expect(page.getByLabel('What they can do with Bike loan')).toBeVisible()
  await expect(page.locator('.family-balance')).toHaveCount(0)

  await goTo(other, 'Ledger')
  for (const person of [page, other]) {
    if (person === page) await goTo(page, 'Ledger')
    await person.getByRole('switch', { name: 'Family' }).click()
    const card = person.locator('.family-card').filter({ hasText: 'Bike loan' })
    await expect(card).toBeVisible()
    await expect(person.getByText('60,000')).toHaveCount(0)
    await expect(person.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0)
  }
  // Turning Family off brings Settings back, and a link to it leaves Family.
  await other.getByRole('switch', { name: 'Family' }).click()
  await expect(other.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true })).toHaveCount(1)
  await page.evaluate(() => { window.location.hash = '#/settings/family' })
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()
  await goTo(page, 'Ledger')
  await expect(page.getByRole('switch', { name: 'Family' })).toHaveAttribute('aria-checked', 'false')
})
