// Public demo: the sample book in backend/data, analyzed by the engine. No account needed,
// so anyone can try the dashboard without registering.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { Router } from 'express'
import { runEngine } from '../engine.ts'
import { HttpError } from '../http.ts'
import { getCloses, getNews } from '../market.js'

const DATA = path.join(import.meta.dirname, '../../data')
const BENCHMARK = process.env.BENCHMARK_SYMBOL || 'SPY'
const BENCHMARK_LABEL = process.env.BENCHMARK_LABEL || 'S&P 500 (SPY)'

const readData = (name: string) => readFile(path.join(DATA, name), 'utf8').then((s) => s.trim())

async function loadBook() {
  const [securities, trades] = await Promise.all([readData('securities.csv'), readData('trades.csv')])
  const rows = securities.split('\n').slice(1).map((l) => l.split(','))
  return {
    securities, trades,
    symbols: rows.map((r) => r[0]),
    names: rows.map((r) => r[1]),
    sectorOrder: [...new Set(rows.map((r) => r[2]))],
  }
}

export const demoRouter = Router()

demoRouter.get('/portfolio', async (_req, res) => {
  const book = await loadBook()
  const { source, warning, closes } = await getCloses([...book.symbols, BENCHMARK])
  const prices = closes.map((c: { date: string; symbol: string; close: number }) => `${c.date},${c.symbol},${c.close}`).join('\n')
  let report
  try {
    report = await runEngine(
      `#securities\n${book.securities}\n#trades\n${book.trades}\n#benchmark\nsymbol\n${BENCHMARK}\n` +
        `#prices\ndate,symbol,close\n${prices}\n`,
    )
  } catch (e) {
    throw new HttpError(502, `Analytics engine failed: ${(e as Error).message}`)
  }
  res.json({ source, warning, sectorOrder: book.sectorOrder, benchmarkLabel: BENCHMARK_LABEL, ...report })
})

demoRouter.get('/news', async (_req, res) => {
  const { names } = await loadBook()
  try {
    res.json(await getNews(names))
  } catch (e) {
    throw new HttpError(502, (e as Error).message)
  }
})
