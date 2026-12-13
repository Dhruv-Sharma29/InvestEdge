// Market data behind one interface with two providers: a seeded simulation that needs no setup
// (the UI labels it as demo data), and Twelve Data when TWELVEDATA_API_KEY is set. Live daily
// closes are cached in Postgres and topped up with only the new bars, because the free plan allows
// 8 calls a minute and 800 a day. Live mode never fills a gap with simulated prices: a symbol with
// no data is an error that says why.
import { pool } from './db.ts'
import { HttpError } from './http.ts'

export interface Bar { date: string; symbol: string; close: number }
export interface Instrument {
  symbol: string; name: string; exchange: string | null; currency: string; type: string | null; country: string | null
}
interface Provider {
  name: 'demo' | 'twelvedata'
  /** Daily closes from `from` (YYYY-MM-DD) to today. `symbol` may be a currency pair like USD/INR. */
  history(symbol: string, from: string): Promise<Bar[]>
  search(query: string): Promise<Instrument[]>
}

// Base currencies a portfolio can use. Both providers can convert between any two of these.
export const CURRENCIES = ['USD', 'INR', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'CHF', 'SGD'] as const

const DAY = 86_400_000
const CACHE_MS = 15 * 60_000
const INSTRUMENT_TTL_DAYS = 30

// ---------- demo provider ----------

// Start price, annual vol and market beta per symbol; anything else gets the default.
const DEMO: Record<string, [number, number, number]> = {
  AAPL: [196, 0.26, 1.1], MSFT: [418, 0.24, 1.0], NVDA: [128, 0.48, 1.7],
  JPM: [204, 0.22, 1.0], XOM: [112, 0.25, 0.6], JNJ: [151, 0.16, 0.5], COST: [905, 0.2, 0.7],
  SPY: [602, 0.16, 1.0], // benchmark: the market factor itself
}
const DEMO_DEFAULT: [number, number, number] = [100, 0.3, 1]
const DEMO_NAMES: Record<string, string> = {
  AAPL: 'Apple Inc.', MSFT: 'Microsoft Corp.', NVDA: 'NVIDIA Corp.', JPM: 'JPMorgan Chase & Co.',
  XOM: 'Exxon Mobil Corp.', JNJ: 'Johnson & Johnson', COST: 'Costco Wholesale Corp.', SPY: 'SPDR S&P 500 ETF Trust',
}
// Units of each currency per US dollar where the simulation starts; each then drifts randomly.
const DEMO_FX: Record<string, number> = { USD: 1, INR: 84, EUR: 0.92, GBP: 0.79, JPY: 150, CAD: 1.37, AUD: 1.52, CHF: 0.88, SGD: 1.34 }
const ANCHOR = Date.UTC(2025, 11, 1) // simulation starts here so past trade prices never move
const MKT_VOL = 0.16
const FX_VOL = 0.06

function rng(seedText: string) { // mulberry32 seeded from a string hash
  let a = [...seedText].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 2654435761) >>> 0, 7)
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r())

function tradingDays(endMs: number) {
  const days: string[] = []
  for (let t = ANCHOR; t <= endMs; t += DAY) {
    const wd = new Date(t).getUTCDay()
    if (wd !== 0 && wd !== 6) days.push(new Date(t).toISOString().slice(0, 10))
  }
  return days
}

export function demoCloses(symbols: string[], now = Date.now()): Bar[] {
  const days = tradingDays(now)
  const mr = rng('MARKET')
  const market = days.map(() => gauss(mr) * MKT_VOL / Math.sqrt(252))
  const out: Bar[] = []
  for (const symbol of symbols) {
    const [start, vol, beta] = DEMO[symbol] ?? DEMO_DEFAULT
    const idio = Math.sqrt(Math.max(vol ** 2 - (beta * MKT_VOL) ** 2, 0.0001)) / Math.sqrt(252)
    const r = rng(symbol)
    let price = start
    days.forEach((date, i) => {
      price *= Math.exp(0.08 / 252 + beta * market[i] + idio * gauss(r))
      out.push({ date, symbol, close: price })
    })
    // "Live" wiggle on the latest bar, changing every 10 seconds.
    const tick = rng(symbol + Math.floor(now / 10_000))
    out[out.length - 1].close = price * (1 + 0.002 * gauss(tick))
  }
  // ponytail: full history since ANCHOR (~260 bars/year); trim here if the demo runs for years.
  return out.map((c) => ({ ...c, close: +c.close.toFixed(2) }))
}

