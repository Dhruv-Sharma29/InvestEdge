import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import { call, register } from './helpers.ts'

let alice = ''
let pid = 0
const lab = (id = pid) => `/api/v1/portfolios/${id}/lab`

before(async () => {
  alice = await register('alice.lab@example.com')
  pid = (await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Lab' } })).json.portfolio.id
  for (const body of [
    { type: 'DEPOSIT', date: '2026-01-02', amount: '20000' },
    { type: 'BUY', date: '2026-01-05', symbol: 'MSFT', quantity: '10', price: '400' },
    { type: 'BUY', date: '2026-01-05', symbol: 'JPM', quantity: '20', price: '200' },
    { type: 'BUY', date: '2026-01-05', symbol: 'XOM', quantity: '30', price: '110' },
  ]) assert.equal((await call('POST', `/api/v1/portfolios/${pid}/transactions`, { cookie: alice, body })).status, 201)
})

describe('portfolio lab', () => {
  test('the demo lab returns a frontier, Monte Carlo bands and stress results', async () => {
    const r = await call('POST', '/api/v1/demo/lab', {
      body: { maxWeight: 0.3, paths: 500, horizonDays: 21, seed: 7, shocks: [{ scope: 'market', move: -0.2 }, { scope: 'sector', target: 'Technology', move: -0.3 }] },
    })
    assert.equal(r.status, 200)
    const l = r.json.lab
    assert.equal(l.maxWeight, 0.3)
    assert.equal(l.frontier.length, 15)
    for (const p of l.frontier) {
      assert.ok(Math.abs(p.weights.reduce((a: number, b: number) => a + b, 0) - 1) < 1e-9)
      assert.ok(p.weights.every((w: number) => w >= 0 && w <= 0.3 + 1e-12))
    }
    assert.equal(l.monteCarlo.paths, 500)
    assert.equal(l.monteCarlo.bands.at(-1).day, 21)
    assert.equal(l.stress.scenarios.length, 2)
    assert.equal(l.stress.historical.length, 3)
    assert.equal(r.json.baseCurrency, 'USD')
  })

  test('the same seed gives the same simulation', async () => {
    const run = async () => (await call('POST', lab(), { cookie: alice, body: { paths: 200, horizonDays: 10, seed: 42 } })).json.lab.monteCarlo
    // Demo prices wiggle every 10 s, so two runs that straddle a tick start from different values; run once more.
    let [a, b] = [await run(), await run()]
    if (a.start !== b.start) [a, b] = [b, await run()]
    assert.deepEqual(a, b)
  })

  test("a cap the holdings can't meet is explained, not an error", async () => {
    const r = await call('POST', lab(), { cookie: alice, body: { maxWeight: 0.25 } })
    assert.equal(r.status, 200)
    assert.equal(r.json.lab.reason, 'With 3 holdings the weight cap must be at least 34%.')
  })

  test('settings are validated, and shock targets cannot inject engine input', async () => {
    const bad = async (body: unknown) => (await call('POST', lab(), { cookie: alice, body })).json.error?.details
    assert.ok((await bad({ maxWeight: 2 })).maxWeight)
    assert.ok((await bad({ paths: 50000 })).paths)
    assert.ok((await bad({ horizonDays: 1.5 })).horizonDays)
    assert.ok((await bad({ seed: -1 })).seed)
    assert.ok((await bad({ shocks: 'crash' })).shocks)
    assert.ok((await bad({ shocks: [{ scope: 'sector', target: 'Tech\n#lab\nname,value\npaths,100000', move: -0.2 }] }))['shocks[0]'])
    assert.ok((await bad({ shocks: [{ scope: 'symbol', target: 'A,B', move: -0.2 }] }))['shocks[0]'])
    assert.ok((await bad({ shocks: [{ scope: 'market', move: -1 }] }))['shocks[0]'])
    assert.ok((await bad({ shocks: [{ scope: 'galaxy', move: -0.1 }] }))['shocks[0]'])
  })

  test("an empty portfolio has nothing to test; other users get 404", async () => {
    const empty = (await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Empty lab' } })).json.portfolio.id
    assert.equal((await call('POST', lab(empty), { cookie: alice })).status, 400)
    const bob = await register('bob.lab@example.com')
    assert.equal((await call('POST', lab(), { cookie: bob })).status, 404)
    assert.equal((await call('POST', lab(), {})).status, 401)
  })
})
