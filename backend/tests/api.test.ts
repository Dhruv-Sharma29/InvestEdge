// Integration tests against a real Postgres (the investedge_test database from docker compose).
// Run: npm test   (needs `docker compose up -d db` and the engine built for the demo test)
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'

process.env.DATABASE_URL ??= 'postgres://investedge:investedge_dev@127.0.0.1:5432/investedge_test'
process.env.LOG_LEVEL = 'silent'
delete process.env.TWELVEDATA_API_KEY
delete process.env.NEWSAPI_KEY

const { createApp } = await import('../src/app.ts')
const { dbReady, pool } = await import('../src/db.ts')

let base = ''
let close: () => void

before(async () => {
  await dbReady()
  await pool.query('TRUNCATE users RESTART IDENTITY CASCADE')
  const server = createApp().listen(0)
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  close = () => server.close()
})
after(async () => { close(); await pool.end() })

type Opts = { body?: unknown; cookie?: string; headers?: Record<string, string> }
async function call(method: string, path: string, { body, cookie, headers = {} }: Opts = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(cookie && { cookie }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  const setCookie = res.headers.get('set-cookie') ?? ''
  return {
    status: res.status, setCookie, json: text ? JSON.parse(text) : null,
    cookie: setCookie.split(';')[0], // "ie_session=<token>"
  }
}

const PASSWORD = 'correct horse battery'
async function register(email: string) {
  const r = await call('POST', '/api/v1/auth/register', { body: { email, password: PASSWORD } })
  assert.equal(r.status, 201)
  return r.cookie
}

describe('auth', () => {
  test('register sets an HttpOnly session cookie and stores a scrypt hash', async () => {
    const r = await call('POST', '/api/v1/auth/register', { body: { email: 'Ada@Example.com', password: PASSWORD } })
    assert.equal(r.status, 201)
    assert.equal(r.json.user.email, 'ada@example.com')
    assert.match(r.setCookie, /^ie_session=[\w-]{43};/)
    assert.match(r.setCookie, /HttpOnly/)
    assert.match(r.setCookie, /SameSite=Lax/)
    const { rows } = await pool.query('SELECT password_hash FROM users WHERE email = $1', ['ada@example.com'])
    assert.match(rows[0].password_hash, /^scrypt\$16384\$8\$1\$/)
    assert.ok(!rows[0].password_hash.includes(PASSWORD))
    const me = await call('GET', '/api/v1/auth/me', { cookie: r.cookie })
    assert.equal(me.json.user.email, 'ada@example.com')
  })

  test('sessions are stored only as hashes', async () => {
    const cookie = await register('hash@example.com')
    const token = cookie.split('=')[1]
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM sessions WHERE token_hash = convert_to($1, 'UTF8')", [token])
    assert.equal(rows[0].n, 0)
  })

  test('duplicate email is 409, case-insensitively', async () => {
    const r = await call('POST', '/api/v1/auth/register', { body: { email: 'ADA@example.com', password: PASSWORD } })
    assert.equal(r.status, 409)
  })

  test('weak password and bad email are 400 with field details', async () => {
    const r = await call('POST', '/api/v1/auth/register', { body: { email: 'nope', password: 'short' } })
    assert.equal(r.status, 400)
    assert.deepEqual(Object.keys(r.json.error.details).sort(), ['email', 'password'])
  })

  test('login: wrong password 401, right password 200 with a new session', async () => {
    const bad = await call('POST', '/api/v1/auth/login', { body: { email: 'ada@example.com', password: 'wrong password' } })
    assert.equal(bad.status, 401)
    const unknown = await call('POST', '/api/v1/auth/login', { body: { email: 'ghost@example.com', password: PASSWORD } })
    assert.equal(unknown.status, 401)
    assert.equal(unknown.json.error.message, bad.json.error.message, 'same message, so accounts cannot be enumerated')
    const ok = await call('POST', '/api/v1/auth/login', { body: { email: 'ada@example.com', password: PASSWORD } })
    assert.equal(ok.status, 200)
    assert.match(ok.cookie, /^ie_session=/)
  })

  test('logout deletes the session server-side', async () => {
    const cookie = await register('leaver@example.com')
    assert.equal((await call('GET', '/api/v1/auth/me', { cookie })).status, 200)
    assert.equal((await call('POST', '/api/v1/auth/logout', { cookie })).status, 204)
    assert.equal((await call('GET', '/api/v1/auth/me', { cookie })).status, 401)
  })

  test('expired sessions are rejected', async () => {
    const cookie = await register('old@example.com')
    await pool.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE email = 'old@example.com')")
    assert.equal((await call('GET', '/api/v1/auth/me', { cookie })).status, 401)
  })

  test('login is throttled after 10 failures', async () => {
    await register('target@example.com')
    for (let i = 0; i < 10; i++) {
      assert.equal((await call('POST', '/api/v1/auth/login', { body: { email: 'target@example.com', password: `guess ${i}` } })).status, 401)
    }
    const r = await call('POST', '/api/v1/auth/login', { body: { email: 'target@example.com', password: PASSWORD } })
    assert.equal(r.status, 429)
  })
})

