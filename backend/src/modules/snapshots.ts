// Saved analytics for a portfolio. Each snapshot keeps the exact engine input, prices included,
// beside the output, so it can be re-run later: same input and engine version must give the same
// report, byte for byte. Mounted under /portfolios/:id/snapshots after the ownership check.
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { Router } from 'express'
import { CONTRACT, runChecked } from '../analytics.ts'
import { pool } from '../db.ts'
import { Checker, HttpError, idParam, notFound } from '../http.ts'
import { analyzePortfolio, pidOf } from './transactions.ts'

const zip = promisify(gzip)
const unzip = promisify(gunzip)
const MAX_PER_PORTFOLIO = 50
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

export const SUMMARY = `id, created_at, note, contract, engine_version, input_sha256,
  report->>'asOf' AS as_of, (report->'totals'->>'value')::float8 AS value, context->>'source' AS source,
  context->>'baseCurrency' AS base_currency`
export const summary = (r: Record<string, unknown>) => ({
  id: Number(r.id), createdAt: r.created_at, note: r.note, contract: r.contract, engineVersion: r.engine_version,
  inputSha256: r.input_sha256, asOf: r.as_of, value: r.value, source: r.source, baseCurrency: r.base_currency,
})

/** Paths where two JSON values differ, at most `limit`. */
export function differences(a: unknown, b: unknown, path = '', out: string[] = [], limit = 20): string[] {
  if (out.length >= limit) return out
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      differences((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], Array.isArray(a) ? `${path}[${k}]` : path ? `${path}.${k}` : k, out, limit)
    }
  } else if (a !== b) out.push(path || '(root)')
  return out
}

async function load(pid: number, sid: number, cols: string) {
  const { rows } = await pool.query(`SELECT ${cols} FROM analytics_snapshots WHERE id = $1 AND portfolio_id = $2`, [sid, pid])
  if (!rows.length) throw notFound()
  return rows[0]
}

export const snapshotsRouter = Router()

snapshotsRouter.get('/', async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT ${SUMMARY} FROM analytics_snapshots WHERE portfolio_id = $1 ORDER BY created_at DESC, id DESC`, [pidOf(res)])
  res.json({ snapshots: rows.map(summary) })
})

snapshotsRouter.post('/', async (req, res) => {
  const pid = pidOf(res)
  const c = new Checker()
  const raw = req.body?.note
  c.check(raw == null || typeof raw === 'string', 'note', 'Must be text')
  const note = typeof raw === 'string' ? c.string(req.body, 'note', { min: 0, max: 200 }) || null : null
  c.done()
  // ponytail: count-then-insert, so concurrent saves can pass the cap by a few; lock the portfolio row if that matters.
  const { rows: [{ n }] } = await pool.query('SELECT count(*)::int AS n FROM analytics_snapshots WHERE portfolio_id = $1', [pid])
  if (n >= MAX_PER_PORTFOLIO) throw new HttpError(409, `Keep at most ${MAX_PER_PORTFOLIO} snapshots; delete an old one first`)
  const run = await analyzePortfolio(pid)
  if (!run) throw new HttpError(400, 'Add transactions before saving a snapshot')
  const { rows } = await pool.query(
    `INSERT INTO analytics_snapshots (portfolio_id, note, contract, engine_version, input_sha256, input, report, context)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${SUMMARY}`,
    [pid, note, run.report.contract, run.report.engineVersion, sha256(run.input),
      await zip(run.input), run.report, run.context])
  res.status(201).json({ snapshot: summary(rows[0]) })
})

// The saved report, shaped like GET /analytics.
snapshotsRouter.get('/:sid', async (req, res) => {
  const r = await load(pidOf(res), idParam(req, 'sid'), `${SUMMARY}, report, context`)
  res.json({ snapshot: summary(r), report: { ...r.context, ...r.report } })
})

// The exact engine input, to run the engine by hand: engine/build/investedge-engine < input.csv
snapshotsRouter.get('/:sid/input', async (req, res) => {
  const sid = idParam(req, 'sid')
  const r = await load(pidOf(res), sid, 'input')
  res.type('text/csv').attachment(`snapshot-${sid}-engine-input.csv`).send(await unzip(r.input))
})

// Re-runs the engine on the saved input and compares the result with the saved report.
snapshotsRouter.post('/:sid/verify', async (req, res) => {
  const r = await load(pidOf(res), idParam(req, 'sid'), 'input, report, contract, engine_version')
  if (r.contract.split('.')[0] !== CONTRACT.split('.')[0]) {
    return void res.json({
      match: false, savedEngineVersion: r.engine_version, engineVersion: null, differences: [],
      reason: `Saved under contract ${r.contract}; this engine speaks ${CONTRACT}, so it can't re-run this input`,
    })
  }
  const now = await runChecked((await unzip(r.input)).toString('utf8'))
  // Version labels change with every release; the numbers are what must match.
  const { contract: _c1, engineVersion: _e1, ...saved } = r.report
  const { contract: _c2, engineVersion: _e2, ...fresh } = now
  const diff = differences(saved, fresh)
  res.json({ match: diff.length === 0, savedEngineVersion: r.engine_version, engineVersion: now.engineVersion, differences: diff })
})

snapshotsRouter.delete('/:sid', async (req, res) => {
  const { rowCount } = await pool.query('DELETE FROM analytics_snapshots WHERE id = $1 AND portfolio_id = $2', [idParam(req, 'sid'), pidOf(res)])
  if (!rowCount) throw notFound()
  res.status(204).end()
})
