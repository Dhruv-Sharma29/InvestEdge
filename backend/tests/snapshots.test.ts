import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { before, describe, test } from 'node:test'
import { call, pool, register } from './helpers.ts'
import { ENGINE } from '../src/engine.ts'
import { differences } from '../src/modules/snapshots.ts'
import { CONTRACT } from '../src/analytics.ts'

let alice = ''
let bob = ''
let pid = 0
const snaps = (id = pid) => `/api/v1/portfolios/${id}/snapshots`

before(async () => {
  alice = await register('alice.snap@example.com')
  bob = await register('bob.snap@example.com')
  pid = (await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Snap' } })).json.portfolio.id
  for (const body of [
    { type: 'DEPOSIT', date: '2026-01-02', amount: '5000' },
    { type: 'BUY', date: '2026-01-05', symbol: 'MSFT', quantity: '5', price: '400', fee: '1' },
  ]) assert.equal((await call('POST', `/api/v1/portfolios/${pid}/transactions`, { cookie: alice, body })).status, 201)
})

describe('analytics snapshots', () => {
  test('an empty portfolio has nothing to snapshot', async () => {
    const empty = (await call('POST', '/api/v1/portfolios', { cookie: alice, body: { name: 'Empty snap' } })).json.portfolio.id
    assert.equal((await call('POST', snaps(empty), { cookie: alice })).status, 400)
  })

  test('save, list, read back: the saved report is what analytics returned', async () => {
    const live = (await call('GET', `/api/v1/portfolios/${pid}/analytics`, { cookie: alice })).json
    const r = await call('POST', snaps(), { cookie: alice, body: { note: 'Month end' } })
    assert.equal(r.status, 201)
    const s = r.json.snapshot
    assert.equal(s.note, 'Month end')
    assert.equal(s.contract, CONTRACT)
    assert.match(s.engineVersion, /^\d+\.\d+\.\d+$/)
    assert.match(s.inputSha256, /^[0-9a-f]{64}$/)
    assert.equal(s.asOf, live.asOf)
    assert.equal(s.inputSha256, live.inputSha256, 'a report names the same input as a snapshot of the same data')

    assert.deepEqual((await call('GET', snaps(), { cookie: alice })).json.snapshots.map((x: { id: number }) => x.id), [s.id])
    const saved = (await call('GET', `${snaps()}/${s.id}`, { cookie: alice })).json.report
    assert.equal(saved.totals.cost, live.totals.cost)
    assert.equal(saved.baseCurrency, 'USD')
    assert.deepEqual(Object.keys(saved).sort(), Object.keys(live).sort())
  })

  test('verify re-runs the engine on the saved input and matches exactly', async () => {
    const [s] = (await call('GET', snaps(), { cookie: alice })).json.snapshots
    const v = await call('POST', `${snaps()}/${s.id}/verify`, { cookie: alice })
    assert.equal(v.status, 200)
    assert.deepEqual(v.json, { match: true, savedEngineVersion: s.engineVersion, engineVersion: s.engineVersion, differences: [] })
  })

  test('the downloadable input reproduces the report with the engine binary itself', async () => {
    const [s] = (await call('GET', snaps(), { cookie: alice })).json.snapshots
    const input = await call('GET', `${snaps()}/${s.id}/input`, { cookie: alice })
    assert.match(input.headers.get('content-disposition')!, /snapshot-\d+-engine-input\.csv/)
    assert.ok(input.text.startsWith(`#contract\nversion\n${CONTRACT}\n`))
    const byHand = JSON.parse(execFileSync(ENGINE, { input: input.text }).toString())
    const saved = (await call('GET', `${snaps()}/${s.id}`, { cookie: alice })).json.report
    assert.equal(byHand.totals.value, saved.totals.value)
  })

  test('a tampered report is caught, with the paths that differ', async () => {
    const [s] = (await call('GET', snaps(), { cookie: alice })).json.snapshots
    await pool.query(`UPDATE analytics_snapshots SET report = jsonb_set(report, '{totals,value}', '1') WHERE id = $1`, [s.id])
    const v = await call('POST', `${snaps()}/${s.id}/verify`, { cookie: alice })
    assert.equal(v.json.match, false)
    assert.deepEqual(v.json.differences, ['totals.value'])
  })

  test('a snapshot saved by an older minor version still verifies: only the numbers count', async () => {
    const s = (await call('POST', snaps(), { cookie: alice })).json.snapshot
    await pool.query(`UPDATE analytics_snapshots SET contract = '1.0', engine_version = '1.1.0',
      report = report || '{"contract": "1.0", "engineVersion": "1.1.0"}' WHERE id = $1`, [s.id])
    const v = await call('POST', `${snaps()}/${s.id}/verify`, { cookie: alice })
    assert.equal(v.json.match, true)
    assert.equal(v.json.savedEngineVersion, '1.1.0')
    await call('DELETE', `${snaps()}/${s.id}`, { cookie: alice })
  })

  test('a snapshot from another contract major is reported, not re-run', async () => {
    const s = (await call('POST', snaps(), { cookie: alice })).json.snapshot
    await pool.query("UPDATE analytics_snapshots SET contract = '0.9' WHERE id = $1", [s.id])
    const v = await call('POST', `${snaps()}/${s.id}/verify`, { cookie: alice })
    assert.equal(v.json.match, false)
    assert.match(v.json.reason, /Saved under contract 0.9/)
    await call('DELETE', `${snaps()}/${s.id}`, { cookie: alice })
  })

  test("other users can't see, verify or delete a portfolio's snapshots", async () => {
    const [s] = (await call('GET', snaps(), { cookie: alice })).json.snapshots
    assert.equal((await call('GET', snaps(), { cookie: bob })).status, 404)
    assert.equal((await call('POST', snaps(), { cookie: bob, body: { note: 'x'.repeat(500) } })).status, 404)
    assert.equal((await call('GET', `${snaps()}/${s.id}/input`, { cookie: bob })).status, 404)
    assert.equal((await call('POST', `${snaps()}/${s.id}/verify`, { cookie: bob })).status, 404)
    assert.equal((await call('DELETE', `${snaps()}/${s.id}`, { cookie: bob })).status, 404)
    // Bob's own portfolio with Alice's snapshot id: still not found.
    const bobs = (await call('POST', '/api/v1/portfolios', { cookie: bob, body: { name: 'Bob snap' } })).json.portfolio.id
    assert.equal((await call('GET', `${snaps(bobs)}/${s.id}`, { cookie: bob })).status, 404)
  })

  test('notes are optional and limited; delete removes a snapshot', async () => {
    assert.equal((await call('POST', snaps(), { cookie: alice, body: { note: 'x'.repeat(201) } })).status, 400)
    assert.equal((await call('POST', snaps(), { cookie: alice, body: { note: 5 } })).json.error.details.note, 'Must be text')
    const s = (await call('POST', snaps(), { cookie: alice })).json.snapshot
    assert.equal(s.note, null)
    assert.equal((await call('DELETE', `${snaps()}/${s.id}`, { cookie: alice })).status, 204)
    assert.equal((await call('GET', `${snaps()}/${s.id}`, { cookie: alice })).status, 404)
  })

  test('differences lists changed, added and removed paths', () => {
    assert.deepEqual(differences({ a: 1, b: [1, 2], c: { d: 1 } }, { a: 1, b: [1, 3], c: {}, e: 0 }), ['b[1]', 'c.d', 'e'])
    assert.deepEqual(differences({ a: [] }, { a: {} }), ['a'])
  })
})
