// Live market data with Twelve Data's HTTP API stubbed: caching, top-ups, the rate limit, stale
// fallback and unknown tickers. Runs in its own process, so the stub and env stay here.
import assert from 'node:assert/strict'
import { before, beforeEach, describe, mock, test } from 'node:test'
import { call, pool, register } from './helpers.ts'

process.env.TWELVEDATA_API_KEY = 'test-key' // the provider is chosen per call, so this switches to live
const BUDGET = '20' // requests a minute; this file makes more than the real plan's 8
process.env.MARKET_CALLS_PER_MINUTE = BUDGET
const { getCloses, lookupInstruments } = await import('../src/market.ts')

type Reply = { status?: string; message?: string; [k: string]: unknown }
const requests: URL[] = []
let reply: (url: URL) => Reply = () => ({ status: 'error', message: 'no stub' })
const realFetch = globalThis.fetch
mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.hostname !== 'api.twelvedata.com') return realFetch(input, init) // the test's own API calls
  requests.push(url)
  return new Response(JSON.stringify(reply(url)), { headers: { 'content-type': 'application/json' } })
})

const bars = (symbol: string, from: string, closes: number[]) => ({
  status: 'ok',
  meta: { symbol },
  // newest first, as the API sends them
  values: closes.map((c, i) => ({ datetime: new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10), close: String(c) })).reverse(),
})
const search = (...rows: [string, string, string][]) => ({
  status: 'ok',
  data: rows.map(([symbol, instrument_name, currency]) => ({ symbol, instrument_name, currency, exchange: 'NASDAQ', instrument_type: 'Common Stock', country: 'United States' })),
})

before(async () => { await pool.query('TRUNCATE price_series, price_bars, instruments') })
beforeEach(() => { requests.length = 0 })

