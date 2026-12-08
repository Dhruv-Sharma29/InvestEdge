// Security checks across the whole API: sessions on every private route, ownership on every
// portfolio route, rate limits, error hygiene, and account export and deletion.
import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import { call, pool, PASSWORD, register } from './helpers.ts'

let alice = ''
let bob = ''
let pid = 0 // alice's
let bobPid = 0
let txId = 0 // alice's
let sid = 0 // alice's snapshot

before(async () => {
  alice = await register('alice.sec@example.com')
  bob = await register('bob.sec@example.com')
  pid = (await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Main' } })).json.portfolio.id
  bobPid = (await call('POST', '/api/v1/portfolios', { cookie: bob, body: { name: 'Main' } })).json.portfolio.id
  for (const body of [
    { type: 'DEPOSIT', date: '2026-01-02', amount: '10000' },
    { type: 'BUY', date: '2026-01-05', symbol: 'MSFT', quantity: '10', price: '400', note: 'first' },
  ]) {
    const r = await call('POST', `/api/v1/portfolios/${pid}/transactions`, { cookie: alice, body })
    assert.equal(r.status, 201)
    txId = r.json.transaction.id
  }
  const s = await call('POST', `/api/v1/portfolios/${pid}/snapshots`, { cookie: alice, body: { note: 'start' } })
  assert.equal(s.status, 201)
  sid = s.json.snapshot.id
})

// Every route that needs an account, with a body that would pass validation.
const tx = { type: 'DEPOSIT', date: '2026-02-01', amount: '5' }
const portfolioRoutes = (id: number): [string, string, unknown?][] => [
  ['GET', `/portfolios/${id}`],
  ['PATCH', `/portfolios/${id}`, { name: 'Taken' }],
  ['DELETE', `/portfolios/${id}`],
  ['GET', `/portfolios/${id}/transactions`],
  ['POST', `/portfolios/${id}/transactions`, tx],
  ['PUT', `/portfolios/${id}/transactions/${txId}`, tx],
  ['DELETE', `/portfolios/${id}/transactions/${txId}`],
  ['POST', `/portfolios/${id}/transactions/import`, { csv: 'date,type,amount\n2026-02-01,DEPOSIT,5', commit: true }],
  ['GET', `/portfolios/${id}/transactions/export`],
  ['GET', `/portfolios/${id}/analytics`],
  ['POST', `/portfolios/${id}/lab`, {}],
  ['POST', `/portfolios/${id}/ask`, { question: 'Hi' }],
  ['GET', `/portfolios/${id}/news`],
  ['GET', `/portfolios/${id}/snapshots`],
  ['POST', `/portfolios/${id}/snapshots`, {}],
  ['GET', `/portfolios/${id}/snapshots/${sid}`],
  ['GET', `/portfolios/${id}/snapshots/${sid}/input`],
  ['POST', `/portfolios/${id}/snapshots/${sid}/verify`, {}],
  ['DELETE', `/portfolios/${id}/snapshots/${sid}`],
]

describe('access control', () => {
  test('every private route answers 401 without a session, or with a forged one', async () => {
    const routes: [string, string, unknown?][] = [
      ['GET', '/auth/me'], ['GET', '/auth/me/export'], ['DELETE', '/auth/me', { password: PASSWORD }],
      ['GET', '/portfolios'], ['POST', '/portfolios', { name: 'X' }], ['GET', '/market/search?q=MSFT'],
      ...portfolioRoutes(pid),
    ]
    for (const [method, path, body] of routes) {
      assert.equal((await call(method, `/api/v1${path}`, { body })).status, 401, `${method} ${path}`)
      assert.equal((await call(method, `/api/v1${path}`, { body, cookie: 'ie_session=forged' })).status, 401, `${method} ${path} forged`)
    }
  })

  test("another user gets 404 on every route of someone else's portfolio, and changes nothing", async () => {
    const before = await pool.query('SELECT (SELECT count(*) FROM transactions)::int AS t, (SELECT count(*) FROM analytics_snapshots)::int AS s')
    for (const [method, path, body] of portfolioRoutes(pid)) {
      assert.equal((await call(method, `/api/v1${path}`, { body, cookie: bob })).status, 404, `${method} ${path}`)
    }
    const after = await pool.query('SELECT (SELECT count(*) FROM transactions)::int AS t, (SELECT count(*) FROM analytics_snapshots)::int AS s')
    assert.deepEqual(after.rows, before.rows)
    assert.equal((await call('GET', `/api/v1/portfolios/${pid}`, { cookie: alice })).json.portfolio.name, 'Main')
  })

  test("a child id from another user's portfolio is 404 under one's own portfolio", async () => {
    assert.equal((await call('PUT', `/api/v1/portfolios/${bobPid}/transactions/${txId}`, { cookie: bob, body: tx })).status, 404)
    assert.equal((await call('DELETE', `/api/v1/portfolios/${bobPid}/transactions/${txId}`, { cookie: bob })).status, 404)
    assert.equal((await call('GET', `/api/v1/portfolios/${bobPid}/snapshots/${sid}`, { cookie: bob })).status, 404)
    assert.equal((await call('DELETE', `/api/v1/portfolios/${bobPid}/snapshots/${sid}`, { cookie: bob })).status, 404)
  })
})

describe('input and errors', () => {
  test('SQL in input is stored as text', async () => {
    const name = "x'); DROP TABLE users; --"
    const r = await call('POST', '/api/v1/portfolios', { cookie: bob, body: { name } })
    assert.equal(r.status, 201)
    assert.equal(r.json.portfolio.name, name)
    assert.equal((await call('POST', '/api/v1/auth/login', { body: { email: "' OR '1'='1", password: "' OR '1'='1" } })).status, 400)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n > 0, true)
  })

  test('a body over 1 MB is 413, and error bodies never carry a stack trace', async () => {
    const r = await call('POST', '/api/v1/portfolios', { cookie: bob, body: { name: 'x'.repeat(1_100_000) } })
    assert.equal(r.status, 413)
    for (const res of [r, await call('POST', '/api/v1/auth/login', { body: undefined, headers: { 'content-type': 'application/json' } })]) {
      assert.doesNotMatch(res.text, /node_modules|at \w+ \(|\.ts:\d+/)
    }
  })

  test('responses carry a request id and no framework banner', async () => {
    const r = await call('GET', '/api/v1/health')
    assert.equal(r.headers.get('x-powered-by'), null)
    assert.match(r.headers.get('x-request-id') ?? '', /^[\da-f-]{36}$/)
  })

  test('cross-origin deletes are blocked like other writes', async () => {
    const r = await call('DELETE', '/api/v1/auth/me', { cookie: bob, body: { password: PASSWORD }, headers: { origin: 'https://evil.example' } })
    assert.equal(r.status, 403)
    assert.equal((await call('GET', '/api/v1/auth/me', { cookie: bob })).status, 200)
  })
})

describe('rate limits', () => {
  const from = (ip: string) => ({ 'x-forwarded-for': ip })

  test('sign-up: 10 an hour per address, with Retry-After', async () => {
    for (let i = 0; i < 10; i++) {
      // Invalid bodies count too, so this creates no accounts.
      assert.equal((await call('POST', '/api/v1/auth/register', { body: {}, headers: from('192.0.2.10') })).status, 400)
    }
    const r = await call('POST', '/api/v1/auth/register', { body: {}, headers: from('192.0.2.10') })
    assert.equal(r.status, 429)
    assert.ok(Number(r.headers.get('retry-after')) > 3000)
    assert.equal((await call('POST', '/api/v1/auth/register', { body: {}, headers: from('192.0.2.11') })).status, 400)
  })

  test('public demo lab: 20 a minute per address', async () => {
    for (let i = 0; i < 20; i++) {
      assert.equal((await call('POST', '/api/v1/demo/lab', { body: { paths: 1 }, headers: from('192.0.2.20') })).status, 400)
    }
    assert.equal((await call('POST', '/api/v1/demo/lab', { body: { paths: 1 }, headers: from('192.0.2.20') })).status, 429)
    assert.equal((await call('POST', '/api/v1/demo/lab', { body: { paths: 1 }, headers: from('192.0.2.21') })).status, 400)
  })

  test('public Ask InvestEdge: 2 a minute per address', async () => {
    for (let i = 0; i < 2; i++) {
      assert.notEqual((await call('POST', '/api/v1/demo/ask', { body: {}, headers: from('192.0.2.30') })).status, 429)
    }
    assert.equal((await call('POST', '/api/v1/demo/ask', { body: {}, headers: from('192.0.2.30') })).status, 429)
  })

  test('signed-in lab: 30 a minute per account, across portfolios and addresses', async () => {
    for (let i = 0; i < 30; i++) {
      assert.equal((await call('POST', `/api/v1/portfolios/${bobPid}/lab`, { cookie: bob, body: { paths: 1 }, headers: from(`192.0.2.${40 + (i % 5)}`) })).status, 400)
    }
    assert.equal((await call('POST', `/api/v1/portfolios/${bobPid}/lab`, { cookie: bob, body: { paths: 1 } })).status, 429)
    assert.equal((await call('POST', `/api/v1/portfolios/${pid}/lab`, { cookie: alice, body: { paths: 1 } })).status, 400, 'another account is not limited')
  })
})

describe('account', () => {
  test('export holds every portfolio, transaction and snapshot of this account only', async () => {
    const r = await call('GET', '/api/v1/auth/me/export', { cookie: alice })
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-disposition') ?? '', /attachment; filename="?investedge-export.json/)
    const { user, portfolios } = r.json
    assert.equal(user.email, 'alice.sec@example.com')
    assert.deepEqual(portfolios.map((p: { name: string }) => p.name), ['Main'])
    const [p] = portfolios
    assert.equal(p.transactions.length, 2)
    assert.deepEqual(p.transactions[1], { type: 'BUY', date: '2026-01-05', symbol: 'MSFT', quantity: '10', price: '400', amount: null, fee: '0', note: 'first' })
    assert.equal(p.snapshots.length, 1)
    assert.equal(p.snapshots[0].note, 'start')
    assert.ok(p.snapshots[0].report.totals)
    assert.doesNotMatch(r.text, /password|scrypt|token/i)
    assert.ok(!r.text.includes('bob.sec'))
  })

  test('deletion needs the right password, then removes everything and ends the session', async () => {
    const eve = await register('eve.sec@example.com')
    const id = (await call('POST', '/api/v1/portfolios', { cookie: eve, body: { name: 'Gone' } })).json.portfolio.id
    await call('POST', `/api/v1/portfolios/${id}/transactions`, { cookie: eve, body: tx })
    await call('POST', `/api/v1/portfolios/${id}/snapshots`, { cookie: eve, body: {} })
    const second = (await call('POST', '/api/v1/auth/login', { body: { email: 'eve.sec@example.com', password: PASSWORD } })).cookie

    const wrong = await call('DELETE', '/api/v1/auth/me', { cookie: eve, body: { password: 'not my password' } })
    assert.equal(wrong.status, 400)
    assert.equal(wrong.json.error.details.password, 'Incorrect password')
    assert.equal((await call('DELETE', '/api/v1/auth/me', { cookie: eve, body: {} })).status, 400)

    const ok = await call('DELETE', '/api/v1/auth/me', { cookie: eve, body: { password: PASSWORD } })
    assert.equal(ok.status, 204)
    assert.match(ok.setCookie, /ie_session=;.*Expires=Thu, 01 Jan 1970/)
    for (const c of [eve, second]) assert.equal((await call('GET', '/api/v1/auth/me', { cookie: c })).status, 401)
    const left = await pool.query(
      `SELECT (SELECT count(*) FROM users WHERE email = 'eve.sec@example.com')::int AS users,
              (SELECT count(*) FROM portfolios WHERE id = $1)::int AS portfolios,
              (SELECT count(*) FROM transactions WHERE portfolio_id = $1)::int AS transactions,
              (SELECT count(*) FROM analytics_snapshots WHERE portfolio_id = $1)::int AS snapshots`, [id])
    assert.deepEqual(left.rows[0], { users: 0, portfolios: 0, transactions: 0, snapshots: 0 })
    assert.equal((await call('POST', '/api/v1/auth/login', { body: { email: 'eve.sec@example.com', password: PASSWORD } })).status, 401)
    assert.equal((await call('GET', `/api/v1/portfolios/${pid}`, { cookie: alice })).status, 200, 'other accounts are untouched')
  })
})

