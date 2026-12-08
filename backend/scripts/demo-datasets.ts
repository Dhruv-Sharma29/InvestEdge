// Writes the importable demo portfolios in docs/demo-data/: npm run demo:datasets
// The books are fictional; each trade's price is that day's close from the provider in use (Twelve Data
// with TWELVEDATA_API_KEY, else the simulation), so imports show no gain from an off-market fill.
// Refuses to write a book whose cash would go negative. Uses only symbols the demo book already caches.
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { historyStart, rateOn } from '../src/analytics.ts'
import { toCsv } from '../src/csv.ts'
import { pool } from '../src/db.ts'
import { getCloses, provider } from '../src/market.ts'

type Row = [date: string, type: string, symbol?: string, quantity?: number, amount?: number, note?: string]
const FEE = 1 // per trade, in the stock's currency
const COLUMNS = ['date', 'type', 'symbol', 'quantity', 'price', 'fee', 'amount', 'note']
const OUT = path.join(import.meta.dirname, '../../docs/demo-data')

const monthly = (amount: number) => ['2026-01-05', '2026-02-02', '2026-03-02', '2026-04-01', '2026-05-01', '2026-06-01',
  '2026-07-01', '2026-08-03', '2026-09-01', '2026-10-01', '2026-11-02'].map((d): Row => [d, 'DEPOSIT', undefined, undefined, amount, 'Monthly saving'])

const BOOKS: Record<string, { currency: string; rows: Row[] }> = {
  // Five sectors, a monthly saving plan, one rebalancing sell and an account fee: TWR and MWR differ.
  'balanced-us': {
    currency: 'USD',
    rows: [
      ['2025-12-02', 'DEPOSIT', undefined, undefined, 12000, 'Opening deposit'],
      ['2025-12-03', 'BUY', 'AAPL', 10], ['2025-12-03', 'BUY', 'MSFT', 5], ['2025-12-03', 'BUY', 'JPM', 8],
      ['2025-12-03', 'BUY', 'JNJ', 10], ['2025-12-03', 'BUY', 'XOM', 15],
      ...monthly(1500),
      ['2026-01-06', 'BUY', 'COST', 1], ['2026-02-04', 'BUY', 'AAPL', 4], ['2026-03-04', 'BUY', 'JNJ', 5],
      ['2026-04-07', 'BUY', 'JPM', 4], ['2026-05-05', 'BUY', 'COST', 1],
      ['2026-06-03', 'SELL', 'XOM', 5, undefined, 'Rebalance: energy above target'], ['2026-06-03', 'BUY', 'MSFT', 3],
      ['2026-07-07', 'BUY', 'AAPL', 4], ['2026-08-05', 'BUY', 'JPM', 3], ['2026-09-02', 'BUY', 'XOM', 8],
      ['2026-10-06', 'BUY', 'COST', 1], ['2026-11-04', 'BUY', 'JNJ', 4],
      ['2026-11-30', 'FEE', undefined, undefined, 25, 'Annual account fee'],
    ],
  },
  // Most of the money in three tech names, about half of it in one: high volatility, risk shares far above
  // weights, and a frontier that shows what spreading out would do.
  'concentrated-tech': {
    currency: 'USD',
    rows: [
      ['2025-12-02', 'DEPOSIT', undefined, undefined, 30000, 'Opening deposit'],
      ['2025-12-03', 'BUY', 'NVDA', 80], ['2025-12-03', 'BUY', 'AAPL', 25], ['2025-12-03', 'BUY', 'MSFT', 12],
      ['2026-03-10', 'DEPOSIT', undefined, undefined, 8000, 'Bonus'], ['2026-03-11', 'BUY', 'NVDA', 30],
      ['2026-08-12', 'SELL', 'AAPL', 10, undefined, 'Trim'], ['2026-08-12', 'BUY', 'NVDA', 15],
    ],
  },
  // Valued in rupees, holding dollar stocks: every price, fee and holding is converted at each day's rate,
  // so the return splits into the stocks' move and the rupee's.
  'us-stocks-in-inr': {
    currency: 'INR',
    rows: [
      ['2025-12-02', 'DEPOSIT', undefined, undefined, 600000, 'Opening deposit'],
      ['2025-12-03', 'BUY', 'MSFT', 4], ['2025-12-03', 'BUY', 'JNJ', 8], ['2025-12-03', 'BUY', 'COST', 2],
      ['2026-03-03', 'DEPOSIT', undefined, undefined, 150000, 'Quarterly saving'], ['2026-03-04', 'BUY', 'JPM', 4],
      ['2026-06-02', 'DEPOSIT', undefined, undefined, 150000, 'Quarterly saving'], ['2026-06-03', 'BUY', 'MSFT', 2], ['2026-06-03', 'BUY', 'JNJ', 2],
      ['2026-09-01', 'DEPOSIT', undefined, undefined, 150000, 'Quarterly saving'], ['2026-09-02', 'BUY', 'COST', 1], ['2026-09-02', 'BUY', 'JPM', 1],
      ['2026-10-15', 'WITHDRAWAL', undefined, undefined, 50000, 'School fees'],
    ],
  },
}

