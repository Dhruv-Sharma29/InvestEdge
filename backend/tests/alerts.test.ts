import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import { call, pool, register } from './helpers.ts'
import { checkPortfolio, measure } from '../src/modules/alerts.ts'
import type { Analytics, Rule } from '../src/modules/alerts.ts'

const A: Analytics = {
  asOf: '2026-12-08', baseCurrency: 'USD', benchmarkLabel: 'S&P 500 (SPY)',
  holdings: [{ symbol: 'MSFT', price: 400, weight: 0.6 }, { symbol: 'JPM', price: 200, weight: 0.4 }],
  risk: { window: 20, drawdown: [{ date: 'x', v: 0 }, { date: 'y', v: -0.12 }], rollingVol: [{ date: 'y', v: 0.3 }] },
  benchmark: { performance: [{ portfolio: 0.02, benchmark: 0.07 }] },
}
const rule = (kind: Rule['kind'], threshold: number, symbol: string | null = null): Rule => ({ kind, threshold, symbol })

describe('measure', () => {
  test('price rules read the holding and compare strictly', () => {
    assert.deepEqual(measure(rule('price_above', 390, 'MSFT'), A), { value: 400, firing: true, message: 'MSFT at 400.00 USD, above 390.00 USD' })
    assert.equal(measure(rule('price_above', 400, 'MSFT'), A)!.firing, false)
    assert.equal(measure(rule('price_below', 250, 'JPM'), A)!.firing, true)
    assert.equal(measure(rule('price_below', 250, 'AAPL'), A), null, 'not held: nothing to measure')
  })
  test('drawdown is the depth below the running peak', () => {
    const m = measure(rule('drawdown', 0.1), A)!
    assert.equal(m.firing, true)
    assert.ok(Math.abs(m.value - 0.12) < 1e-12)
    assert.equal(measure(rule('drawdown', 0.15), A)!.firing, false)
  })
  test('volatility, concentration and the benchmark gap', () => {
    assert.equal(measure(rule('volatility', 0.25), A)!.message, '20-day volatility 30.0%, above 25.0%')
    assert.equal(measure(rule('concentration', 0.5), A)!.message, 'MSFT is 60.0% of the portfolio, above 50.0%')
    const gap = measure(rule('behind_benchmark', 0.03), A)!
    assert.equal(gap.firing, true)
    assert.equal(gap.message, '5.0 pts behind S&P 500 (SPY), more than 3.0 pts')
    assert.equal(measure(rule('behind_benchmark', 0.03), { ...A, benchmark: undefined }), null)
  })
})

describe('alerts API', () => {
  let alice = ''
  let bob = ''
  let pid = 0
  const url = (id = pid) => `/api/v1/portfolios/${id}/alerts`
  const events = async () => Number((await pool.query('SELECT count(*) FROM alert_events WHERE portfolio_id = $1', [pid])).rows[0].count)

  before(async () => {
    alice = await register('alice.alerts@example.com')
    bob = await register('bob.alerts@example.com')
    pid = (await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Alerts' } })).json.portfolio.id
    for (const body of [
      { type: 'DEPOSIT', date: '2026-01-02', amount: '20000' },
      { type: 'BUY', date: '2026-01-05', symbol: 'MSFT', quantity: '10', price: '400', fee: '1' },
      { type: 'BUY', date: '2026-01-05', symbol: 'JPM', quantity: '20', price: '200', fee: '1' },
    ]) assert.equal((await call('POST', `/api/v1/portfolios/${pid}/transactions`, { cookie: alice, body })).status, 201)
  })

  test('rejects bad rules field by field', async () => {
    const r = await call('POST', url(), { cookie: alice, body: { kind: 'moon', threshold: -1 } })
    assert.equal(r.status, 400)
    assert.ok(r.json.error.details.kind && r.json.error.details.threshold)
    const s = await call('POST', url(), { cookie: alice, body: { kind: 'price_above', threshold: 100, symbol: 'AAPL' } })
    assert.equal(s.json.error.details.symbol, 'Not in this portfolio')
    const f = await call('POST', url(), { cookie: alice, body: { kind: 'drawdown', threshold: 10 } })
    assert.match(f.json.error.details.threshold, /fraction/, 'percent rules take a fraction, not 10 for 10%')
  })

  test('a new rule is checked at once and logs one event when it already holds', async () => {
    const r = await call('POST', url(), { cookie: alice, body: { kind: 'concentration', threshold: 0.05 } })
    assert.equal(r.status, 201)
    assert.equal(r.json.rule.firing, true)
    assert.ok(r.json.rule.lastValue > 0.05)
    assert.equal(r.json.events.length, 1)
    assert.match(r.json.events[0].message, /of the portfolio, above 5\.0%$/)
    assert.equal((await call('POST', url(), { cookie: alice, body: { kind: 'concentration', threshold: 0.05 } })).status, 409)
  })

  test('fires when the condition starts to hold, not on every check, and re-arms when it clears', async () => {
    const quiet = (await call('POST', url(), { cookie: alice, body: { kind: 'price_below', threshold: 0.01, symbol: 'msft' } })).json.rule
    assert.equal(quiet.symbol, 'MSFT')
    assert.equal(quiet.firing, false)
    const before = await events()
    const setThreshold = (t: number) => pool.query('UPDATE alert_rules SET threshold = $2 WHERE id = $1', [quiet.id, t])

    await setThreshold(1e8) // price is now below it
    assert.equal(await checkPortfolio(pid), 1)
    assert.equal(await checkPortfolio(pid), 0, 'still holding: no second event')
    await setThreshold(0.01) // clears, re-arms
    assert.equal(await checkPortfolio(pid), 0)
    assert.equal((await call('GET', url(), { cookie: alice })).json.rules.find((x: { id: number }) => x.id === quiet.id).firing, false)
    await setThreshold(1e8)
    assert.equal((await call('POST', `${url()}/check`, { cookie: alice })).json.fired, 1)
    assert.equal(await events(), before + 2)
  })

  test('concurrent checks log a new firing once', async () => {
    const r = (await call('POST', url(), { cookie: alice, body: { kind: 'price_above', threshold: 1e8, symbol: 'JPM' } })).json.rule
    await pool.query('UPDATE alert_rules SET threshold = 0.01 WHERE id = $1', [r.id])
    const fired = await Promise.all([checkPortfolio(pid), checkPortfolio(pid), checkPortfolio(pid)])
    assert.equal(fired.reduce((a, b) => a + b, 0), 1)
  })

  test("another user's portfolio is a 404, and deleting a rule removes its history", async () => {
    assert.equal((await call('GET', url(), { cookie: bob })).status, 404)
    const { rules } = (await call('GET', url(), { cookie: alice })).json
    assert.equal((await call('DELETE', `${url()}/${rules[0].id}`, { cookie: bob })).status, 404)
    assert.equal((await call('DELETE', `${url()}/${rules[0].id}`, { cookie: alice })).status, 204)
    const after = (await call('GET', url(), { cookie: alice })).json
    assert.equal(after.rules.length, rules.length - 1)
    assert.ok(after.events.every((e: { ruleId: number }) => e.ruleId !== rules[0].id))
  })

  test('the account export includes alerts and their history', async () => {
    const exp = (await call('GET', '/api/v1/auth/me/export', { cookie: alice })).json
    const alerts = exp.portfolios.find((p: { name: string }) => p.name === 'Alerts').alerts
    assert.ok(alerts.length >= 2)
    assert.ok(alerts.some((a: { fired: unknown[] }) => a.fired.length > 0))
  })
})
