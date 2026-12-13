// Email verification and password reset, with mail kept in the in-memory outbox (no SMTP_URL).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { call, PASSWORD, pool, register } from './helpers.ts'
import { outbox } from '../src/mail.ts'

/** The token from the newest email to `to` whose subject matches; links are sent in the background. */
async function linkFor(to: string, subject: RegExp) {
  for (let i = 0; i < 50; i++) {
    const m = outbox.findLast((x) => x.to === to && subject.test(x.subject))
    if (m) return { token: m.text.match(/token=([\w-]+)/)![1], text: m.text }
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`no email to ${to}`)
}
const me = async (cookie: string) => (await call('GET', '/api/v1/auth/me', { cookie })).json?.user

describe('email verification', () => {
  test('sign-up sends a link that verifies the address once', async () => {
    const cookie = await register('verify.me@example.com')
    assert.equal((await me(cookie)).emailVerified, false)
    const { token, text } = await linkFor('verify.me@example.com', /Confirm/)
    assert.match(text, /^Confirm this address[\s\S]*http:\/\/localhost:\d+\/#\/verify\?token=/)
    // Opened in another browser: no session needed.
    assert.equal((await call('POST', '/api/v1/auth/verify-email', { body: { token } })).status, 200)
    assert.equal((await me(cookie)).emailVerified, true)
    const again = await call('POST', '/api/v1/auth/verify-email', { body: { token } })
    assert.equal(again.status, 400, 'a link works once')
    assert.match(again.json.error.message, /invalid, already used or expired/)
    assert.equal((await call('POST', '/api/v1/auth/verify-email/send', { cookie })).status, 204, 'already verified')
  })

  test('a resent link replaces the old one; nonsense tokens are refused', async () => {
    const cookie = await register('verify.resend@example.com')
    const first = await linkFor('verify.resend@example.com', /Confirm/)
    assert.equal((await call('POST', '/api/v1/auth/verify-email/send', { cookie })).status, 202)
    const second = await linkFor('verify.resend@example.com', /Confirm/)
    assert.notEqual(first.token, second.token)
    assert.equal((await call('POST', '/api/v1/auth/verify-email', { body: { token: first.token } })).status, 400)
    for (const token of [undefined, '', 'short', 'x'.repeat(43) + '"; DROP TABLE users; --']) {
      assert.equal((await call('POST', '/api/v1/auth/verify-email', { body: { token } })).status, 400)
    }
    assert.equal((await call('POST', '/api/v1/auth/verify-email', { body: { token: second.token } })).status, 200)
  })
})

describe('password reset', () => {
  test('the link sets a new password, signs out every session and signs in', async () => {
    const email = 'forgot@example.com'
    const oldSession = await register(email)
    const ask = await call('POST', '/api/v1/auth/password-reset/request', { body: { email: 'Forgot@Example.com' } })
    assert.equal(ask.status, 202)
    const { token, text } = await linkFor(email, /Reset/)
    assert.match(text, /#\/reset\?token=/)

    const short = await call('POST', '/api/v1/auth/password-reset', { body: { token, password: 'short' } })
    assert.equal(short.status, 400)
    assert.ok(short.json.error.details.password)

    const done = await call('POST', '/api/v1/auth/password-reset', { body: { token, password: 'a brand new passphrase' } })
    assert.equal(done.status, 200)
    assert.deepEqual({ email: done.json.user.email, verified: done.json.user.emailVerified }, { email, verified: true })
    assert.equal((await me(done.cookie)).email, email, 'signed in with the new session')
    assert.equal(await me(oldSession), undefined, 'the old session is gone')

    const login = (password: string) => call('POST', '/api/v1/auth/login', { body: { email, password }, headers: { 'x-forwarded-for': '198.51.100.251' } })
    assert.equal((await login(PASSWORD)).status, 401)
    assert.equal((await login('a brand new passphrase')).status, 200)
    assert.equal((await call('POST', '/api/v1/auth/password-reset', { body: { token, password: 'yet another passphrase' } })).status, 400, 'a link works once')
  })

  test('an unknown email gets the same answer and no email', async () => {
    const before = outbox.length
    const known = await call('POST', '/api/v1/auth/password-reset/request', { body: { email: 'forgot@example.com' }, headers: { 'x-forwarded-for': '198.51.100.252' } })
    const unknown = await call('POST', '/api/v1/auth/password-reset/request', { body: { email: 'nobody@example.com' }, headers: { 'x-forwarded-for': '198.51.100.252' } })
    assert.deepEqual([known.status, unknown.status], [202, 202])
    assert.equal(known.json.message.replace('forgot', 'X'), unknown.json.message.replace('nobody', 'X'))
    await new Promise((r) => setTimeout(r, 200))
    assert.ok(!outbox.slice(before).some((m) => m.to === 'nobody@example.com'))
  })

  test('an expired link is refused', async () => {
    const email = 'expired@example.com'
    await register(email)
    await call('POST', '/api/v1/auth/password-reset/request', { body: { email }, headers: { 'x-forwarded-for': '198.51.100.253' } })
    const { token } = await linkFor(email, /Reset/)
    await pool.query("UPDATE email_tokens SET expires_at = now() - interval '1 second' WHERE purpose = 'reset'")
    assert.equal((await call('POST', '/api/v1/auth/password-reset', { body: { token, password: 'a brand new passphrase' } })).status, 400)
  })

  test('requests are limited per email, so an inbox cannot be flooded', async () => {
    const statuses = []
    for (let i = 0; i < 4; i++) {
      statuses.push((await call('POST', '/api/v1/auth/password-reset/request', {
        body: { email: 'flood@example.com' }, headers: { 'x-forwarded-for': `198.51.100.${200 + i}` },
      })).status)
    }
    assert.deepEqual(statuses, [202, 202, 202, 429])
  })

  test('in production without SMTP, mail is off and says so', async () => {
    const env = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const r = await call('POST', '/api/v1/auth/password-reset/request', { body: { email: 'off@example.com' }, headers: { 'x-forwarded-for': '198.51.100.240' } })
      assert.equal(r.status, 503)
      assert.match(r.json.error.message, /Email is not set up/)
      assert.equal((await call('GET', '/api/v1/health')).json.mail, 'off')
    } finally {
      process.env.NODE_ENV = env
    }
    assert.equal((await call('GET', '/api/v1/health')).json.mail, 'log')
  })
})
