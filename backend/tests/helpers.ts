// Shared setup for the integration tests: a fresh investedge_test database and the app on a random port.
// Importing this file starts the server and registers an after hook that stops it.
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after } from 'node:test'

process.env.DATABASE_URL ??= 'postgres://investedge:investedge_dev@127.0.0.1:5432/investedge_test'
process.env.LOG_LEVEL = 'silent'
process.env.TRUST_PROXY = '1' // as in production, behind Caddy
delete process.env.TWELVEDATA_API_KEY
delete process.env.NEWSAPI_KEY

const { createApp } = await import('../src/app.ts')
const { dbReady, pool } = await import('../src/db.ts')
export { pool }

// Started at import time rather than in a hook, so it is ready before any test file's own hooks run.
await dbReady()
await pool.query('TRUNCATE users RESTART IDENTITY CASCADE')
const server = createApp().listen(0)
await new Promise((r) => server.once('listening', r))
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
export const base = () => baseUrl
after(async () => { server.close(); await pool.end() })

type Opts = { body?: unknown; cookie?: string; headers?: Record<string, string> }
export async function call(method: string, path: string, { body, cookie, headers = {} }: Opts = {}) {
  const res = await fetch(baseUrl + path, {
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
  const isJson = res.headers.get('content-type')?.includes('json')
  return {
    status: res.status, setCookie, headers: res.headers, text,
    json: isJson && text ? JSON.parse(text) : null,
    cookie: setCookie.split(';')[0], // "ie_session=<token>"
  }
}

export const PASSWORD = 'correct horse battery'
let clients = 0
export async function register(email: string) {
  // Each from its own client address, so suites stay under the per-address sign-up limit.
  const headers = { 'x-forwarded-for': `198.51.100.${++clients % 250}` }
  const r = await call('POST', '/api/v1/auth/register', { body: { email, password: PASSWORD }, headers })
  assert.equal(r.status, 201)
  return r.cookie
}
