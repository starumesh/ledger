import { expect, test, type Page } from '@playwright/test'
import { addEntry, day, entry, goTo, openLedger, openSection } from './person'

const settings = (page: Page) => page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
const bell = (page: Page) => page.locator('.reminder-bell > button')
/** The card at the top of the ledger. */
const card = (page: Page) => page.locator('.deck-card').filter({ has: page.locator('header strong', { hasText: 'Regalia' }) })
const due = (page: Page) => card(page).locator('.deck-main b')
const closing = (page: Page) => page.locator('.balance-figure')
const entries = (page: Page) => page.getByRole('dialog', { name: 'Entries on Regalia' })
const closeEntries = (page: Page) => entries(page).getByRole('button', { name: 'Close' }).click()

/** A purchase on a bill that is due this month, whatever day it is today. */
async function buy(page: Page, notes: string, amount: string) {
  await page.getByRole('button', { name: 'Add entry', exact: true }).filter({ visible: true }).last().click()
  const sheet = page.getByRole('dialog', { name: 'Add entry' })
  await sheet.getByLabel('Entry type').fill('Card expense')
  await sheet.getByLabel('Amount').fill(amount)
  await sheet.locator('.entry-field-card select').selectOption({ label: 'Regalia (shared)' })
  await sheet.locator('.entry-field-date input').fill(day(0))
  await sheet.locator('.entry-field-billDate input').fill(`${day(0).slice(0, 7)}-01`)
  await sheet.locator('.entry-field-dueDate input').fill(`${day(0).slice(0, 7)}-28`)
  await sheet.locator('.entry-field-notes input, .entry-field-notes textarea').fill(notes)
  return sheet
}
const save = (sheet: ReturnType<Page['getByRole']>) => sheet.getByRole('button', { name: 'Add entry' }).click()

async function fillPayment(page: Page, amount: string) {
  await page.getByRole('button', { name: 'Add entry', exact: true }).filter({ visible: true }).last().click()
  const sheet = page.getByRole('dialog', { name: 'Add entry' })
  await sheet.getByLabel('Entry type').fill('Card bill payment')
  await sheet.getByLabel('Amount').fill(amount)
  await sheet.locator('.entry-field-card select').selectOption({ label: 'Regalia (shared)' })
  await sheet.locator('.entry-field-account select').selectOption({ label: 'Main bank' })
  return sheet
}

