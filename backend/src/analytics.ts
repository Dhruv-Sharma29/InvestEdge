// Turns a book of trades and cash events into the engine's input, fetches prices, runs the engine.
// Used by the public demo and by signed-in users' portfolios alike.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { runEngine } from './engine.ts'
import { HttpError } from './http.ts'
import { getCloses } from './market.js'

export const DATA = path.join(import.meta.dirname, '../data')
const BENCHMARK = process.env.BENCHMARK_SYMBOL || 'SPY'
const BENCHMARK_LABEL = process.env.BENCHMARK_LABEL || 'S&P 500 (SPY)'

export const readData = (name: string) => readFile(path.join(DATA, name), 'utf8').then((s) => s.trim())

// Names and sectors for symbols we know. ponytail: a fixed list until Phase 3 adds instrument lookup;
// anything else shows its ticker as the name and "Unclassified" as the sector.
let reference: Promise<Map<string, { name: string; sector: string }>> | null = null
export function referenceSecurities() {
  reference ??= readData('securities.csv').then((csv) => new Map(
    csv.split('\n').slice(1).map((l) => l.split(',')).map(([symbol, name, sector]) => [symbol, { name, sector }]),
  ))
  return reference
}

export interface Book {
  symbols: string[]
  trades: string[] // engine rows: date,symbol,side,qty,price,fee
  cash: string[]   // engine rows: date,type,symbol,amount
}

export async function analyze(book: Book) {
  const known = await referenceSecurities()
  const securities = book.symbols.map((s) => {
    const k = known.get(s)
    return `${s},${k?.name ?? s},${k?.sector ?? 'Unclassified'}`
  })
  const sectorOrder = [...new Set([...known.values()].map((k) => k.sector)), 'Unclassified', 'Cash']
  const { source, warning, closes } = await getCloses([...book.symbols, BENCHMARK])
  const prices = closes.map((c: { date: string; symbol: string; close: number }) => `${c.date},${c.symbol},${c.close}`)
  let report
  try {
    report = await runEngine([
      '#securities', 'symbol,name,sector', ...securities,
      '#trades', 'date,symbol,side,qty,price,fee', ...book.trades,
      '#cash', 'date,type,symbol,amount', ...book.cash,
      '#benchmark', 'symbol', BENCHMARK,
      '#prices', 'date,symbol,close', ...prices, '',
    ].join('\n'))
  } catch (e) {
    throw new HttpError(502, `Analytics engine failed: ${(e as Error).message}`)
  }
  return { source, warning, sectorOrder, benchmarkLabel: BENCHMARK_LABEL, ...report }
}
