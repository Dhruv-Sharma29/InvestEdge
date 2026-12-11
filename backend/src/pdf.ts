// One-click report PDF: the app's own Report view, rendered by headless Chrome on the server, so the
// download matches what the browser's "Save as PDF" makes. Chrome comes from PDF_CHROME_PATH (the Docker
// image sets /usr/bin/chromium) or the installed Google Chrome.
import type { Request, Response } from 'express'
import { chromium } from 'playwright-core'
import type { Browser } from 'playwright-core'
import { badRequest, HttpError } from './http.ts'
import { log } from './logger.ts'
import { COOKIE, readCookie } from './modules/auth.ts'

const TIMEOUT_MS = 20_000
// One at a time: a render takes the container from ~110 MB to ~270 MB (measured), and compose.prod.yml
// gives the app 512 MB. A second request meanwhile gets a 503 and can retry or use Save as PDF.
const MAX_RENDERS = 1
let rendering = 0

/** The report period's start, ?from=YYYY-MM-DD, or null for the full history. */
export function reportFrom(req: Request): string | null {
  const v = req.query.from
  if (v === undefined || v === '') return null
  const t = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : NaN
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== v) { // NaN, or rolled over like 02-30
    throw badRequest({ from: 'Use a date as YYYY-MM-DD' })
  }
  return v
}

/**
 * Renders #/<view>?from=… as an A4 PDF attachment. The page runs as the requesting user: their session
 * cookie is copied into the headless browser, which calls this same server back on its local port.
 * ponytail: one Chrome per request (~1 s to start); keep one shared browser if PDF volume grows.
 */
export async function sendReportPdf(req: Request, res: Response, view: string, filename: string) {
  const from = reportFrom(req)
  if (rendering >= MAX_RENDERS) {
    res.set('Retry-After', '10')
    throw new HttpError(503, 'Busy making another PDF. Try again in a few seconds, or use Save as PDF.')
  }
  rendering++
  let browser: Browser | undefined
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; void browser?.close() }, TIMEOUT_MS)
  try {
    try {
      const path = process.env.PDF_CHROME_PATH
      browser = await chromium.launch(path ? { executablePath: path } : { channel: 'chrome' })
    } catch (e) {
      log('error', 'pdf: chrome failed to start', { requestId: res.locals.requestId, error: (e as Error).message.split('\n')[0] })
      throw new HttpError(503, 'PDF download is unavailable on this server. Use Save as PDF instead.')
    }
    const origin = `http://localhost:${req.socket.localPort}`
    const context = await browser.newContext()
    const token = readCookie(req, COOKIE)
    if (token) await context.addCookies([{ name: COOKIE, value: token, url: origin, httpOnly: true, sameSite: 'Lax' }])
    const page = await context.newPage()
    page.setDefaultTimeout(TIMEOUT_MS)
    await page.goto(`${origin}/#/${view}${from ? `?from=${from}` : ''}`, { waitUntil: 'networkidle' })
    await page.locator('.report').waitFor()
    await page.evaluate(() => document.fonts.ready)
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true })
    res.attachment(`${filename}${from ? ` from ${from}` : ''}.pdf`).send(pdf)
  } catch (e) {
    if (e instanceof HttpError) throw e
    if (timedOut) throw new HttpError(504, 'Making the PDF took too long. Use Save as PDF instead.')
    throw e
  } finally {
    clearTimeout(timer)
    rendering--
    await browser?.close().catch(() => {})
  }
}