/** Simulated BASE/QUOTE rates on the same days: each currency drifts against the dollar. */
export function demoFx(pair: string, now = Date.now()): Bar[] {
  const [base, quote] = pair.split('/')
  if (!(base in DEMO_FX) || !(quote in DEMO_FX)) throw new Error(`No demo rate for ${pair}`)
  const days = tradingDays(now)
  const walk = (c: string) => {
    const r = rng(`FX:${c}`)
    let v = DEMO_FX[c]
    return days.map(() => (c === 'USD' ? 1 : (v *= Math.exp(FX_VOL / Math.sqrt(252) * gauss(r)))))
  }
  const b = walk(base), q = walk(quote)
  return days.map((date, i) => ({ date, symbol: pair, close: +(q[i] / b[i]).toFixed(6) }))
}

const demo: Provider = {
  name: 'demo',
  async history(symbol, from) {
    const bars = symbol.includes('/') ? demoFx(symbol) : demoCloses([symbol])
    return bars.filter((b) => b.date >= from)
  },
  async search(query) {
    const q = query.trim().toUpperCase()
    return Object.entries(DEMO_NAMES)
      .filter(([s, n]) => s.startsWith(q) || n.toUpperCase().includes(q))
      .map(([symbol, name]) => ({ symbol, name, exchange: 'DEMO', currency: 'USD', type: symbol === 'SPY' ? 'ETF' : 'Common Stock', country: 'United States' }))
  },
}

// ---------- Twelve Data provider ----------

async function twelve(endpoint: string, params: Record<string, string>) {
  const url = new URL(`https://api.twelvedata.com/${endpoint}`)
  url.search = new URLSearchParams({ ...params, apikey: process.env.TWELVEDATA_API_KEY! }).toString()
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  const body = await res.json()
  if (body.status === 'error') throw new Error(body.message ?? `HTTP ${res.status}`)
  return body
}

const twelveData: Provider = {
  name: 'twelvedata',
  async history(symbol, from) {
    // One credit returns everything from start_date. ponytail: the API caps a response at 5000 bars
    // (about 20 years); older trades then start from the first bar it returns.
    const body = await twelve('time_series', { symbol, interval: '1day', start_date: from, outputsize: '5000' })
    return (body.values as { datetime: string; close: string }[])
      .map((v) => ({ date: v.datetime.slice(0, 10), symbol, close: Number(v.close) }))
  },
  async search(query) {
    // Free: symbol_search uses no credits. A ticker trades on several exchanges; the first result
    // is the primary listing, which is the one time_series prices by default. US listings go first
    // because the free plan only prices those; the rest stay for paid plans.
    const body = await twelve('symbol_search', { symbol: query, outputsize: '30' })
    const seen = new Set<string>()
    const data = (body.data as Record<string, string>[]).filter((d) => !seen.has(d.symbol) && seen.add(d.symbol))
    return [...data.filter((d) => d.country === 'United States'), ...data.filter((d) => d.country !== 'United States')].map((d) => ({
      symbol: d.symbol, name: d.instrument_name, exchange: d.exchange ?? null, currency: d.currency,
      type: d.instrument_type ?? null, country: d.country ?? null,
    }))
  },
}

export const provider = (): Provider => (process.env.TWELVEDATA_API_KEY ? twelveData : demo)

// ---------- status, rate limit, cache ----------

/** Reported by /health; nothing there calls the provider. */
export const marketStatus = {
  lastSuccess: null as string | null,
  lastError: null as { at: string; message: string } | null,
}
const ok = () => { marketStatus.lastSuccess = new Date().toISOString() }
const failed = (message: string) => { marketStatus.lastError = { at: new Date().toISOString(), message } }