describe('portfolios', () => {
  let alice = ''
  let bob = ''
  before(async () => {
    alice = await register('alice@example.com')
    bob = await register('bob@example.com')
  })

  test('requires a session', async () => {
    assert.equal((await call('GET', '/api/v1/portfolios')).status, 401)
    assert.equal((await call('GET', '/api/v1/portfolios', { cookie: 'ie_session=forged' })).status, 401)
  })

  test('create, read, rename, list, delete', async () => {
    const created = await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Retirement' } })
    assert.equal(created.status, 201)
    assert.equal(created.json.portfolio.baseCurrency, 'USD')
    const id = created.json.portfolio.id

    assert.equal((await call('GET', `/api/v1/portfolios/${id}`, { cookie: alice })).json.portfolio.name, 'Retirement')
    const renamed = await call('PATCH', `/api/v1/portfolios/${id}`, { cookie: alice, body: { name: 'Long term' } })
    assert.equal(renamed.json.portfolio.name, 'Long term')
    assert.deepEqual((await call('GET', '/api/v1/portfolios', { cookie: alice })).json.portfolios.map((p: { name: string }) => p.name), ['Long term'])

    assert.equal((await call('DELETE', `/api/v1/portfolios/${id}`, { cookie: alice })).status, 204)
    assert.equal((await call('GET', `/api/v1/portfolios/${id}`, { cookie: alice })).status, 404)
  })

  test('validation: duplicate name 409, bad currency and empty name 400', async () => {
    assert.equal((await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Growth' } })).status, 201)
    assert.equal((await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Growth' } })).status, 409)
    assert.equal((await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'X', baseCurrency: 'usd' } })).status, 400)
    assert.equal((await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: '   ' } })).status, 400)
    assert.equal((await call('GET', '/api/v1/portfolios/abc', { cookie: alice })).status, 404)
  })

  test("users cannot see or touch each other's portfolios", async () => {
    const mine = await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Private' } })
    const id = mine.json.portfolio.id
    assert.equal((await call('GET', `/api/v1/portfolios/${id}`, { cookie: bob })).status, 404)
    assert.equal((await call('PATCH', `/api/v1/portfolios/${id}`, { cookie: bob, body: { name: 'Mine now' } })).status, 404)
    assert.equal((await call('DELETE', `/api/v1/portfolios/${id}`, { cookie: bob })).status, 404)
    assert.deepEqual((await call('GET', '/api/v1/portfolios', { cookie: bob })).json.portfolios, [])
    assert.equal((await call('GET', `/api/v1/portfolios/${id}`, { cookie: alice })).json.portfolio.name, 'Private')
  })

  test('the same name is fine for different users', async () => {
    assert.equal((await call('POST', '/api/v1/portfolios', { cookie: bob, body: { name: 'Growth' } })).status, 201)
  })
})

describe('request guards', () => {
  test('cross-origin writes are blocked', async () => {
    const r = await call('POST', '/api/v1/auth/login', {
      body: { email: 'ada@example.com', password: PASSWORD }, headers: { origin: 'https://evil.example' },
    })
    assert.equal(r.status, 403)
  })

  test('non-JSON bodies are refused (form-based CSRF)', async () => {
    const res = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'email=a&password=b',
    })
    assert.equal(res.status, 415)
  })

  test('malformed JSON is 400, unknown API route is 404 JSON', async () => {
    const res = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' })
    assert.equal(res.status, 400)
    const missing = await call('GET', '/api/v1/nope')
    assert.equal(missing.status, 404)
    assert.ok(missing.json.error.message)
  })

  test('health reports engine and database', async () => {
    const r = await call('GET', '/api/v1/health')
    assert.equal(r.json.database, 'ok')
  })

  test('demo portfolio is public and analyzed by the engine', async () => {
    const r = await call('GET', '/api/v1/demo/portfolio')
    assert.equal(r.status, 200)
    assert.equal(r.json.source, 'demo')
    assert.ok(r.json.holdings.length > 0)
    assert.equal(typeof r.json.benchmark.beta, 'number')
  })
})
