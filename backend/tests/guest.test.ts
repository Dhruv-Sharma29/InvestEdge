// Guest accounts: one click, a private copy of the sample portfolio, gone after a day or at sign-out.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { call, pool } from './helpers.ts'
import { outbox } from '../src/mail.ts'

let client = 0
const guest = async () => {
  const r = await call('POST', '/api/v1/auth/guest', { headers: { 'x-forwarded-for': `203.0.113.${++client}` } })
  assert.equal(r.status, 201)
  return { cookie: r.cookie, user: r.json.user, pid: r.json.portfolioId as number }
}
const users = async (id: number) => (await pool.query('SELECT count(*)::int AS n FROM users WHERE id = $1', [id])).rows[0].n

describe('guest accounts', () => {
  test('a guest gets the sample portfolio, with the same numbers as the public demo', async () => {
    const g = await guest()
    assert.equal(g.user.guest, true)
    assert.match(g.user.email, /^guest-[\w-]+@guest\.invalid$/)
    assert.equal((await call('GET', '/api/v1/auth/me', { cookie: g.cookie })).json.user.guest, true)
    const mine = await call('GET', `/api/v1/portfolios/${g.pid}/analytics`, { cookie: g.cookie })
    const demo = await call('GET', '/api/v1/demo/portfolio')
    assert.equal(mine.status, 200)
    for (const k of ['value', 'cost', 'realized', 'dividends', 'netContributions']) {
      assert.ok(Math.abs(mine.json.totals[k] - demo.json.totals[k]) < 1e-6, k)
    }
    assert.deepEqual(mine.json.holdings.map((h: { symbol: string }) => h.symbol), demo.json.holdings.map((h: { symbol: string }) => h.symbol))
  })

  test('each guest has its own copy, to change freely', async () => {
    const a = await guest()
    const b = await guest()
    assert.notEqual(a.pid, b.pid)
    const add = await call('POST', `/api/v1/portfolios/${a.pid}/transactions`, {
      cookie: a.cookie, body: { type: 'DEPOSIT', date: '2026-12-01', amount: '1000' },
    })
    assert.equal(add.status, 201)
    assert.equal((await call('GET', `/api/v1/portfolios/${a.pid}/transactions`, { cookie: b.cookie })).status, 404)
    const count = async (g: typeof a) => (await call('GET', `/api/v1/portfolios/${g.pid}/transactions`, { cookie: g.cookie })).json.transactions.length
    assert.equal(await count(a), (await count(b)) + 1)
  })

  test('signing out deletes the guest and everything it made', async () => {
    const g = await guest()
    assert.equal((await call('POST', '/api/v1/auth/logout', { cookie: g.cookie })).status, 204)
    assert.equal(await users(g.user.id), 0)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM portfolios WHERE id = $1', [g.pid])).rows[0].n, 0)
  })

  test('an expired guest is signed out, then swept when the next guest arrives', async () => {
    const g = await guest()
    await pool.query("UPDATE users SET guest_expires_at = now() - interval '1 second' WHERE id = $1", [g.user.id])
    assert.equal((await call('GET', '/api/v1/auth/me', { cookie: g.cookie })).status, 401)
    assert.equal(await users(g.user.id), 1)
    await guest()
    assert.equal(await users(g.user.id), 0)
  })

  test('a guest has no password and no email: no sign-in, no reset, no confirmation', async () => {
    const g = await guest()
    for (const password of ['guest', '']) {
      assert.notEqual((await call('POST', '/api/v1/auth/login', { body: { email: g.user.email, password }, headers: { 'x-forwarded-for': '203.0.113.250' } })).status, 200)
    }
    assert.equal((await call('POST', '/api/v1/auth/verify-email/send', { cookie: g.cookie })).status, 400)
    const before = outbox.length
    assert.equal((await call('POST', '/api/v1/auth/password-reset/request', { body: { email: g.user.email }, headers: { 'x-forwarded-for': '203.0.113.251' } })).status, 202)
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(outbox.length, before, 'nothing sent to a guest address')
  })

  test('guest creation is limited per address', async () => {
    const statuses = []
    for (let i = 0; i < 11; i++) statuses.push((await call('POST', '/api/v1/auth/guest', { headers: { 'x-forwarded-for': '203.0.113.240' } })).status)
    assert.deepEqual(statuses, [...Array(10).fill(201), 429])
  })
})
