import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import { call, pool, register } from './helpers.ts'
import { rateOn } from '../src/analytics.ts'
import { demoCloses, demoFx } from '../src/market.ts'

let alice = ''
let bob = ''
let pid = 0
const tx = (id = pid) => `/api/v1/portfolios/${id}/transactions`

async function newPortfolio(cookie: string, name: string) {
  const r = await call('POST', '/api/v1/portfolios', { cookie, body: { name } })
  assert.equal(r.status, 201)
  return r.json.portfolio.id as number
}
const add = (body: Record<string, unknown>, id = pid, cookie = alice) => call('POST', tx(id), { cookie, body })

before(async () => {
  alice = await register('alice.tx@example.com')
  bob = await register('bob.tx@example.com')
  pid = await newPortfolio(alice, 'Main')
})

describe('transactions', () => {
  test('decimals are stored and returned exactly', async () => {
    const r = await add({ type: 'buy', date: '2026-01-05', symbol: 'aapl', quantity: '0.12345678', price: '199.990', fee: '1.5' })
    assert.equal(r.status, 201)
    assert.deepEqual(
      { type: r.json.transaction.type, symbol: r.json.transaction.symbol, quantity: r.json.transaction.quantity, price: r.json.transaction.price, fee: r.json.transaction.fee },
      { type: 'BUY', symbol: 'AAPL', quantity: '0.12345678', price: '199.99', fee: '1.5' },
    )
    const { rows } = await pool.query('SELECT quantity::text FROM transactions WHERE id = $1', [r.json.transaction.id])
    assert.equal(rows[0].quantity, '0.12345678')
  })

  test('each type needs exactly its own fields', async () => {
    const cases: [Record<string, unknown>, string[]][] = [
      [{ type: 'SELL', date: '2026-01-05', symbol: 'AAPL', quantity: '1' }, ['price']],
      [{ type: 'DEPOSIT', date: '2026-01-05', symbol: 'AAPL', amount: '100' }, ['symbol']],
      [{ type: 'DIVIDEND', date: '2026-01-05', amount: '5' }, ['symbol']],
      [{ type: 'BUY', date: '2026-02-30', symbol: 'AAPL', quantity: '1', price: '1' }, ['date']],
      [{ type: 'BUY', date: '2999-01-01', symbol: 'AAPL', quantity: '1', price: '1' }, ['date']],
      [{ type: 'BUY', date: '2026-01-05', symbol: 'AAPL', quantity: '0', price: '1e3' }, ['price', 'quantity']],
      [{ type: 'SWAP', date: '2026-01-05' }, ['type']],
    ]
    for (const [body, fields] of cases) {
      const r = await add(body)
      assert.equal(r.status, 400, JSON.stringify(body))
      assert.deepEqual(Object.keys(r.json.error.details).sort(), fields, JSON.stringify(body))
    }
  })

  test('a sell can never exceed the shares held at that date', async () => {
    const p = await newPortfolio(alice, 'Oversell')
    const buy = await add({ type: 'BUY', date: '2026-01-05', symbol: 'MSFT', quantity: '10', price: '400' }, p)
    const early = await add({ type: 'SELL', date: '2026-01-02', symbol: 'MSFT', quantity: '1', price: '400' }, p)
    assert.equal(early.status, 422, 'sold before it was bought')
    assert.match(early.json.error.message, /Selling 1 MSFT on 2026-01-02 exceeds the 0 held then/)
    assert.equal((await add({ type: 'SELL', date: '2026-01-06', symbol: 'MSFT', quantity: '11', price: '400' }, p)).status, 422)

    // Same-day buy and sell is fine; buys run first within a day.
    const sell = await add({ type: 'SELL', date: '2026-01-05', symbol: 'MSFT', quantity: '10', price: '410' }, p)
    assert.equal(sell.status, 201)

    // Now the buy is load-bearing: deleting it or moving it after the sell must fail, and change nothing.
    const buyId = buy.json.transaction.id
    assert.equal((await call('DELETE', `${tx(p)}/${buyId}`, { cookie: alice })).status, 422)
    const moved = await call('PUT', `${tx(p)}/${buyId}`, { cookie: alice, body: { type: 'BUY', date: '2026-01-07', symbol: 'MSFT', quantity: '10', price: '400' } })
    assert.equal(moved.status, 422)
    const list = await call('GET', tx(p), { cookie: alice })
    assert.equal(list.json.transactions.length, 2)
    assert.equal(list.json.transactions.find((t: { id: number }) => t.id === buyId).date, '2026-01-05')
  })

  test('a split restates earlier shares: the oversell check and the engine count post-split shares', async () => {
    const p = await newPortfolio(alice, 'Split')
    assert.equal((await add({ type: 'SPLIT', date: '2026-01-06', symbol: 'NVDA', quantity: '2', price: '1' }, p)).status, 400, 'a split has no price')
    await add({ type: 'BUY', date: '2026-01-05', symbol: 'NVDA', quantity: '10', price: '150', fee: '1' }, p)
    assert.equal((await add({ type: 'SPLIT', date: '2026-01-06', symbol: 'NVDA', quantity: '2' }, p)).status, 201)
    assert.equal((await add({ type: 'SELL', date: '2026-01-07', symbol: 'NVDA', quantity: '15', price: '80' }, p)).status, 201)
    const over = await add({ type: 'SELL', date: '2026-01-08', symbol: 'NVDA', quantity: '6', price: '80' }, p)
    assert.match(over.json.error.message, /Selling 6 NVDA on 2026-01-08 exceeds the 5 held then/)
    // A 1-for-10 reverse split later turns the 5 left into 0.5; selling 1 after it oversells.
    await add({ type: 'SPLIT', date: '2026-01-09', symbol: 'NVDA', quantity: '0.1' }, p)
    const rev = await add({ type: 'SELL', date: '2026-01-12', symbol: 'NVDA', quantity: '1', price: '800' }, p)
    assert.match(rev.json.error.message, /Selling 1 NVDA on 2026-01-12 exceeds the 0.5 held then/)

    const r = await call('GET', `/api/v1/portfolios/${p}/analytics`, { cookie: alice })
    assert.equal(r.status, 200)
    assert.equal(r.json.holdings[0].qty, 0.5)
    assert.equal(r.json.totals.realized, 15 * 80 - 15 * (1501 / 20))
    assert.ok(r.json.activity.some((a: { side: string; qty: number }) => a.side === 'SPLIT' && a.qty === 2))
  })

  test('edit and delete', async () => {
    const p = await newPortfolio(alice, 'Edits')
    const d = await add({ type: 'DEPOSIT', date: '2026-01-02', amount: '1000' }, p)
    const id = d.json.transaction.id
    const edited = await call('PUT', `${tx(p)}/${id}`, { cookie: alice, body: { type: 'DEPOSIT', date: '2026-01-03', amount: '1500.25', note: 'bonus' } })
    assert.equal(edited.status, 200)
    assert.equal(edited.json.transaction.amount, '1500.25')
    assert.equal((await call('DELETE', `${tx(p)}/${id}`, { cookie: alice })).status, 204)
    assert.equal((await call('DELETE', `${tx(p)}/${id}`, { cookie: alice })).status, 404)
  })

  test("other users can't read or change a portfolio's transactions", async () => {
    const mine = await add({ type: 'DEPOSIT', date: '2026-01-02', amount: '50' })
    const id = mine.json.transaction.id
    assert.equal((await call('GET', tx(), { cookie: bob })).status, 404)
    assert.equal((await add({ type: 'DEPOSIT', date: '2026-01-02', amount: '1' }, pid, bob)).status, 404)
    assert.equal((await call('DELETE', `${tx()}/${id}`, { cookie: bob })).status, 404)
    // Bob's own portfolio id with Alice's transaction id: still not found.
    const bobs = await newPortfolio(bob, 'Bob main')
    assert.equal((await call('DELETE', `${tx(bobs)}/${id}`, { cookie: bob })).status, 404)
    assert.equal((await call('GET', `/api/v1/portfolios/${pid}/analytics`, { cookie: bob })).status, 404)
    assert.equal((await call('GET', `${tx()}/export`, { cookie: bob })).status, 404)
    // A bad body on someone else's portfolio is still a 404, never a 400 that confirms it exists.
    assert.equal((await add({ type: 'SWAP' }, pid, bob)).status, 404)
    assert.equal((await call('POST', `${tx()}/import`, { cookie: bob, body: { csv: '' } })).status, 404)
  })

  test('deleting a portfolio deletes its transactions', async () => {
    const p = await newPortfolio(alice, 'Temp')
    await add({ type: 'DEPOSIT', date: '2026-01-02', amount: '10' }, p)
    assert.equal((await call('DELETE', `/api/v1/portfolios/${p}`, { cookie: alice })).status, 204)
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM transactions WHERE portfolio_id = $1', [p])
    assert.equal(rows[0].n, 0)
  })
})

