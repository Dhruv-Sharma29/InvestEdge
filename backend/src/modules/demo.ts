// Public demo: the sample book in backend/data, analyzed by the engine. No account needed,
// so anyone can try the dashboard without registering.
import { Router } from 'express'
import { analyze, labParams, readData } from '../analytics.ts'
import type { Lab } from '../analytics.ts'
import { HttpError } from '../http.ts'
import { getNews } from '../market.ts'

const rows = (csv: string) => csv.split('\n').slice(1).filter(Boolean)

export const demoRouter = Router()

async function analyzeDemo(lab?: Lab) {
  const [securities, trades, cash] = await Promise.all(['securities.csv', 'trades.csv', 'cash.csv'].map(readData))
  return analyze({ symbols: rows(securities).map((r) => r.split(',')[0]), trades: rows(trades), cash: rows(cash) }, lab)
}

demoRouter.get('/portfolio', async (_req, res) => {
  res.json((await analyzeDemo()).response)
})

// ponytail: public and CPU-bound (up to 10k paths x 1260 days, ~0.2 s); per-IP limits come with Phase 7.
demoRouter.post('/lab', async (req, res) => {
  const run = await analyzeDemo(labParams(req.body))
  res.json({ ...run.context, asOf: run.report.asOf, lab: run.report.lab })
})

demoRouter.get('/news', async (_req, res) => {
  const names = rows(await readData('securities.csv')).map((r) => r.split(',')[1])
  try {
    res.json(await getNews(names))
  } catch (e) {
    throw new HttpError(502, (e as Error).message)
  }
})
