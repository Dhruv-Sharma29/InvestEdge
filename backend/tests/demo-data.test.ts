// The importable demo portfolios in docs/demo-data stay importable and analyzable.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { call, register } from './helpers.ts'

const read = (name: string) => readFile(new URL(`../../docs/demo-data/${name}.csv`, import.meta.url), 'utf8')

test('each demo dataset imports cleanly and analyzes in its base currency', async () => {
  const cookie = await register('demo.data@example.com')
  for (const [name, baseCurrency] of [['balanced-us', 'USD'], ['concentrated-tech', 'USD'], ['us-stocks-in-inr', 'INR']]) {
    const pid = (await call('POST', '/api/v1/portfolios', { cookie, body: { name, baseCurrency } })).json.portfolio.id
    const r = await call('POST', `/api/v1/portfolios/${pid}/transactions/import`, { cookie, body: { csv: await read(name), commit: true } })
    assert.equal(r.status, 201, `${name}: ${r.text}`)
    assert.equal(r.json.summary.errors, 0)
    const a = await call('GET', `/api/v1/portfolios/${pid}/analytics`, { cookie })
    assert.equal(a.status, 200)
    assert.equal(a.json.baseCurrency, baseCurrency)
    assert.ok(a.json.holdings.length >= 3, name)
  }
})

test('the error sample shows duplicates, a new row and one error of each kind', async () => {
  const cookie = await register('demo.errors@example.com')
  const pid = (await call('POST', '/api/v1/portfolios', { cookie, body: { name: 'Balanced' } })).json.portfolio.id
  await call('POST', `/api/v1/portfolios/${pid}/transactions/import`, { cookie, body: { csv: await read('balanced-us'), commit: true } })
  const r = await call('POST', `/api/v1/portfolios/${pid}/transactions/import`, { cookie, body: { csv: await read('import-with-errors') } })
  assert.deepEqual(r.json.summary, { total: 7, ok: 1, duplicates: 2, errors: 4 })
  const errs = r.json.rows.filter((x: { status: string }) => x.status === 'error').map((x: { errors: object }) => Object.keys(x.errors))
  assert.deepEqual(errs, [['date'], ['type'], ['quantity'], ['price']])
})
