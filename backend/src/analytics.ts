// Turns a book of trades and cash events into the engine's input, fetches prices, runs the engine.
// Used by the public demo and by signed-in users' portfolios alike.
//
// Currencies: trade prices, fees and dividends are in the instrument's own currency; deposits,
// withdrawals and account fees are in the portfolio's base currency. Everything is converted to the
// base currency here, at each day's closing rate, before the engine runs, so the engine works in
// one currency. Cost basis therefore uses the rate on the trade date, and unrealized gains include
// currency moves, which is what an investor in that currency actually earned.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { runEngine } from './engine.ts'
import { Checker, HttpError } from './http.ts'
import { getCloses, lookupInstruments } from './market.ts'
import type { Bar } from './market.ts'

export const DATA = path.join(import.meta.dirname, '../data')
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const BENCHMARK = process.env.BENCHMARK_SYMBOL || 'SPY'
const BENCHMARK_LABEL = process.env.BENCHMARK_LABEL || 'S&P 500 (SPY)'
// The engine contract this API speaks (see engine/src/engine.hpp). A different major is refused.
export const CONTRACT = '1.2'
const major = (v: unknown) => String(v).split('.')[0]

export const readData = (name: string) => readFile(path.join(DATA, name), 'utf8').then((s) => s.trim())

// Sectors for symbols we know. The free market-data plan has no sector data, so anything else is
// grouped by instrument type: ETFs together, other listings as "Unclassified".
let reference: Promise<Map<string, { name: string; sector: string }>> | null = null
export function referenceSecurities() {
  reference ??= readData('securities.csv').then((csv) => new Map(
    csv.split('\n').slice(1).map((l) => l.split(',')).map(([symbol, name, sector]) => [symbol, { name, sector }]),
  ))
  return reference
}

export interface Book {
  symbols: string[]
  trades: string[] // engine rows: date,symbol,side,qty,price,fee (instrument currency)
  cash: string[]   // engine rows: date,type,symbol,amount (dividends: instrument currency; others: base)
  splits?: string[] // engine rows: date,symbol,ratio (new shares per old share)
  baseCurrency?: string
}

// Exchanges that quote in a currency's minor unit: London in pence, Johannesburg in cents, Tel Aviv
// in agorot. Prices are converted with the major currency's rate divided by 100.
const MINOR_UNITS: Record<string, string> = { GBp: 'GBP', GBX: 'GBP', ZAc: 'ZAR', ILA: 'ILS' }

const isoDaysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)

/** First price date analyze asks for: the earliest row's date, but at least a year back, so the risk numbers have data. */
export function historyStart(rows: string[]) {
  const first = rows.map((r) => r.slice(0, 10)).sort()[0]
  return first && first < isoDaysAgo(365) ? first : isoDaysAgo(365)
}

/** Rate on `date` from a series sorted by date: the last close on or before it, else the first. */
export function rateOn(series: Bar[], date: string): number {
  let lo = 0, hi = series.length - 1, best = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (series[mid].date <= date) { best = mid; lo = mid + 1 } else hi = mid - 1
  }
  return series[best].close
}

/** Portfolio lab settings (engine #lab and #shocks sections). */
export interface Lab {
  maxWeight: number
  paths: number
  horizonDays: number
  seed: number
  shocks: { scope: 'market' | 'sector' | 'symbol'; target: string; move: number }[]
}

/** Validates lab settings from a request body; omitted fields take their defaults. */
export function labParams(body: unknown): Lab {
  const b = (body ?? {}) as Record<string, unknown>
  const c = new Checker()
  const num = (field: string, fallback: number, lo: number, hi: number, whole = true) => {
    const v = b[field] ?? fallback
    c.check(typeof v === 'number' && v >= lo && v <= hi && (!whole || Number.isInteger(v)), field,
      `Must be ${whole ? 'a whole number' : 'a number'} from ${lo} to ${hi}`)
    return v as number
  }
  const lab: Lab = {
    maxWeight: num('maxWeight', 0.4, 0.05, 1, false),
    paths: num('paths', 2000, 100, 10000),
    horizonDays: num('horizonDays', 252, 5, 1260),
    seed: num('seed', 1, 0, 2 ** 31 - 1),
    shocks: [],
  }
  const shocks = b.shocks ?? []
  c.check(Array.isArray(shocks) && shocks.length <= 10, 'shocks', 'Must be a list of at most 10 scenarios')
  if (Array.isArray(shocks)) {
    shocks.slice(0, 10).forEach((raw, i) => {
      const k = (raw ?? {}) as Record<string, unknown>
      const target = k.scope === 'market' ? '' : k.target
      const ok = ['market', 'sector', 'symbol'].includes(k.scope as string)
        && typeof target === 'string' && target.length <= 60 && !/[,\r\n]/.test(target) // the engine reads CSV
        && (k.scope === 'market' || target.length > 0)
        && typeof k.move === 'number' && k.move > -1 && k.move <= 1
      c.check(ok, `shocks[${i}]`, 'Needs a scope (market, sector or symbol), a target unless market, and a move above -1 and at most 1')
      if (ok) lab.shocks.push({ scope: k.scope as Lab['shocks'][number]['scope'], target: target as string, move: k.move as number })
    })
  }
  c.done()
  return lab
}

