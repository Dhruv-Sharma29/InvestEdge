// Ask InvestEdge with Gemini's HTTP API stubbed: what is sent, the number check, limits and access.
// Runs in its own process, so the stub and env stay here.
import assert from 'node:assert/strict'
import { before, describe, mock, test } from 'node:test'
import { call, register } from './helpers.ts'

process.env.GEMINI_API_KEY = 'test-key'
process.env.ASK_CALLS_PER_MINUTE = '100'
process.env.ASK_RETRY_MS = '0'
const { checkNumbers } = await import('../src/ask.ts')

type Sent = { headers: Headers; body: { model: string; input: string; system_instruction: string; store: boolean } }
const sent: Sent[] = []
let reply: (facts: Record<string, any>) => { status?: number; body: unknown } = () => ({ body: { output_text: 'ok' } })
const realFetch = globalThis.fetch
mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.hostname !== 'generativelanguage.googleapis.com') return realFetch(input, init)
  const body = JSON.parse(String(init!.body))
  sent.push({ headers: new Headers(init!.headers), body })
  const facts = JSON.parse(body.input.slice('FACTS:\n'.length, body.input.indexOf('\n\nQUESTION:')))
  const r = reply(facts)
  return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
})

let alice = ''
let pid = 0
const ask = (question: unknown, cookie = alice, id = pid) => call('POST', `/api/v1/portfolios/${id}/ask`, { cookie, body: { question } })

before(async () => {
  alice = await register('alice.ask@example.com')
  pid = (await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Ask' } })).json.portfolio.id
  for (const body of [
    { type: 'DEPOSIT', date: '2026-01-02', amount: '10000' },
    { type: 'BUY', date: '2026-01-05', symbol: 'MSFT', quantity: '10', price: '400' },
    { type: 'BUY', date: '2026-01-05', symbol: 'JPM', quantity: '10', price: '200' },
  ]) assert.equal((await call('POST', `/api/v1/portfolios/${pid}/transactions`, { cookie: alice, body })).status, 201)
})

describe('number check', () => {
  const facts = { currency: 'USD', totals: { value: 65730.12, unrealizedGain: -512.4 }, risk: { annualVolatilityPct: 15.72, sharpe: 0.52 }, benchmark: { name: 'S&P 500 (SPY)' } }
  test('numbers that round from the facts pass, at the precision cited', () => {
    const r = checkNumbers('Worth $65,730.12 (about $65.7k), volatility 15.7%, Sharpe 0.52, a loss of $512 vs the S&P 500, as of Dec 7, 2026 (2026-12-07). You hold 3 positions.', facts)
    assert.deepEqual(r.unverified, [])
    assert.equal(r.cited, 6)
  })
  test('a number not in the facts is flagged, including a calculated one', () => {
    assert.deepEqual(checkNumbers('Volatility is 15.72%, so a typical year is $10,333 either way.', facts).unverified, ['10,333'])
    assert.deepEqual(checkNumbers('Sharpe 0.6', facts).unverified, ['0.6'])
  })
})

describe('ask', () => {
  test('sends one request with the facts of this portfolio only, and checks the answer', async () => {
    reply = (f) => ({ body: { output_text: `Your portfolio is worth ${f.totals.value} ${f.currency}. Its Sharpe ratio is ${f.risk.sharpe}.` } })
    sent.length = 0
    const r = await ask('How am I doing?')
    assert.equal(r.status, 200)
    assert.equal(sent.length, 1)
    const { headers, body } = sent[0]
    assert.equal(headers.get('x-goog-api-key'), 'test-key')
    assert.equal(body.model, 'gemini-3.5-flash-lite')
    assert.equal(body.store, false)
    assert.match(body.system_instruction, /never calculate new ones/)
    assert.ok(body.input.endsWith('QUESTION:\nHow am I doing?'))
    const facts = JSON.parse(body.input.slice(7, body.input.indexOf('\n\nQUESTION:')))
    assert.deepEqual(facts.holdings.map((h: { symbol: string }) => h.symbol).sort(), ['JPM', 'MSFT'])
    assert.ok(facts.lab.currentMix, 'lab results are in the facts')
    assert.deepEqual(r.json.check, { cited: 2, unverified: [] })
    assert.match(r.json.answer, /^Your portfolio is worth/)
  })

  test('an answer citing a number the engine never produced is flagged', async () => {
    reply = () => ({ body: { output_text: 'You will make 12.34% next year.' } })
    assert.deepEqual((await ask('Prediction?')).json.check.unverified, ['12.34%'])
  })

  test('the newer steps response format is read too', async () => {
    reply = () => ({ body: { steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'there' }] }] } })
    assert.equal((await ask('Hi')).json.answer, 'Hello there')
  })

  test('quota and errors: 429 becomes 503, other failures 502, and the minute limit holds', async () => {
    reply = () => ({ status: 429, body: { error: { message: 'Resource exhausted' } } })
    const q = await ask('Hi')
    assert.equal(q.status, 503)
    assert.match(q.json.error.message, /quota/)
    let tries = 0
    reply = () => (++tries === 1 ? { status: 503, body: { error: { message: 'high demand' } } } : { body: { output_text: 'Back.' } })
    sent.length = 0
    const retried = (await ask('Hi')).json
    assert.equal(retried.answer, 'Back.', 'one retry when overloaded')
    assert.deepEqual(sent.map((x) => x.body.model), ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'])
    assert.equal(retried.model, 'gemini-3.1-flash-lite')
    reply = () => ({ status: 503, body: { error: { message: 'high demand' } } })
    assert.match((await ask('Hi')).json.error.message, /busy/)
    reply = () => ({ status: 400, body: { error: { message: 'Bad model' } } })
    assert.equal((await ask('Hi')).status, 502)
    reply = () => ({ body: { output_text: 'ok' } })
    process.env.ASK_CALLS_PER_MINUTE = '1'
    assert.equal((await ask('Hi')).status, 503) // earlier calls this minute already used it up
    process.env.ASK_CALLS_PER_MINUTE = '100'
  })

  test('questions are validated; no key means 503 before any request', async () => {
    assert.equal((await ask('')).status, 400)
    assert.equal((await ask('x'.repeat(501))).status, 400)
    assert.equal((await ask(42)).status, 400)
    delete process.env.GEMINI_API_KEY
    sent.length = 0
    const r = await ask('Hi')
    assert.equal(r.status, 503)
    assert.match(r.json.error.message, /GEMINI_API_KEY/)
    assert.equal(sent.length, 0)
    process.env.GEMINI_API_KEY = 'test-key'
  })

  test("another user's portfolio is 404, signed out is 401, and the demo works without an account", async () => {
    const bob = await register('bob.ask@example.com')
    assert.equal((await ask('Hi', bob)).status, 404)
    assert.equal((await ask('Hi', '')).status, 401)
    reply = (f) => ({ body: { output_text: `${f.totals.positions} positions.` } })
    const d = await call('POST', '/api/v1/demo/ask', { body: { question: 'How many positions?' } })
    assert.equal(d.status, 200)
    const health = (await call('GET', '/api/v1/health')).json.ask
    assert.deepEqual(health, { provider: 'gemini', model: 'gemini-3.5-flash-lite' })
  })
})