// ponytail: per process, matching one app instance; share it through Postgres if there are several.
const calls: number[] = []
function takeCredit() {
  const limit = Number(process.env.MARKET_CALLS_PER_MINUTE || 8)
  const now = Date.now()
  while (calls.length && now - calls[0] > 60_000) calls.shift()
  if (calls.length >= limit) return false
  calls.push(now)
  return true
}
export const creditsLeft = () => {
  const now = Date.now()
  return Math.max(0, Number(process.env.MARKET_CALLS_PER_MINUTE || 8) - calls.filter((t) => now - t <= 60_000).length)
}

const inFlight = new Map<string, Promise<string | null>>()

/** Brings one cached series up to date. Returns why it could not, or null. Never throws. */
function refresh(symbol: string, from: string): Promise<string | null> {
  const key = `${symbol}|${from}`
  if (!inFlight.has(key)) {
    inFlight.set(key, (async () => {
      const { rows } = await pool.query(
        `SELECT to_char(covered_from, 'YYYY-MM-DD') AS covered_from, fetched_at FROM price_series WHERE symbol = $1`, [symbol])
      const s = rows[0]
      const covered = s && s.covered_from <= from
      if (covered && Date.now() - new Date(s.fetched_at).getTime() < CACHE_MS) return null
      const limited = `the data plan allows ${process.env.MARKET_CALLS_PER_MINUTE || 8} price requests a minute; try again in a minute`
      if (!takeCredit()) return limited
      try {
        // Already covered: fetch from the second-to-last stored bar. The last may have been an
        // intraday close; the one before is settled, so it must come back unchanged. Closes are
        // split-adjusted, so after a split the provider rescales all history: then refetch it all.
        const tail = covered ? (await pool.query(
          `SELECT to_char(date, 'YYYY-MM-DD') AS date, close::float8 AS close FROM price_bars
           WHERE symbol = $1 ORDER BY date DESC LIMIT 2`, [symbol])).rows : []
        const anchor = tail[1]
        let bars = await provider().history(symbol, tail.at(-1)?.date ?? from)
        const again = bars.find((b) => b.date === anchor?.date)
        const rescaled = !!again && Math.abs(again.close / anchor.close - 1) > 1e-3
        if (rescaled) {
          if (!takeCredit()) return `${limited} (its history was rescaled, probably by a split)`
          bars = await provider().history(symbol, s.covered_from)
        }
        const client = await pool.connect()
        try {
          await client.query('BEGIN')
          if (rescaled) await client.query('DELETE FROM price_bars WHERE symbol = $1', [symbol])
          await client.query(
            `INSERT INTO price_series (symbol, covered_from, fetched_at) VALUES ($1, $2, now())
             ON CONFLICT (symbol) DO UPDATE SET covered_from = least(price_series.covered_from, $2), fetched_at = now()`,
            [symbol, from])
          await client.query(
            `INSERT INTO price_bars (symbol, date, close) SELECT $1, d, c FROM unnest($2::date[], $3::numeric[]) AS t(d, c)
             ON CONFLICT (symbol, date) DO UPDATE SET close = excluded.close`,
            [symbol, bars.map((b) => b.date), bars.map((b) => b.close)])
          await client.query('COMMIT')
        } catch (e) {
          await client.query('ROLLBACK')
          throw e
        } finally {
          client.release()
        }
        ok()
        return null
      } catch (e) {
        failed(`${symbol}: ${(e as Error).message}`)
        return (e as Error).message
      }
    })().finally(() => inFlight.delete(key)))
  }
  return inFlight.get(key)!
}

/**
 * Daily closes for every symbol from `from`. Demo mode simulates them. Live mode serves the
 * Postgres cache, topped up when older than 15 minutes; if a refresh fails, older cached bars are
 * used with a warning, and a symbol with no bars at all is an error naming the reason.
 */