const symbols = [...new Set(Object.values(BOOKS).flatMap((b) => b.rows.flatMap((r) => (r[2] ? [r[2]] : []))))]
const from = historyStart(Object.values(BOOKS).flatMap((b) => b.rows.map((r) => r[0])))
const { closes } = await getCloses([...symbols, 'USD/INR'], from)
const series = (s: string) => closes.filter((c) => c.symbol === s).sort((a, b) => (a.date < b.date ? -1 : 1))
const round2 = (x: number) => Math.round(x * 100) / 100

const written: Record<string, string[][]> = {}
for (const [name, { currency, rows }] of Object.entries(BOOKS)) {
  const toBase = (date: string) => (currency === 'USD' ? 1 : rateOn(series(`USD/${currency}`), date))
  let cash = 0
  const lines = [...rows].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([date, type, symbol, quantity, amount, note]) => {
    if (type === 'BUY' || type === 'SELL') {
      const price = round2(rateOn(series(symbol!), date))
      cash += (type === 'BUY' ? -(price * quantity! + FEE) : price * quantity! - FEE) * toBase(date)
      if (cash < 0) throw new Error(`${name}: cash goes negative on ${date} (${symbol})`)
      return [date, type, symbol!, String(quantity), price.toFixed(2), String(FEE), '', note ?? '']
    }
    cash += type === 'DEPOSIT' ? amount! : -amount!
    if (cash < 0) throw new Error(`${name}: cash goes negative on ${date} (${type})`)
    return [date, type, '', '', '', '', String(amount), note ?? '']
  })
  written[name] = lines
  await writeFile(path.join(OUT, `${name}.csv`), toCsv([COLUMNS, ...lines]))
  console.log(`${name}.csv: ${lines.length} rows, ${currency}, cash left ${Math.round(cash)}`)
}

// For the import screen: two rows already in balanced-us (flagged as duplicates), one new row, and four errors.
const dup = written['balanced-us']
await writeFile(path.join(OUT, 'import-with-errors.csv'), toCsv([COLUMNS,
  dup[0], dup[1],
  ['2026-12-01', 'DEPOSIT', '', '', '', '', '1500', 'Monthly saving'],
  ['2026-13-01', 'DEPOSIT', '', '', '', '', '1500', 'Not a date'],
  ['2026-11-10', 'SPLIT', 'NVDA', '10', '', '', '', 'Not a transaction type'],
  ['2026-11-10', 'SELL', 'AAPL', '', '300.00', '1', '', 'Quantity missing'],
  ['2026-11-10', 'BUY', 'MSFT', '2', '-450.00', '1', '', 'Negative price'],
]))
console.log(`import-with-errors.csv written; prices from ${provider().name}`)
await pool.end()
