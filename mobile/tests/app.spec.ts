import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { expect, test, _android as android, type Page } from '@playwright/test'
import { addEntry, goTo, openLedger, openSection } from '../../tests/browser/person'

const APP = 'io.github.starumesh.ledger'
const SITE = 'http://127.0.0.1:5188'
const adb = (...args: string[]) => execFileSync('adb', args, { encoding: 'utf8' })
const shell = (...args: string[]) => adb('shell', ...args)
const reach = (on: boolean) => [5188, 54321].forEach((port) => on ? adb('reverse', `tcp:${port}`, `tcp:${port}`) : adb('reverse', '--remove', `tcp:${port}`))
const start = () => shell('am', 'start', '-W', '-n', `${APP}/.MainActivity`)
const back = () => shell('input', 'keyevent', 'KEYCODE_BACK')

test('the app signs in, goes back, saves a file and says when there is no connection', async () => {
  const [device] = await android.devices()
  const look = (name: string) => device.screenshot({ path: `test-results/app/${name}.png` })
  mkdirSync('test-results/app', { recursive: true })
  const open = async (): Promise<Page> => {
    start()
    const page = await (await device.webView({ pkg: APP })).page()
    const goto = page.goto.bind(page)
    page.goto = (url, options) => goto(new URL(url, SITE).href, options)
    return page
  }
  /** Waits until the page is gone too, or the next look would be at the old one. */
  const stop = async () => {
    shell('am', 'force-stop', APP)
    await expect.poll(() => device.webViews().filter((view) => view.pkg() === APP).length).toBe(0)
  }
  shell('pm', 'clear', APP)
  reach(true)
  let page = await open()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await page.waitForTimeout(1_000)
  await look('1-sign-in')

  await openLedger(page)
  await addEntry(page, { type: 'Groceries', amount: '250', notes: 'From the phone' })
  await expect(page.locator('.mobile-list li').filter({ hasText: 'From the phone' })).toBeVisible()
  await look('2-ledger')

  // Back closes an open form and stays on the screen. Without one it goes to the screen before.
  await goTo(page, 'Insights')
  await goTo(page, 'Ledger')
  await page.getByRole('button', { name: 'Add entry', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Add entry' })
  await expect(sheet).toBeVisible()
  await look('3-add-entry')
  back()
  await expect(sheet).toBeHidden()
  expect(page.url()).toContain('#/ledger')
  back()
  await expect.poll(() => page.url()).toContain('#/insights')

  // The bars of the phone follow Ledger's own light and dark.
  await page.getByRole('link', { name: 'Settings', exact: true }).filter({ visible: true }).click()
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await expect.poll(() => shell('run-as', APP, 'cat', 'shared_prefs/ledger.xml')).toContain('name="dark" value="true"')
  await page.waitForTimeout(1_000)
  await look('4-dark')

  // An export is kept where the person says, on a screen of the phone itself.
  const save = { res: 'android:id/button1' }
  shell('rm', '-f', '/sdcard/Download/ledger-*')
  await openSection(page, 'Export data')
  await page.getByRole('button', { name: 'Download CSV' }).click()
  await device.wait(save)
  await look('5-save')
  await device.tap(save)
  await expect.poll(() => shell('cat /sdcard/Download/ledger-*.csv 2>/dev/null || true')).toContain('From the phone')

  // The sign-in is kept after the app is closed.
  await stop()
  page = await open()
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible()

  // Without a connection the app says so, and opens once there is one.
  await stop()
  reach(false)
  page = await open()
  await expect(page.getByRole('heading', { name: 'Ledger cannot be reached' })).toBeVisible()
  await look('6-offline')
  reach(true)
  await page.getByRole('link', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible()
  await device.close()
})