/**
 * Runs the engine on a book. Returns the API response, plus the exact engine input and raw output
 * for snapshots.
 */
export async function analyze(book: Book, lab?: Lab) {
  const base = book.baseCurrency ?? 'USD'
  const all = [...book.symbols, BENCHMARK]
  const [known, meta] = await Promise.all([referenceSecurities(), lookupInstruments(all)])
  const quoted = (s: string) => meta.get(s)?.currency ?? 'USD'
  const currencyOf = (s: string) => MINOR_UNITS[quoted(s)] ?? quoted(s)
  const scaleOf = (s: string) => (MINOR_UNITS[quoted(s)] ? 0.01 : 1)
  const pairs = [...new Set(all.map(currencyOf).filter((c) => c !== base))].map((c) => `${c}/${base}`)

  const { source, warning, closes } = await getCloses([...all, ...pairs], historyStart([...book.trades, ...book.cash]))

  const fx = new Map<string, Bar[]>(pairs.map((p) => [p, closes.filter((c) => c.symbol === p)]))
  const rate = (symbol: string, date: string) => {
    const c = currencyOf(symbol)
    return scaleOf(symbol) * (c === base ? 1 : rateOn(fx.get(`${c}/${base}`)!, date))
  }
  const prices = closes.filter((c) => !c.symbol.includes('/'))
    .map((c) => `${c.date},${c.symbol},${c.close * rate(c.symbol, c.date)}`)
  const trades = book.trades.map((row) => {
    const [d, s, side, q, p, fee] = row.split(',')
    const r = rate(s, d)
    return `${d},${s},${side},${q},${Number(p) * r},${Number(fee || 0) * r}`
  })
  const cash = book.cash.map((row) => {
    const [d, type, s, amount] = row.split(',')
    return type === 'DIVIDEND' ? `${d},${type},${s},${Number(amount) * rate(s, d)}` : row
  })

  const securities = book.symbols.map((s) => {
    const m = meta.get(s)
    const name = (m && m.name !== s ? m.name : known.get(s)?.name ?? s).replace(/,/g, '') // the engine reads CSV
    const sector = known.get(s)?.sector ?? (m?.type === 'ETF' ? 'ETFs' : 'Unclassified')
    return `${s},${name},${sector}`
  })
  const sectorOrder = [...new Set([...known.values()].map((k) => k.sector)), 'ETFs', 'Unclassified', 'Cash']

  const input = [
      '#contract', 'version', CONTRACT,
      '#securities', 'symbol,name,sector', ...securities,
      '#trades', 'date,symbol,side,qty,price,fee', ...trades,
      '#cash', 'date,type,symbol,amount', ...cash,
      '#splits', 'date,symbol,ratio', ...(book.splits ?? []),
      '#benchmark', 'symbol', BENCHMARK,
      '#prices', 'date,symbol,close', ...prices,
      ...(lab ? [
        '#lab', 'name,value', `maxWeight,${lab.maxWeight}`, `paths,${lab.paths}`, `horizon,${lab.horizonDays}`, `seed,${lab.seed}`,
        '#shocks', 'scope,target,move', ...lab.shocks.map((k) => `${k.scope},${k.target},${k.move}`),
      ] : []), '',
    ].join('\n')
  const report = await runChecked(input)
  // The rate that valued today's holdings: the one on the last price date, not a newer FX close.
  const asOf = closes.reduce((d, c) => (!c.symbol.includes('/') && c.date > d ? c.date : d), '')
  const rates = pairs.map((pair) => ({ pair, rate: rateOn(fx.get(pair)!, asOf), date: asOf }))
  const context = { source, warning, baseCurrency: base, fx: rates, sectorOrder, benchmarkLabel: BENCHMARK_LABEL }
  // inputSha256 names the exact engine input, so a report can be matched to a snapshot of the same data.
  return { response: { ...context, ...report, inputSha256: sha256(input) }, context, report, input }
}

/** Runs the engine and checks it speaks our contract's major version. */
export async function runChecked(input: string) {
  let report
  try {
    report = await runEngine(input)
  } catch (e) {
    throw new HttpError(502, `Analytics engine failed: ${(e as Error).message}`)
  }
  if (major(report.contract) !== major(CONTRACT)) {
    throw new HttpError(502, `Analytics engine speaks contract ${report.contract}; this API needs ${CONTRACT}`)
  }
  return report
}