describe('price cache', () => {
  test('fetches once, serves from Postgres, then tops up only the new bars', async () => {
    reply = (u) => bars(u.searchParams.get('symbol')!, u.searchParams.get('start_date')!, [10, 11, 12])
    const first = await getCloses(['ZTA'], '2026-01-01')
    assert.equal(first.source, 'twelvedata')
    assert.deepEqual(first.closes.map((c) => c.close), [10, 11, 12])
    assert.equal(requests.length, 1)
    assert.equal(requests[0].searchParams.get('start_date'), '2026-01-01')

    await getCloses(['ZTA'], '2026-01-01')
    assert.equal(requests.length, 1, 'served from the cache within 15 minutes')

    await pool.query("UPDATE price_series SET fetched_at = now() - interval '1 hour' WHERE symbol = 'ZTA'")
    reply = (u) => bars('ZTA', u.searchParams.get('start_date')!, [11, 12.5, 13])
    const later = await getCloses(['ZTA'], '2026-01-01')
    assert.equal(requests[1].searchParams.get('start_date'), '2026-01-02', 'from the last settled bar')
    assert.deepEqual(later.closes.map((c) => c.close), [10, 11, 12.5, 13], 'last bar updated, one added')
  })

  test('a split rescales the history, so the whole series is fetched again', async () => {
    reply = (u) => bars('ZTS', u.searchParams.get('start_date')!, [10, 11, 12])
    await getCloses(['ZTS'], '2026-01-01')
    await pool.query("UPDATE price_series SET fetched_at = now() - interval '1 hour' WHERE symbol = 'ZTS'")
    // 2-for-1: the provider now sends every close halved
    reply = (u) => u.searchParams.get('start_date') === '2026-01-02'
      ? bars('ZTS', '2026-01-02', [5.5, 6, 6.5])
      : bars('ZTS', '2026-01-01', [5, 5.5, 6, 6.5])
    requests.length = 0
    const r = await getCloses(['ZTS'], '2026-01-01')
    assert.deepEqual(requests.map((u) => u.searchParams.get('start_date')), ['2026-01-02', '2026-01-01'])
    assert.deepEqual(r.closes.map((c) => c.close), [5, 5.5, 6, 6.5], 'no old-scale bars left')
  })

  test('an earlier start date than cached fetches the older history', async () => {
    reply = (u) => bars('ZTA', u.searchParams.get('start_date')!, [9])
    await getCloses(['ZTA'], '2025-12-01')
    assert.equal(requests.length, 1)
    assert.equal(requests[0].searchParams.get('start_date'), '2025-12-01')
  })

  test('over the per-minute budget, a symbol with no cached prices is a 503 that says why', async () => {
    process.env.MARKET_CALLS_PER_MINUTE = '0'
    try {
      await assert.rejects(getCloses(['ZTB'], '2026-01-01'), (e: Error & { status: number }) =>
        e.status === 503 && /ZTB \(the data plan allows 0 price requests a minute/.test(e.message))
      assert.equal(requests.length, 0)
    } finally {
      process.env.MARKET_CALLS_PER_MINUTE = BUDGET
    }
  })

  test('a failed refresh falls back to cached prices with a warning; no cache is an error', async () => {
    await pool.query("UPDATE price_series SET fetched_at = now() - interval '1 hour' WHERE symbol = 'ZTA'")
    reply = () => ({ status: 'error', message: 'This symbol is available starting with the Grow plan' })
    const r = await getCloses(['ZTA'], '2026-01-01')
    assert.match(r.warning!, /Prices may be out of date for ZTA \(This symbol is available starting with the Grow plan\)/)
    assert.ok(r.closes.length > 0)
    await assert.rejects(getCloses(['ZTC'], '2026-01-01'), (e: Error & { status: number }) =>
      e.status === 502 && /No prices yet for ZTC \(This symbol is available/.test(e.message))
  })
})

describe('instruments', () => {
  test('exact match from search, cached; unknown tickers are null', async () => {
    reply = (u) => (u.pathname === '/symbol_search' && u.searchParams.get('symbol') === 'ZTD'
      ? search(['ZTDX', 'Not it', 'USD'], ['ZTD', 'Zeta Dynamics', 'EUR']) : search())
    const m = await lookupInstruments(['ZTD', 'NOPE'])
    assert.equal(m.get('ZTD')?.name, 'Zeta Dynamics')
    assert.equal(m.get('ZTD')?.currency, 'EUR')
    assert.equal(m.get('NOPE'), null)
    requests.length = 0
    await lookupInstruments(['ZTD'])
    assert.equal(requests.length, 0, 'second lookup comes from Postgres')
  })

  test('an unknown ticker is refused when saving or importing a transaction', async () => {
    reply = () => search()
    const cookie = await register('live.market@example.com')
    const p = (await call('POST', '/api/v1/portfolios', { cookie, body: { name: 'Live' } })).json.portfolio.id
    const r = await call('POST', `/api/v1/portfolios/${p}/transactions`, {
      cookie, body: { type: 'BUY', date: '2026-01-05', symbol: 'NOPE', quantity: '1', price: '1' },
    })
    assert.equal(r.status, 400)
    assert.match(r.json.error.details.symbol, /Unknown ticker/)
    const imp = await call('POST', `/api/v1/portfolios/${p}/transactions/import`, {
      cookie, body: { csv: 'date,type,symbol,quantity,price\n2026-01-05,BUY,NOPE,1,1\n' },
    })
    assert.match(imp.json.rows[0].errors.symbol, /Unknown ticker/)
  })

  test('search puts US listings first, since the free plan only prices those', async () => {
    reply = () => ({ status: 'ok', data: [
      { symbol: 'ZTE.T', instrument_name: 'Zeta Thai', currency: 'THB', country: 'Thailand' },
      { symbol: 'ZTE', instrument_name: 'Zeta US', currency: 'USD', country: 'United States' },
    ] })
    const { searchInstruments } = await import('../src/market.ts')
    assert.deepEqual((await searchInstruments('zte')).map((i) => i.symbol), ['ZTE', 'ZTE.T'])
  })

  test('a London stock quoted in pence is converted with the pound rate divided by 100', async () => {
    await pool.query("INSERT INTO instruments (symbol, name, currency) VALUES ('ZTL', 'Zeta London', 'GBp'), ('SPY', 'SPY', 'USD') ON CONFLICT (symbol) DO UPDATE SET currency = excluded.currency, updated_at = now()")
    reply = (u) => {
      const s = u.searchParams.get('symbol')!
      const from = u.searchParams.get('start_date')!
      return bars(s, from, Array(400).fill(s === 'ZTL' ? 250 : s === 'GBP/USD' ? 1.2 : 500)) // 250p = 2.50 GBP = 3.00 USD
    }
    const { analyze } = await import('../src/analytics.ts')
    const run = await analyze({ symbols: ['ZTL'], trades: ['2026-01-05,ZTL,BUY,10,250,0'], cash: [], baseCurrency: 'USD' })
    assert.equal(run.response.fx[0].pair, 'GBP/USD')
    const cost = (run.report.totals as { cost: number }).cost
    assert.ok(Math.abs(cost - 30) < 1e-9, `cost ${cost}`)
  })

  test('health reports the provider without calling it', async () => {
    const r = await call('GET', '/api/v1/health')
    assert.equal(r.json.market.provider, 'twelvedata')
    assert.ok(r.json.market.lastError?.message)
    assert.equal(requests.length, 0)
  })
})