describe('CSV import and export', () => {
  const CSV = [
    'Date,Type,Symbol,Quantity,Price,Fee,Amount,Note',
    '2026-01-02,DEPOSIT,,,,,20000,"first deposit, from savings"',
    '2026-01-05,BUY,NVDA,20,150,4.95,,',
    '2026-01-05,BUY,NVDA,20,150,4.95,,', // same as the row above
    '2026-01-06,BUY,NVDA,abc,150,,,',
    '2026-02-02,DIVIDEND,NVDA,,,,3.2,=HYPERLINK("x")',
  ].join('\n')

  test('preview reports ok, duplicate and error rows without saving', async () => {
    const p = await newPortfolio(alice, 'Import')
    const r = await call('POST', `${tx(p)}/import`, { cookie: alice, body: { csv: CSV } })
    assert.equal(r.status, 200)
    assert.deepEqual(r.json.summary, { total: 5, ok: 3, duplicates: 1, errors: 1 })
    assert.deepEqual(r.json.rows.map((x: { status: string }) => x.status), ['ok', 'ok', 'duplicate', 'error', 'ok'])
    assert.equal(r.json.rows[3].line, 5)
    assert.ok(r.json.rows[3].errors.quantity)
    assert.equal(r.json.rows[0].transaction.note, 'first deposit, from savings')
    assert.equal((await call('GET', tx(p), { cookie: alice })).json.transactions.length, 0)
  })

  test('commit is refused while rows have errors, then imports and skips duplicates', async () => {
    const p = await newPortfolio(alice, 'Import 2')
    assert.equal((await call('POST', `${tx(p)}/import`, { cookie: alice, body: { csv: CSV, commit: true } })).status, 400)
    const fixed = CSV.replace('2026-01-06,BUY,NVDA,abc,150,,,', '2026-01-06,BUY,NVDA,5,151,,,')
    const r = await call('POST', `${tx(p)}/import`, { cookie: alice, body: { csv: fixed, commit: true } })
    assert.equal(r.status, 201)
    assert.equal(r.json.inserted, 4)
    const again = await call('POST', `${tx(p)}/import`, { cookie: alice, body: { csv: fixed, commit: true } })
    assert.equal(again.json.inserted, 0)
    assert.equal(again.json.summary.duplicates, 5)
  })

  test('an import that would oversell is rolled back entirely', async () => {
    const p = await newPortfolio(alice, 'Import 3')
    const csv = 'date,type,symbol,quantity,price\n2026-01-05,BUY,JPM,5,200\n2026-01-06,SELL,JPM,6,210\n'
    const r = await call('POST', `${tx(p)}/import`, { cookie: alice, body: { csv, commit: true } })
    assert.equal(r.status, 422)
    assert.equal((await call('GET', tx(p), { cookie: alice })).json.transactions.length, 0)
  })

  test('unknown or missing columns are rejected up front', async () => {
    const r = await call('POST', `${tx()}/import`, { cookie: alice, body: { csv: 'when,what\n2026-01-01,BUY' } })
    assert.equal(r.status, 400)
    assert.match(r.json.error.details.csv, /Missing column date, type/)
  })

  test('malformed CSV is rejected: open quote, repeated column, extra cells', async () => {
    const imp = (csv: string) => call('POST', `${tx()}/import`, { cookie: alice, body: { csv } })
    const open = await imp('date,type,amount,note\n2026-01-02,DEPOSIT,10,"never closed\n')
    assert.equal(open.status, 400)
    assert.match(open.json.error.details.csv, /never closed/)
    const twice = await imp('date,type,amount,amount\n2026-01-02,DEPOSIT,10,20\n')
    assert.equal(twice.status, 400)
    assert.match(twice.json.error.details.csv, /Repeated column amount/)
    const extra = await imp('date,type,amount\n2026-01-02,DEPOSIT,10,oops\n')
    assert.equal(extra.status, 200)
    assert.deepEqual(extra.json.rows[0].errors, { row: 'Has 4 cells but the header has 3' })
  })

  test('two commits of the same file at once import it only once', async () => {
    const p = await newPortfolio(alice, 'Race')
    const csv = 'date,type,amount\n2026-01-02,DEPOSIT,10\n2026-01-03,DEPOSIT,20\n2026-01-04,DEPOSIT,30\n'
    const both = await Promise.all([1, 2].map(() => call('POST', `${tx(p)}/import`, { cookie: alice, body: { csv, commit: true } })))
    assert.deepEqual(both.map((r) => r.status), [201, 201])
    assert.equal(both[0].json.inserted + both[1].json.inserted, 3)
    assert.equal((await call('GET', tx(p), { cookie: alice })).json.transactions.length, 3)
  })

  test('commit must be exactly true; anything else previews', async () => {
    const p = await newPortfolio(alice, 'Truthy')
    const r = await call('POST', `${tx(p)}/import`, { cookie: alice, body: { csv: 'date,type,amount\n2026-01-02,DEPOSIT,10\n', commit: 'false' } })
    assert.equal(r.status, 200)
    assert.equal((await call('GET', tx(p), { cookie: alice })).json.transactions.length, 0)
  })

  test('the first sell that oversells is the one reported', async () => {
    const p = await newPortfolio(alice, 'Tie')
    const csv = 'date,type,symbol,quantity,price\n2026-01-05,BUY,JPM,5,200\n2026-01-06,SELL,JPM,6,210\n2026-01-06,SELL,JPM,1,210\n'
    const r = await call('POST', `${tx(p)}/import`, { cookie: alice, body: { csv, commit: true } })
    assert.equal(r.status, 422)
    assert.match(r.json.error.message, /Selling 6 JPM on 2026-01-06 exceeds the 5 held then/)
  })

  test('export is a CSV attachment that imports back unchanged, with formulas defused', async () => {
    const src = await newPortfolio(alice, 'Export')
    const fixed = CSV.replace('2026-01-06,BUY,NVDA,abc,150,,,', '2026-01-06,BUY,NVDA,5,151,,,')
    await call('POST', `${tx(src)}/import`, { cookie: alice, body: { csv: fixed, commit: true } })

    const r = await call('GET', `${tx(src)}/export`, { cookie: alice })
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type')!, /^text\/csv/)
    assert.match(r.headers.get('content-disposition')!, /^attachment; filename="?portfolio-\d+-transactions\.csv"?$/)
    assert.ok(r.text.startsWith('date,type,symbol,quantity,price,fee,amount,note\r\n'))
    assert.ok(r.text.includes('"first deposit, from savings"'))
    assert.ok(r.text.includes(`"'=HYPERLINK(""x"")"`), 'formula cell is prefixed with an apostrophe')

    const dst = await newPortfolio(alice, 'Round trip')
    const back = await call('POST', `${tx(dst)}/import`, { cookie: alice, body: { csv: r.text, commit: true } })
    assert.equal(back.json.inserted, 4)
    const strip = (list: Record<string, unknown>[]) => list.map(({ id: _id, note: _note, ...rest }) => rest)
    assert.deepEqual(
      strip((await call('GET', tx(dst), { cookie: alice })).json.transactions),
      strip((await call('GET', tx(src), { cookie: alice })).json.transactions),
    )
  })
})

