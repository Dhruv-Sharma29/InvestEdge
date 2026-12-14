// End-to-end: the built frontend (frontend/dist) served by the API on the test database, driven in
// the system's Chrome. Run: npm --prefix frontend run build && npm run test:e2e
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright-core'
import type { Browser, Page } from 'playwright-core'
import { base, pool, PASSWORD } from '../tests/helpers.ts'
import { outbox } from '../src/mail.ts'

const EMAIL = 'e2e@example.com'
let browser: Browser
let page: Page
const errors: string[] = []

before(async () => {
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ acceptDownloads: true })
  page.setDefaultTimeout(10_000)
  page.on('pageerror', (e) => errors.push(e.message))
})
after(async () => { await browser?.close() })

const h1 = (name: string) => page.getByRole('heading', { level: 1, name, exact: true }).waitFor()
const nav = (name: string) => page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name, exact: true }).click()
const portfolioId = async () => Number((await pool.query('SELECT p.id FROM portfolios p JOIN users u ON u.id = p.user_id WHERE u.email = $1', [EMAIL])).rows[0].id)

test('the demo works signed out, and each view replaces the last', async () => {
  await page.goto(`${base()}/#/overview`)
  await h1('Overview')
  await page.getByText('Demo data · simulated prices').waitFor()
  await nav('News')
  await page.getByText('Headlines need a NewsAPI key').waitFor()
  await nav('Holdings')
  await h1('Holdings')
  assert.equal(await page.getByText('Headlines need a NewsAPI key').count(), 0)
  await nav('Lab')
  await page.getByRole('heading', { name: 'Efficient frontier' }).waitFor()
})

test('the report names its engine input and prints to A4 pages without the app around it', async () => {
  await nav('Report')
  await h1('Report')
  // Demo prices tick every 10 s, so compare with the response this page rendered, not a separate fetch.
  const [res] = await Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/v1/demo/portfolio')), page.reload()])
  const { inputSha256 } = await res.json()
  await page.getByText(inputSha256).waitFor()
  await page.emulateMedia({ media: 'print' })
  assert.equal(await page.getByRole('navigation', { name: 'Views' }).isVisible(), false)
  assert.equal(await page.getByRole('button', { name: 'Save as PDF' }).isVisible(), false)
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1')
  assert.ok(pdf.startsWith('%PDF-'))
  assert.ok((pdf.match(/\/Type\s*\/Page[^s]/g) ?? []).length >= 2, 'summary, tables and method span several pages')
  await page.emulateMedia({ media: 'screen' })
})

