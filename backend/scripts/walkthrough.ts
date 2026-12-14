// Records the full workflow against a running app, in the system's Chrome, with captions:
// welcome → guest → register → import → analyze → benchmark → simulate → ask a question → alerts → report → dark theme
// → export → delete the account. Also retakes the README screenshots (screenshots/*.png, 2x) from the guest's
// sample portfolio.
//   npm run demo:walkthrough                 (app at http://localhost:5055)
//   npm run demo:walkthrough -- https://...  (another address)
// Writes docs/walkthrough/NN-*.png and walkthrough.webm. Signs up a throwaway account with a random
// password and deletes it at the end, also when a step fails; the guest is deleted when it signs out.
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'

const BASE = (process.argv[2] ?? 'http://localhost:5055').replace(/\/$/, '')
const OUT = path.join(import.meta.dirname, '../../docs/walkthrough')
const README_SHOTS = path.join(import.meta.dirname, '../../screenshots')
const DATASET = path.join(import.meta.dirname, '../../docs/demo-data/balanced-us.csv')
const EMAIL = `walkthrough-${Date.now()}@example.test`
const PASSWORD = randomBytes(12).toString('base64url')
const SIZE = { width: 1280, height: 800 }

await mkdir(OUT, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', slowMo: 120 })
const context = await browser.newContext({ viewport: SIZE, recordVideo: { dir: await mkdtemp(path.join(tmpdir(), 'ie-walk-')), size: SIZE }, acceptDownloads: true })
const page = await context.newPage()
page.setDefaultTimeout(60_000) // live prices for new symbols can take a minute

const pause = (ms = 2500) => page.waitForTimeout(ms)
const h1 = (name: string) => page.getByRole('heading', { level: 1, name, exact: true }).waitFor()
const nav = (name: string) => page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name, exact: true }).click()
// A caption bar for the video; hidden while screenshots are taken.
const caption = (text: string) => page.evaluate((t) => {
  let el = document.getElementById('walkthrough-caption')
  if (!el) {
    el = document.createElement('div')
    el.id = 'walkthrough-caption'
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:9999;padding:10px 18px;border-radius:8px;background:rgba(10,10,10,.95);white-space:nowrap;color:#fff;font:500 15px/1.4 system-ui;box-shadow:0 4px 18px rgba(0,0,0,.4);pointer-events:none'
    document.body.append(el)
  }
  el.textContent = t
}, text)
const shot = async (name: string) => {
  await page.evaluate(() => { const el = document.getElementById('walkthrough-caption'); if (el) el.style.visibility = 'hidden' })
  await page.screenshot({ path: path.join(OUT, `${name}.png`) })
  await page.evaluate(() => { const el = document.getElementById('walkthrough-caption'); if (el) el.style.visibility = 'visible' })
}

const WELCOME = 'Portfolio analytics where every number is checked'
// The README's pictures at 1440×900 and twice the pixels, in a second window: the welcome screen, then
// the guest's portfolio with the guest's session copied in.
const readmeShots = async (pid: number) => {
  const hi = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  const p = await hi.newPage()
  p.setDefaultTimeout(60_000)
  await p.goto(`${BASE}/`)
  await p.getByRole('heading', { level: 1, name: WELCOME }).waitFor()
  await p.screenshot({ path: path.join(README_SHOTS, 'welcome.png') })
  await hi.addCookies(await context.cookies())
  await p.reload() // the page loaded signed out; a hash change alone wouldn't see the session
  const views = [['overview', p.getByRole('heading', { name: /^Return vs / })], ['holdings', p.locator('tbody tr')], ['risk', p.getByText('Annualized volatility')]] as const
  for (const [view, ready] of views) {
    await p.goto(`${BASE}/#/p/${pid}/${view}`)
    await ready.first().waitFor()
    await p.waitForTimeout(2500)
    await p.screenshot({ path: path.join(README_SHOTS, `${view}.png`) })
  }
  await hi.close()
}