export async function getCloses(symbols: string[], from: string) {
  const p = provider()
  if (p.name === 'demo') {
    return { source: 'demo', closes: (await Promise.all(symbols.map((s) => p.history(s, from)))).flat() }
  }
  const closes: Bar[] = []
  const stale: string[] = []
  const missing: string[] = []
  for (const symbol of symbols) { // sequential: each refresh spends a credit from the per-minute budget
    const problem = await refresh(symbol, from)
    const { rows } = await pool.query(
      `SELECT to_char(date, 'YYYY-MM-DD') AS date, close::float8 AS close FROM price_bars
       WHERE symbol = $1 AND date >= $2::date - 7 ORDER BY date`, [symbol, from])
    if (!rows.length) missing.push(`${symbol} (${problem ?? 'the provider returned no prices'})`)
    else {
      if (problem) stale.push(`${symbol} (${problem})`)
      closes.push(...rows.map((r) => ({ date: r.date, symbol, close: r.close })))
    }
  }
  if (missing.length) {
    const limited = missing.some((m) => m.includes('a minute'))
    throw new HttpError(limited ? 503 : 502, `No prices yet for ${missing.join(', ')}`)
  }
  return { source: p.name, warning: stale.length ? `Prices may be out of date for ${stale.join(', ')}` : undefined, closes }
}

// ---------- instruments ----------

const searchCache = new Map<string, { at: number; value: Instrument[] }>()

export async function searchInstruments(query: string): Promise<Instrument[]> {
  const p = provider()
  const key = `${p.name}|${query.toUpperCase()}`
  const hit = searchCache.get(key)
  if (hit && Date.now() - hit.at < 60 * 60_000) return hit.value
  let value: Instrument[]
  try {
    value = await p.search(query)
    if (p.name !== 'demo') ok()
  } catch (e) {
    failed(`search: ${(e as Error).message}`)
    throw new HttpError(502, `Instrument search failed: ${(e as Error).message}`)
  }
  if (searchCache.size > 1000) searchCache.clear()
  searchCache.set(key, { at: Date.now(), value })
  return value
}

/**
 * Metadata for each symbol: the Postgres cache, else an exact match from the provider's search.
 * A symbol the provider doesn't know maps to null. In demo mode any ticker is valid (it gets a
 * simulated price path) and is priced in dollars. If the provider can't be reached, an expired
 * cache entry is still used; only a symbol never seen before is assumed to be a dollar listing.
 */
export async function lookupInstruments(symbols: string[]): Promise<Map<string, Instrument | null>> {
  const out = new Map<string, Instrument | null>()
  const unique = [...new Set(symbols)]
  if (provider().name === 'demo') {
    for (const s of unique) {
      out.set(s, { symbol: s, name: DEMO_NAMES[s] ?? s, exchange: 'DEMO', currency: 'USD', type: s === 'SPY' ? 'ETF' : 'Common Stock', country: 'United States' })
    }
    return out
  }
  const { rows } = await pool.query(
    `SELECT symbol, name, exchange, currency, type, country, updated_at > now() - make_interval(days => $2) AS fresh
     FROM instruments WHERE symbol = ANY($1)`, [unique, INSTRUMENT_TTL_DAYS])
  const cached = new Map(rows.map(({ fresh, ...r }) => [r.symbol, { fresh, r: r as Instrument }]))
  for (const [s, c] of cached) if (c.fresh) out.set(s, c.r)
  for (const s of unique.filter((x) => !out.has(x))) {
    let found: Instrument | undefined
    try {
      found = (await searchInstruments(s)).find((i) => i.symbol === s)
    } catch {
      out.set(s, cached.get(s)?.r ?? { symbol: s, name: s, exchange: null, currency: 'USD', type: null, country: null })
      continue
    }
    out.set(s, found ?? null)
    if (found) {
      await pool.query(
        `INSERT INTO instruments (symbol, name, exchange, currency, type, country) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (symbol) DO UPDATE SET name = $2, exchange = $3, currency = $4, type = $5, country = $6, updated_at = now()`,
        [s, found.name, found.exchange, found.currency, found.type, found.country])
    }
  }
  return out
}

