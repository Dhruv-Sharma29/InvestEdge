// The report PDF routes' checks, which all run before Chrome starts. The render itself is in e2e/ui.test.ts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Request } from 'express'
import { call, register } from './helpers.ts'
import { reportFrom } from '../src/pdf.ts'

const from = (v: unknown) => reportFrom({ query: { from: v } } as unknown as Request)

test('the period start is a real calendar date or nothing', () => {
  assert.equal(from(undefined), null)
  assert.equal(from(''), null)
  assert.equal(from('2026-01-01'), '2026-01-01')
  assert.equal(from('2024-02-29'), '2024-02-29')
  for (const bad of ['2026-02-30', '2025-02-29', '2026-1-1', '01/02/2026', '2026-01-01T00:00', '2026-13-01', 'x', ['2026-01-01', '2026-02-01']]) {
    assert.throws(() => from(bad), (e: { status?: number; details?: Record<string, string> }) =>
      e.status === 400 && e.details?.from === 'Use a date as YYYY-MM-DD', String(bad))
  }
})

test('the PDF routes check the date, the session, ownership and an empty portfolio', async () => {
  const demo = await call('GET', '/api/v1/demo/report.pdf?from=2026-13-01', { headers: { 'x-forwarded-for': '203.0.113.9' } })
  assert.equal(demo.status, 400)
  assert.equal(demo.json.error.details.from, 'Use a date as YYYY-MM-DD')

  const alice = await register('pdf-alice@example.com')
  const bob = await register('pdf-bob@example.com')
  const p = await call('POST', '/api/v1/portfolios', { body: { name: 'Empty' }, cookie: alice })
  const url = `/api/v1/portfolios/${p.json.portfolio.id}/report.pdf`
  assert.equal((await call('GET', url)).status, 401)
  assert.equal((await call('GET', url, { cookie: bob })).status, 404)
  const empty = await call('GET', url, { cookie: alice })
  assert.equal(empty.status, 400)
  assert.equal(empty.json.error.message, 'Add transactions before making a report')
  assert.equal((await call('GET', `${url}?from=nope`, { cookie: alice })).status, 400)
})