let signedUp = false
let guest = false
try {
  await page.goto(`${BASE}/`)
  await h1(WELCOME)
  await caption('The first screen: sign in, create an account, or continue as a guest')
  await pause(3500)
  await shot('01-welcome')

  await caption('A guest gets a private copy of the sample portfolio to explore and edit, no sign-up')
  await page.getByRole('button', { name: 'Continue as guest' }).click()
  await h1('Sample portfolio · Overview')
  guest = true
  await page.getByRole('heading', { name: /^Return vs / }).waitFor()
  await pause(3500)
  await shot('02-guest')
  await readmeShots(Number(page.url().match(/#\/p\/(\d+)\//)![1]))

  await caption('Signing out deletes the guest and everything in it')
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Sign out' }).click()
  await h1(WELCOME)
  guest = false
  await pause(1500)

  await caption('1 · Register')
  await page.getByRole('link', { name: 'Create account' }).click()
  await page.getByLabel('Email').fill(EMAIL)
  await page.getByLabel('Password').fill(PASSWORD)
  await pause(800)
  await page.getByRole('button', { name: 'Create account' }).click()
  await h1('Portfolios')
  signedUp = true

  await caption('2 · Create a portfolio and import a broker CSV')
  await page.getByLabel('Portfolio name').fill('Balanced (demo data)')
  await page.getByRole('button', { name: 'Create' }).click()
  await page.getByRole('link', { name: 'Balanced (demo data)' }).click()
  await page.getByRole('link', { name: 'Go to transactions' }).click()
  await page.getByRole('button', { name: 'Import CSV' }).click()
  await page.getByLabel('CSV file').setInputFiles(DATASET)
  await page.getByRole('button', { name: 'Preview' }).click()
  await caption('2 · Every row is validated and checked for duplicates before anything is saved')
  await page.getByRole('button', { name: /^Import \d+/ }).waitFor()
  await pause()
  await shot('03-import-preview')
  await page.getByRole('button', { name: /^Import \d+/ }).click()
  await page.getByText(/^Imported \d+ transactions/).waitFor()
  await pause(1200)

  await caption('3 · Analyze: value, P&L, time- and money-weighted returns, allocation')
  await nav('Overview')
  await page.getByRole('heading', { name: /^Return vs / }).waitFor()
  await pause(3500)
  await shot('04-overview')

  await caption('4 · Benchmark: return against the S&P 500, with beta, alpha and tracking error')
  // scrollIntoViewIfNeeded doesn't move: the heading already peeks in at the bottom of the overview.
  await page.getByRole('heading', { name: /^Return vs / }).evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await pause(3500)
  await shot('05-benchmark')
  await nav('Risk')
  await caption('4 · Risk: volatility, Sharpe, drawdown, VaR, and each holding\'s share of the risk')
  await page.getByText('Annualized volatility').waitFor()
  await pause(3500)
  await shot('06-risk')

  await caption('5 · Simulate: efficient frontier, Monte Carlo and stress tests on the current holdings')
  await nav('Lab')
  await page.getByRole('heading', { name: 'Efficient frontier' }).waitFor()
  await page.getByLabel('Market shock (%)').fill('-30')
  await page.getByRole('button', { name: 'Run' }).click()
  await page.getByRole('button', { name: 'Run' }).waitFor() // back from "Running…"
  await page.getByRole('heading', { name: 'Efficient frontier' }).scrollIntoViewIfNeeded()
  await pause(3500)
  await shot('07-frontier')
  await page.getByRole('heading', { name: 'Stress tests' }).scrollIntoViewIfNeeded()
  await caption('5 · A 30% market fall, moved through each holding\'s beta, and the worst runs in the history')
  await pause(3500)
  await shot('08-stress')

  await caption('6 · Ask InvestEdge: it explains the engine\'s numbers, and each number it cites is checked')
  await nav('Ask')
  const question = page.getByRole('button', { name: 'Where does most of my risk come from?' })
  if (await question.isVisible().catch(() => false)) {
    await question.click()
    await page.locator('.answer').first().waitFor()
  } else {
    await caption('6 · Ask InvestEdge is off here (no GEMINI_API_KEY), so it shows how to turn it on')
  }
  await pause(6000)
  await shot('09-ask')

  await caption('7 · Alerts: watch for a drawdown or one holding growing too large; checked hourly and on demand')
  await nav('Alerts')
  await page.getByText('No alerts yet').waitFor()
  for (const [kind, percent] of [['concentration', '15'], ['drawdown', '20']]) {
    await page.getByLabel('Alert when').selectOption(kind)
    await page.getByLabel('Percent').fill(percent)
    await page.getByRole('button', { name: 'Add alert' }).click()
    await page.getByText(/^Alert added/).waitFor()
    await pause(1200)
  }
  await pause()
  await shot('10-alerts')

  await caption('8 · Report: pick a period, then Download PDF (rendered on the server) or Save as PDF')
  await nav('Report')
  await page.getByLabel('Period', { exact: true }).selectOption({ label: 'Year to date' })
  await page.getByText(/^Period: .+ to .+$/).waitFor()
  await pause(3500)
  await shot('11-report')

  await caption('9 · A dark theme with its own chart colors; print and PDF stay light')
  await nav('Overview')
  await page.getByRole('heading', { name: /^Return vs / }).waitFor()
  await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Dark' }).click()
  await pause(3500)
  await shot('12-dark')
  await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'System' }).click()

  await caption('10 · Export: the ledger as CSV, or everything in the account as JSON')
  await nav('Transactions')
  await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export CSV' }).click()])
  await page.getByRole('link', { name: 'Manage portfolios' }).click()
  await page.getByRole('link', { name: /Download all my data/ }).scrollIntoViewIfNeeded()
  await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Download all my data/ }).click()])
  await pause()
  await shot('13-export')

  await caption('Delete the account: password again, then everything under it is gone')
  await page.getByLabel('Delete account: enter your password').fill(PASSWORD)
  page.once('dialog', (d) => d.accept())
  await pause(800)
  await page.getByRole('button', { name: 'Delete account' }).click()
  await h1(WELCOME)
  signedUp = false
  await caption('Back on the welcome screen')
  await pause(2000)
} finally {
  if (guest) await page.request.post(`${BASE}/api/v1/auth/logout`).catch(() => {})
  if (signedUp) await page.request.delete(`${BASE}/api/v1/auth/me`, { data: { password: PASSWORD } }).catch(() => {})
  const video = page.video()
  await context.close()
  if (video) await copyFile(await video.path(), path.join(OUT, 'walkthrough.webm'))
  await browser.close()
}
console.log(`Screenshots and walkthrough.webm in ${path.relative(process.cwd(), OUT)}`)