// ---------- news ----------

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', '#39': "'" }
const decode = (s: string) => s.replace(/&(amp|quot|apos|lt|gt|nbsp|#39);/g, (_, e) => ENTITIES[e])
const mostlyLatin = (s: string) => [...s].filter((c) => c.charCodeAt(0) < 0x250).length / s.length > 0.8

// "Apple Inc." -> "Apple", "Costco Wholesale Corp." -> "Costco": the names people write in headlines.
const SUFFIX = /[\s,]+(inc|corp|corporation|co|ltd|plc|wholesale|& co|etf|trust)\.?$/i
export const shortName = (name: string) => {
  let n = name.trim()
  while (SUFFIX.test(n)) n = n.replace(SUFFIX, '')
  return n
}

const newsCache = new Map<string, { at: number; value: unknown }>()

export interface Article { title: string; source?: string; url: string; publishedAt: string; summary?: string }
export interface Holding { symbol: string; name: string; weight: number }

const words = (s: string) => new Set(s.toLowerCase().replace(/ [-|] [^-|]+$/, '').match(/[a-z0-9]+/g) ?? [])
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Orders headlines by how much they matter to this portfolio and merges near-duplicates.
 * An article is about a holding when its short name (or a ticker of 3+ letters) appears in the title
 * (counts 1) or only in the summary (0.5). Score = sum of those x the holding's weight, halved for
 * every 2 days of age. Two titles sharing 60% of their words (Jaccard) are one story: the best
 * scored stays, the other outlets go in alsoIn.
 */
export function rankNews(articles: Article[], holdings: Holding[], now = Date.now()) {
  const patterns = holdings.map((h) => ({
    symbol: h.symbol, weight: h.weight,
    name: new RegExp(`\\b${escape(shortName(h.name))}\\b`, 'i'),
    ticker: h.symbol.length >= 3 ? new RegExp(`\\b${escape(h.symbol)}\\b`) : null,
  }))
  const scored = articles.map((a) => {
    let match = 0
    const about: string[] = []
    for (const p of patterns) {
      const hit = (t = '') => p.name.test(t) || !!p.ticker?.test(t)
      const m = hit(a.title) ? 1 : hit(a.summary) ? 0.5 : 0
      if (m) { about.push(p.symbol); match += m * p.weight }
    }
    const ageDays = Math.max(0, (now - Date.parse(a.publishedAt)) / 86_400_000)
    return { ...a, about, alsoIn: [] as string[], score: match * 0.5 ** (ageDays / 2), w: words(a.title) }
  }).filter((a) => a.about.length).sort((a, b) => b.score - a.score)

  const kept: typeof scored = []
  for (const a of scored) {
    const same = kept.find((k) => {
      const shared = [...a.w].filter((x) => k.w.has(x)).length
      return shared / (a.w.size + k.w.size - shared) >= 0.6
    })
    if (!same) kept.push(a)
    else if (a.source && a.source !== same.source && !same.alsoIn.includes(a.source)) same.alsoIn.push(a.source)
  }
  return kept.map(({ w: _w, score: _s, ...a }) => a)
}

/** Recent headlines about the holdings (largest first), ranked by rankNews. */
export async function getNews(holdings: Holding[]) {
  const key = process.env.NEWSAPI_KEY
  if (!key || !holdings.length) return { source: key ? 'newsapi' : 'demo', articles: [] }
  const cacheKey = holdings.map((h) => `${h.symbol}:${h.weight.toFixed(3)}`).join('|')
  const hit = newsCache.get(cacheKey)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value
  const url = new URL('https://newsapi.org/v2/everything')
  url.search = new URLSearchParams({
    // NewsAPI caps q at 500 characters; the first names are the largest holdings.
    q: holdings.map((h) => `"${shortName(h.name)}"`).join(' OR ').slice(0, 500).replace(/ OR "[^"]*$/, ''),
    searchIn: 'title', language: 'en', sortBy: 'publishedAt', pageSize: '40',
  }).toString()
  const res = await fetch(url, { headers: { 'X-Api-Key': key }, signal: AbortSignal.timeout(10_000) })
  const body = await res.json()
  if (body.status !== 'ok') throw new Error(`NewsAPI: ${body.message ?? res.status}`)
  const raw = (body.articles as Record<string, string & { name?: string }>[])
    .filter((a) => a.title && mostlyLatin(a.title)) // the API's language filter lets some through
    .map((a) => ({
      title: decode(a.title), source: (a.source as unknown as { name?: string })?.name, url: a.url,
      publishedAt: a.publishedAt, summary: a.description ? decode(a.description) : undefined,
    }))
  const value = { source: 'newsapi', articles: rankNews(raw, holdings).slice(0, 12) }
  if (newsCache.size > 200) newsCache.clear()
  newsCache.set(cacheKey, { at: Date.now(), value })
  return value
}