test('a report period goes in the URL and the heading, and the server renders it as a PDF', async () => {
  await page.getByLabel('Period', { exact: true }).selectOption({ label: 'Last 3 months' })
  await page.waitForURL(/#\/report\?from=\d{4}-\d{2}-\d{2}$/)
  await page.getByText(/^Period: .+ to .+$/).waitFor()
  await page.getByRole('heading', { name: 'Activity over the period' }).waitFor()
  const from = new URL(page.url().replace('#/report', '')).searchParams.get('from')
  assert.equal(await page.getByRole('link', { name: 'Download PDF' }).getAttribute('href'), `/api/v1/demo/report.pdf?from=${from}`)

  const res = await fetch(`${base()}/api/v1/demo/report.pdf?from=${from}`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/pdf')
  const pdf = Buffer.from(await res.arrayBuffer()).toString('latin1')
  assert.ok(pdf.startsWith('%PDF-'))
  assert.ok((pdf.match(/\/Type\s*\/Page[^s]/g) ?? []).length >= 2)

  await page.getByLabel('Period', { exact: true }).selectOption({ label: 'Full history' })
  await page.waitForURL(/#\/report$/)
})

test('the dark theme changes the tokens on screen, and print stays light', async () => {
  const page_ = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--page').trim())
  const theme = page.getByRole('group', { name: 'Theme' })
  const light = await page_()
  await theme.getByRole('button', { name: 'Dark' }).click()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
  assert.equal(await theme.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed'), 'true')
  assert.notEqual(await page_(), light)
  await page.emulateMedia({ media: 'print' })
  assert.equal(await page_(), light)
  await page.emulateMedia({ media: 'screen' })
  await theme.getByRole('button', { name: 'Light' }).click()
  assert.equal(await page_(), light)
})

test('sign up, create a portfolio, add and import transactions, see analytics', async () => {
  await page.getByRole('link', { name: 'Create account' }).click()
  await page.getByLabel('Email').fill(EMAIL)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  await h1('Portfolios')

  await page.getByLabel('Portfolio name').fill('E2E')
  await page.getByRole('button', { name: 'Create' }).click()
  await page.getByRole('link', { name: 'E2E' }).click()
  await page.getByText('Nothing to analyze yet').waitFor()
  await page.getByRole('link', { name: 'Go to transactions' }).click()

  await page.getByRole('button', { name: 'Add transaction' }).click()
  await page.getByLabel('Type').selectOption('DEPOSIT')
  await page.getByLabel('Date').fill('2026-01-02')
  await page.getByLabel('Amount').fill('20000')
  await page.getByRole('button', { name: 'Save' }).click()
  await page.getByRole('button', { name: 'Delete Deposit on 2026-01-02' }).waitFor()

  await page.getByRole('button', { name: 'Import CSV' }).click()
  await page.getByLabel('…or paste it').fill('date,type,symbol,quantity,price\n2026-01-05,BUY,MSFT,10,400\n2026-01-05,BUY,JPM,20,200')
  await page.getByRole('button', { name: 'Preview' }).click()
  await page.getByRole('button', { name: /^Import 2/ }).click()
  await page.getByText('Imported 2 transactions.').waitFor()

  await nav('Holdings')
  await page.getByRole('cell', { name: 'MSFT' }).first().waitFor()
  await page.getByRole('cell', { name: 'JPM' }).first().waitFor()

  // The server renders the PDF as this user: the session cookie goes along to headless Chrome.
  const res = await page.request.get(`${base()}/api/v1/portfolios/${await portfolioId()}/report.pdf`)
  assert.equal(res.status(), 200)
  assert.match(res.headers()['content-disposition'], /^attachment; filename="InvestEdge portfolio \d+ report\.pdf"$/)
  assert.ok((await res.body()).toString('latin1').startsWith('%PDF-'))
})

test('add an alert that already holds, see it fire once, then delete it', async () => {
  await nav('Alerts')
  await page.getByText('No alerts yet').waitFor()
  await page.getByLabel('Alert when').selectOption('concentration')
  await page.getByLabel('Percent').fill('5')
  await page.getByRole('button', { name: 'Add alert' }).click()
  await page.getByText('Alert added. It already holds').waitFor()
  await page.getByRole('cell', { name: 'A holding above 5.0% of the portfolio', exact: true }).waitFor()
  await page.getByText('Firing', { exact: true }).waitFor()
  await page.getByText(/of the portfolio, above 5\.0%$/).waitFor()
  await page.getByRole('button', { name: 'Check now' }).click()
  await page.getByText('Checked. Nothing new.').waitFor()
  await page.getByRole('button', { name: 'Delete alert: A holding above 5.0% of the portfolio' }).click()
  await page.getByText('No alerts yet').waitFor()
})

test('a session that ends elsewhere sends the next navigation to sign in, with nothing stale left', async () => {
  await nav('News')
  await page.getByRole('heading', { level: 2, name: 'News', exact: true }).waitFor()
  await pool.query('DELETE FROM sessions') // signed out in another tab
  await nav('Transactions') // a view with no analytics request: its own request must sign the page out
  await h1('Sign in')
  assert.equal(await page.getByRole('heading', { level: 2, name: 'News', exact: true }).count(), 0)
  assert.equal(await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Transactions' }).count(), 0, 'demo views, not the portfolio\'s')

  await page.getByLabel('Email').fill(EMAIL)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await h1('Portfolios')
})

test('download all data, then delete the account from the UI', async () => {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Download all my data/ }).click()])
  const data = JSON.parse(await readFile((await download.path())!, 'utf8'))
  assert.equal(data.user.email, EMAIL)
  assert.equal(data.portfolios[0].transactions.length, 3)

  const pid = await portfolioId()
  await page.getByLabel('Delete account: enter your password').fill('wrong password!')
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Delete account' }).click()
  await page.getByText('Incorrect password').waitFor()

  await page.getByLabel('Delete account: enter your password').fill(PASSWORD)
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Delete account' }).click()
  await h1('Portfolio analytics where every number is checked')
  await page.getByRole('link', { name: 'Create account' }).waitFor()
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM users WHERE email = $1', [EMAIL])).rows[0].n, 0)

  await page.goto(`${base()}/#/p/${pid}/overview`)
  await h1('Sign in')
})