test('a couple uses one credit card with one bill, and it is paid once', async ({ page, browser }) => {
  test.setTimeout(150_000)
  const other = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()
  const [mine, theirs] = await Promise.all([openLedger(page), openLedger(other)])

  // The card is made and the partner invited in one go. Nothing is filled in, also not who pays.
  await settings(page)
  await openSection(page, 'Credit cards, people / vendors & loans')
  await page.getByRole('button', { name: 'Add credit card' }).click()
  await page.getByLabel('Card name').fill('Regalia')
  await page.getByLabel('Credit limit').fill('100000')
  await page.getByLabel('Bill day').fill('1')
  await page.getByLabel('Due day').fill('28')
  await page.getByRole('switch', { name: 'Shared credit card' }).click()
  const fields = page.locator('#settings-directory .joint-fields')
  await expect(fields.getByLabel('Their username')).toHaveValue('')
  await fields.getByLabel('Their username').fill(theirs)
  await page.getByRole('button', { name: 'Save card' }).click()
  await expect(page.getByText('Choose who pays the bill.')).toBeVisible()
  await fields.getByLabel('Who pays the bill?').selectOption('You')
  await page.getByRole('button', { name: 'Save card' }).click()
  await expect(page.getByText('Card saved. If this person uses Ledger, they’ll see your invite.')).toBeVisible()
  await expect(page.locator('#settings-directory tr').filter({ hasText: 'Regalia' })).toContainText('Invite sent')

  await other.reload()
  await expect(card(other)).toHaveCount(0)
  await bell(other).click()
  const invite = other.getByRole('article', { name: 'Invite to Regalia' })
  await expect(invite).toContainText(`${mine} pays its bill.`)
  await expect(invite).toContainText('It also links you with')
  await invite.getByRole('button', { name: 'Accept' }).click()
  await expect(card(other)).toContainText('Shared')
  await expect(card(other)).toContainText(`${mine} pays the bill`)
  await expect(card(other).getByRole('button', { name: /Enter|Edit/ })).toHaveCount(0)
  await goTo(page, 'Ledger')
  await page.reload()
  await expect(bell(page)).toHaveAccessibleName(/1 new on joint accounts and shared cards/)

  // Both buy on it at the same moment. There is one bill, and only whoever pays it has it among their dues.
  const sheets = await Promise.all([buy(page, 'Groceries', '1200'), buy(other, 'Petrol', '3000')])
  await Promise.all(sheets.map(save))
  for (const sheet of sheets) await expect(sheet).toBeHidden()
  for (const who of [page, other]) {
    await who.reload()
    await expect(due(who)).toHaveText('₹4,200.00')
    await expect(card(who)).toContainText('Available: ₹95,800.00')
  }
  await expect(closing(page)).toHaveText('₹45,800.00')
  await expect(closing(other)).toHaveText('₹50,000.00')
  await expect(entry(page, 'Groceries')).toBeVisible()
  await expect(entry(page, 'Petrol')).toHaveCount(0)

  // The bell says what the other one bought. Tapping it opens the card.
  await bell(page).click()
  await page.getByRole('button', { name: `${theirs} added Petrol ₹3,000.00 on Regalia` }).click()
  await expect(entries(page).getByRole('listitem').filter({ hasText: 'Petrol' })).toContainText(theirs)
  await expect(entries(page).getByRole('listitem').filter({ hasText: 'Groceries' })).toContainText('You')
  await closeEntries(page)

  // The same purchase is asked about, and a private one shows only its amount.
  const twin = await buy(other, 'Food', '1200')
  await save(twin)
  await expect(twin.getByRole('alert').filter({ hasText: `${mine} already added ₹1,200.00` })).toBeVisible()
  await twin.getByRole('button', { name: 'Cancel' }).click()
  const gift = await buy(page, 'Surprise gift', '800')
  await gift.getByRole('checkbox', { name: /^Keep private from/ }).check()
  await expect(gift).toContainText('This card is shared')
  await save(gift)
  await expect(gift).toBeHidden()
  await other.reload()
  await bell(other).click()
  await other.getByRole('button', { name: `${mine} added a private entry of ₹800.00 on Regalia` }).click()
  await expect(entries(other).getByRole('listitem').filter({ hasText: 'Private' })).toContainText('₹800.00')
  await expect(other.getByText('Surprise gift')).toHaveCount(0)
  await closeEntries(other)

  // Both pay the whole bill at the same moment. It is paid once.
  await page.reload()
  await expect(due(page)).toHaveText('₹5,000.00')
  const payments = await Promise.all([fillPayment(page, '5000'), fillPayment(other, '5000')])
  await Promise.all(payments.map(save))
  const refused = (sheet: (typeof payments)[number]) => sheet.getByText(/Nothing is left to pay on this card|already added/)
  await expect.poll(async () => (await Promise.all(payments.map((sheet) => sheet.isVisible()))).filter(Boolean).length, { timeout: 15_000 }).toBe(1)
  const late = await payments[0].isVisible() ? payments[0] : payments[1]
  await expect(refused(late)).toBeVisible()
  const payer = late === payments[0] ? theirs : mine
  for (const who of [page, other]) {
    await who.reload()
    await expect(due(who)).toHaveText('₹0.00')
    await expect(card(who)).toContainText((payer === mine) === (who === page) ? 'Bill paid by you' : `Bill paid by ${payer}`)
    await card(who).getByRole('button', { name: 'Entries' }).click()
    await expect(entries(who).getByRole('listitem').filter({ hasText: 'Bill payment' })).toHaveCount(1)
    await closeEntries(who)
  }

  // Family has the card once and counts each purchase once, and the payment not at all.
  for (const who of [page, other]) {
    await who.getByRole('switch', { name: 'Family' }).click()
    await expect(card(who)).toHaveCount(1)
    await expect(card(who)).toContainText('Shared')
    await expect(closing(who)).toHaveText('₹5,000.00')
    await who.getByRole('switch', { name: 'Family' }).click()
  }

  // Who pays can be changed by whoever made the card.
  const more = await buy(page, 'Cinema', '600')
  await save(more)
  await expect(more).toBeHidden()
  await settings(page)
  await openSection(page, 'Credit cards, people / vendors & loans')
  await expect(page.locator('#settings-directory').getByRole('button', { name: 'Delete card' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Edit card', exact: true }).click()
  await fields.getByLabel('Who pays the bill?').selectOption({ label: theirs })
  await expect(page.getByText('Saved who pays the bill.')).toBeVisible()
  await other.reload()
  await expect(card(other)).toContainText('You pay the bill')

  // Stopping leaves what is owed with the one who made the card, and their own entries with the other person.
  await settings(other)
  await openSection(other, 'Credit cards, people / vendors & loans')
  await other.getByRole('button', { name: 'Edit card', exact: true }).click()
  await expect(other.getByLabel('Credit limit')).toHaveCount(0)
  await other.getByRole('button', { name: 'Stop sharing this card' }).click()
  await other.getByRole('button', { name: 'Stop sharing', exact: true }).click()
  await expect(other.getByText('Regalia is no longer shared.')).toBeVisible()
  await goTo(other, 'Ledger')
  await expect(other.locator('#activity').getByText('Petrol').filter({ visible: true }).first()).toBeVisible()
  await expect(card(other)).toHaveCount(0)
  await goTo(page, 'Ledger')
  await page.reload()
  await expect(due(page)).toHaveText('₹600.00')
  await card(page).getByRole('button', { name: 'Entries' }).click()
  await expect(entries(page).getByRole('listitem').filter({ hasText: 'Bought while this was shared' })).toContainText('₹3,000.00')
  await expect(entries(page).getByText('Petrol')).toHaveCount(0)
  await closeEntries(page)
  // It is an ordinary card again.
  await addEntry(page, { type: 'Card expense', amount: '10', card: 'Regalia' })
})
