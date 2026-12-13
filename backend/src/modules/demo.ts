// Public demo: the sample book in backend/data, analyzed by the engine. No account needed,
// so anyone can try the dashboard without registering.
import { Router } from 'express'
import { analyze, historyStart, labParams, rateOn, readData } from '../analytics.ts'
import type { Lab } from '../analytics.ts'
import { askQuestion, ASK_LAB, readQuestion } from '../ask.ts'
import { HttpError, rateLimit } from '../http.ts'
import { getCloses, getNews } from '../market.ts'
import { sendReportPdf } from '../pdf.ts'

const rows = (csv: string) => csv.split('\n').slice(1).filter(Boolean)

export const demoRouter = Router()

// The sample trades carry no price: each fills at that day's close, so the book fits whatever prices
// are in use (live or simulated) and no gain or loss appears from a fill far from the market.
// Guest accounts start from the same book, with these prices written into their transactions.
export async function demoBook() {
  const [securities, trades, cash] = await Promise.all(['securities.csv', 'trades.csv', 'cash.csv'].map(readData))
  const symbols = rows(securities).map((r) => r.split(',')[0])
  const book = rows(trades).map((r) => r.split(',')) // date,symbol,side,qty
  // Same range analyze asks for, so this is served from the cache it uses.
  const { closes } = await getCloses(symbols, historyStart([...rows(trades), ...rows(cash)]))
  const series = (s: string) => closes.filter((c) => c.symbol === s).sort((a, b) => (a.date < b.date ? -1 : 1))
  return {
    symbols,
    trades: book.map(([d, s, side, q]) => ({ date: d, symbol: s, side, qty: q, price: rateOn(series(s), d) })),
    cash: rows(cash).map((r) => r.split(',')), // date,type,symbol,amount
  }
}

export async function analyzeDemo(lab?: Lab) {
  const { symbols, trades, cash } = await demoBook()
  return analyze({
    symbols,
    trades: trades.map((t) => `${t.date},${t.symbol},${t.side},${t.qty},${t.price},0`),
    cash: cash.map((c) => c.join(',')),
  }, lab)
}

demoRouter.get('/portfolio', async (_req, res) => {
  res.json((await analyzeDemo()).response)
})

// Public and CPU-bound (up to 10k paths x 1260 days, ~0.2 s), so limited per client address.
demoRouter.post('/lab', rateLimit(20, 60_000), async (req, res) => {
  const run = await analyzeDemo(labParams(req.body))
  res.json({ ...run.context, asOf: run.report.asOf, lab: run.report.lab })
})

// Public, so anyone spends the owner's free Gemini quota: a few questions a minute and a day per client
// address, under ASK_CALLS_PER_MINUTE for the whole process.
demoRouter.post('/ask', rateLimit(2, 60_000), rateLimit(20, 86_400_000), async (req, res) => {
  const question = readQuestion(req.body)
  res.json(await askQuestion((await analyzeDemo(ASK_LAB)).response, question))
})

// Headless Chrome for a few seconds per call, and public, so limited hard per client address.
demoRouter.get('/report.pdf', rateLimit(3, 60_000), (req, res) => sendReportPdf(req, res, 'report', 'InvestEdge demo report'))

demoRouter.get('/news', async (_req, res) => {
  const held = rows(await readData('securities.csv')).map((r) => r.split(','))
  try {
    res.json(await getNews(held.map(([symbol, name]) => ({ symbol, name, weight: 1 / held.length }))))
  } catch (e) {
    throw new HttpError(502, (e as Error).message)
  }
})
