// Public demo: the sample book in backend/data, analyzed by the engine. No account needed,
// so anyone can try the dashboard without registering.
import { Router } from 'express'
import { analyze, readData } from '../analytics.ts'
import { HttpError } from '../http.ts'
import { getNews } from '../market.ts'

const rows = (csv: string) => csv.split('\n').slice(1).filter(Boolean)

export const demoRouter = Router()

demoRouter.get('/portfolio', async (_req, res) => {
  const [securities, trades, cash] = await Promise.all(['securities.csv', 'trades.csv', 'cash.csv'].map(readData))
  res.json((await analyze({
    symbols: rows(securities).map((r) => r.split(',')[0]),
    trades: rows(trades),
    cash: rows(cash),
  })).response)
})

demoRouter.get('/news', async (_req, res) => {
  const names = rows(await readData('securities.csv')).map((r) => r.split(',')[1])
  try {
    res.json(await getNews(names))
  } catch (e) {
    throw new HttpError(502, (e as Error).message)
  }
})