describe('portfolio analytics', () => {
  test('an empty portfolio says so', async () => {
    const p = await newPortfolio(alice, 'Empty')
    assert.deepEqual((await call('GET', `/api/v1/portfolios/${p}/analytics`, { cookie: alice })).json, { empty: true })
  })

  test('cash, fees and dividends flow through the engine', async () => {
    const p = await newPortfolio(alice, 'Analytics')
    await add({ type: 'DEPOSIT', date: '2026-01-02', amount: '10000' }, p)
    await add({ type: 'BUY', date: '2026-01-05', symbol: 'AAPL', quantity: '10', price: '200', fee: '1' }, p)
    await add({ type: 'DIVIDEND', date: '2026-02-02', symbol: 'AAPL', amount: '5' }, p)
    const r = await call('GET', `/api/v1/portfolios/${p}/analytics`, { cookie: alice })
    assert.equal(r.status, 200)
    const t = r.json.totals
    assert.equal(t.cash, 10000 - 2001 + 5)
    assert.equal(t.fees, 1)
    assert.equal(t.dividends, 5)
    assert.equal(t.netContributions, 10000)
    assert.equal(t.autoFunded, 0)
    assert.equal(t.cost, 2001)
    assert.equal(r.json.holdings[0].symbol, 'AAPL')
    assert.equal(r.json.source, 'demo')
  })
})