test('confirm the email from its link, then reset a forgotten password from another', async () => {
  const email = 'e2e.reset@example.com'
  const context = await browser.newContext()
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  p.on('pageerror', (e) => errors.push(e.message))
  const heading = (name: string) => p.getByRole('heading', { level: 1, name, exact: true }).waitFor()
  const token = async (subject: RegExp) => {
    for (let i = 0; i < 50 && !outbox.some((m) => m.to === email && subject.test(m.subject)); i++) await p.waitForTimeout(20)
    return outbox.findLast((m) => m.to === email && subject.test(m.subject))!.text.match(/token=([\w-]+)/)![1]
  }

  await p.goto(`${base()}/#/register`)
  await p.getByLabel('Email').fill(email)
  await p.getByLabel('Password').fill(PASSWORD)
  await p.getByRole('button', { name: 'Create account' }).click()
  await heading('Portfolios')
  const banner = p.getByText(`Confirm your email: open the link we sent to ${email}.`)
  await banner.waitFor()

  await p.goto(`${base()}/#/verify?token=${await token(/Confirm/)}`)
  await p.getByRole('button', { name: 'Confirm my email' }).click()
  await p.getByText('Your email is confirmed.').waitFor()
  assert.equal(await banner.count(), 0)

  await p.getByRole('button', { name: 'Sign out' }).click()
  await heading('Portfolio analytics where every number is checked')
  await p.goto(`${base()}/#/login`)
  await p.getByRole('link', { name: 'Forgot your password?' }).click()
  await heading('Reset password')
  await p.getByLabel('Email').fill(email)
  await p.getByRole('button', { name: 'Email me a link' }).click()
  await p.getByText(`If an account uses ${email}, we sent it a link.`).waitFor()

  await p.goto(`${base()}/#/reset?token=${await token(/Reset/)}`)
  await heading('Choose a new password')
  await p.getByLabel('New password').fill('a brand new passphrase')
  await p.getByRole('button', { name: 'Set password and sign in' }).click()
  await heading('Portfolios')
  await context.close()
})

test('the first screen offers a guest session that works like an account and is gone at sign-out', async () => {
  const context = await browser.newContext()
  const p = await context.newPage()
  p.setDefaultTimeout(15_000)
  p.on('pageerror', (e) => errors.push(e.message))
  const heading = (name: string) => p.getByRole('heading', { level: 1, name, exact: true }).waitFor()

  await p.goto(base())
  await heading('Portfolio analytics where every number is checked')
  for (const name of ['Sign in', 'Create account']) await p.getByRole('link', { name, exact: true }).waitFor()
  await p.getByRole('button', { name: 'Continue as guest' }).click()
  await heading('Sample portfolio · Overview')
  await p.getByText('Guest session, deleted when you sign out or after 24 hours').waitFor()
  const id = Number((await pool.query("SELECT id FROM users WHERE guest_expires_at IS NOT NULL ORDER BY id DESC LIMIT 1")).rows[0].id)

  // It's a real portfolio: the guest can change it.
  await p.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Transactions', exact: true }).click()
  await p.getByRole('button', { name: 'Add transaction' }).click()
  await p.getByLabel('Type').selectOption('DEPOSIT')
  await p.getByLabel('Amount').fill('2500')
  await p.getByRole('button', { name: 'Save', exact: true }).click()
  await p.getByRole('cell', { name: '$2,500.00' }).waitFor()

  p.once('dialog', (d) => d.accept())
  await p.getByRole('button', { name: 'Sign out' }).click()
  await heading('Portfolio analytics where every number is checked')
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM users WHERE id = $1', [id])).rows[0].n, 0)
  await context.close()
})

test('no uncaught errors in the page', () => {
  assert.deepEqual(errors, [])
})
