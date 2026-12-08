// Market data: Twelve Data when TWELVEDATA_API_KEY is set, otherwise a seeded
// simulation so the app runs with zero setup. Demo prices are synthetic and the
// UI labels them that way.

const TWELVE_KEY = process.env.TWELVEDATA_API_KEY
const NEWS_KEY = process.env.NEWSAPI_KEY
const DAYS = 252
const CACHE_MS = 15 * 60_000

// ---------- demo market ----------

// Start price, annual vol and market beta per symbol; anything else gets the default.
const DEMO = {
  AAPL: [196, 0.26, 1.1], MSFT: [418, 0.24, 1.0], NVDA: [128, 0.48, 1.7],
  JPM: [204, 0.22, 1.0], XOM: [112, 0.25, 0.6], JNJ: [151, 0.16, 0.5], COST: [905, 0.2, 0.7],
  SPY: [602, 0.16, 1.0], // benchmark: the market factor itself
}
const DEMO_DEFAULT = [100, 0.3, 1]
const ANCHOR = Date.UTC(2025, 11, 1) // simulation starts here so past trade prices never move
const MKT_VOL = 0.16

function rng(seedText) { // mulberry32 seeded from a string hash
  let a = [...seedText].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 2654435761) >>> 0, 7)
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r())

function tradingDays(endMs) {
  const days = []
  for (let t = ANCHOR; t <= endMs; t += 86_400_000) {
    const wd = new Date(t).getUTCDay()
    if (wd !== 0 && wd !== 6) days.push(new Date(t).toISOString().slice(0, 10))
  }
  return days
}

export function demoCloses(symbols, now = Date.now()) {
  const days = tradingDays(now)
  const mr = rng('MARKET')
  const market = days.map(() => gauss(mr) * MKT_VOL / Math.sqrt(252))
  const out = []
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

// ---------- live market ----------

const cache = new Map()
async function cached(key, load) {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value
  const value = await load()
  cache.set(key, { at: Date.now(), value })
  return value
}

async function twelveData(symbol) {
  const url = new URL('https://api.twelvedata.com/time_series')
  url.search = new URLSearchParams({ symbol, interval: '1day', outputsize: String(DAYS), apikey: TWELVE_KEY })
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  const body = await res.json()
  if (body.status !== 'ok') throw new Error(`Twelve Data ${symbol}: ${body.message ?? res.status}`)
  return body.values.map((v) => ({ date: v.datetime.slice(0, 10), symbol, close: Number(v.close) }))
}

export async function getCloses(symbols) {
  if (!TWELVE_KEY) return { source: 'demo', closes: demoCloses(symbols) }
  try {
    const closes = []
    // ponytail: sequential fetch + 15 min cache to stay under the free tier's per-minute limit.
    for (const s of symbols) closes.push(...(await cached(`px:${s}`, () => twelveData(s))))
    return { source: 'twelvedata', closes }
  } catch (err) {
    console.warn(`[market] ${err.message}; falling back to demo prices`)
    return { source: 'demo', warning: err.message, closes: demoCloses(symbols) }
  }
}

// ---------- news ----------

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', '#39': "'" }
const decode = (s) => s.replace(/&(amp|quot|apos|lt|gt|nbsp|#39);/g, (_, e) => ENTITIES[e])
const mostlyLatin = (s) => [...s].filter((c) => c.charCodeAt(0) < 0x250).length / s.length > 0.8

// "Apple Inc." -> "Apple", "Costco Wholesale Corp." -> "Costco": the names people write in headlines.
const SUFFIX = /[\s,]+(inc|corp|corporation|co|ltd|plc|wholesale|& co)\.?$/i
export const shortName = (name) => {
  let n = name.trim()
  while (SUFFIX.test(n)) n = n.replace(SUFFIX, '')
  return n
}

export async function getNews(names) {
  if (!NEWS_KEY) return { source: 'demo', articles: [] }
  return cached(`news:${names.join('|')}`, async () => {
    const url = new URL('https://newsapi.org/v2/everything')
    url.search = new URLSearchParams({
      q: names.map((n) => `"${shortName(n)}"`).join(' OR '),
      searchIn: 'title', language: 'en', sortBy: 'publishedAt', pageSize: '12',
    })
    const res = await fetch(url, { headers: { 'X-Api-Key': NEWS_KEY }, signal: AbortSignal.timeout(10_000) })
    const body = await res.json()
    if (body.status !== 'ok') throw new Error(`NewsAPI: ${body.message ?? res.status}`)
    return {
      source: 'newsapi',
      articles: body.articles
        .filter((a) => a.title && mostlyLatin(a.title)) // the API's language filter lets some through
        .map((a) => ({
          title: decode(a.title), source: a.source?.name, url: a.url,
          publishedAt: a.publishedAt, summary: a.description && decode(a.description),
        })),
    }
  })
}