describe('currencies and market data', () => {
  test('a rupee portfolio holding a dollar stock is converted at each day\'s rate', async () => {
    const p = (await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Rupees', baseCurrency: 'INR' } })).json.portfolio.id
    await add({ type: 'DEPOSIT', date: '2026-01-02', amount: '100000' }, p) // rupees
    await add({ type: 'BUY', date: '2026-01-05', symbol: 'AAPL', quantity: '2', price: '200', fee: '1' }, p) // dollars
    await add({ type: 'DIVIDEND', date: '2026-02-02', symbol: 'AAPL', amount: '3' }, p) // dollars
    const r = await call('GET', `/api/v1/portfolios/${p}/analytics`, { cookie: alice })
    assert.equal(r.status, 200)
    const fx = demoFx('USD/INR')
    const close = (v: number, want: number) => assert.ok(Math.abs(v / want - 1) < 1e-8, `${v} vs ${want}`)
    assert.equal(r.json.baseCurrency, 'INR')
    assert.equal(r.json.fx[0].pair, 'USD/INR')
    close(r.json.totals.cost, 401 * rateOn(fx, '2026-01-05'))
    close(r.json.totals.dividends, 3 * rateOn(fx, '2026-02-02'))
    close(r.json.totals.cash, 100000 - 401 * rateOn(fx, '2026-01-05') + 3 * rateOn(fx, '2026-02-02'))
    assert.equal(r.json.totals.netContributions, 100000, 'deposits are already in rupees')
    // The latest price is the dollar close times the latest rate (the demo's last bar wiggles, so 1%).
    const usd = demoCloses(['AAPL']).at(-1)!.close
    assert.ok(Math.abs(r.json.holdings[0].price / r.json.fx[0].rate / usd - 1) < 0.01)
    assert.equal(r.json.fx[0].rate, rateOn(fx, r.json.asOf), 'the rate shown is the one that valued the holdings')
  })

  test('only supported base currencies are accepted', async () => {
    const r = await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Odd', baseCurrency: 'XYZ' } })
    assert.equal(r.status, 400)
    assert.match(r.json.error.details.baseCurrency, /USD, INR/)
  })

  test('instrument search needs an account and a query', async () => {
    assert.equal((await call('GET', '/api/v1/market/search?q=app')).status, 401)
    assert.equal((await call('GET', '/api/v1/market/search', { cookie: alice })).status, 400)
    const r = await call('GET', '/api/v1/market/search?q=app', { cookie: alice })
    assert.equal(r.json.results[0].symbol, 'AAPL')
  })

  test('portfolio news is owner-only; without a NewsAPI key it is empty, not invented', async () => {
    assert.deepEqual((await call('GET', `/api/v1/portfolios/${pid}/news`, { cookie: alice })).json, { source: 'demo', articles: [] })
    assert.equal((await call('GET', `/api/v1/portfolios/${pid}/news`, { cookie: bob })).status, 404)
  })

  test('the transaction list says which currency each symbol trades in', async () => {
    const r = await call('GET', tx(), { cookie: alice })
    assert.equal(r.json.currencies.AAPL, 'USD')
  })
})
