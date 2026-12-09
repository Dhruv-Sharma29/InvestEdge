// Alerts: rules checked against a portfolio's analytics. A rule logs an event when its condition starts
// to hold, not on every check while it holds, and re-arms once the condition clears. Rules are checked
// when one is added, on "Check now", and on a timer for every portfolio that has rules.
// Mounted under /portfolios/:id/alerts after the ownership check.
import { Router } from 'express'
import { pool } from '../db.ts'
import { Checker, HttpError, idParam, notFound, PG_UNIQUE_VIOLATION, rateLimit } from '../http.ts'
import { log } from '../logger.ts'
import { analyzePortfolio, perUser, pidOf } from './transactions.ts'

export const KINDS = ['price_above', 'price_below', 'drawdown', 'volatility', 'concentration', 'behind_benchmark'] as const
type Kind = (typeof KINDS)[number]
const PRICE_KINDS: readonly string[] = ['price_above', 'price_below']
const MAX_RULES = 20

export interface Rule { kind: Kind; symbol: string | null; threshold: number }
interface Point { date: string; v: number }
interface Holding { symbol: string; price: number; weight: number }
/** The parts of GET /analytics a rule reads. */
export interface Analytics {
  asOf: string; baseCurrency: string; benchmarkLabel: string
  holdings: Holding[]
  risk: { window: number; drawdown: Point[]; rollingVol: Point[] }
  benchmark?: { performance: { portfolio: number; benchmark: number }[] }
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`
const pts = (x: number) => `${(x * 100).toFixed(1)} pts`

/** What a rule measures now and whether it fires; null when it can't be measured (not held, no benchmark yet). */
export function measure(rule: Rule, a: Analytics): { value: number; firing: boolean; message: string } | null {
  const t = rule.threshold
  const money = (x: number) => `${x.toFixed(2)} ${a.baseCurrency}`
  switch (rule.kind) {
    case 'price_above':
    case 'price_below': {
      const h = a.holdings.find((x) => x.symbol === rule.symbol)
      if (!h) return null
      const above = rule.kind === 'price_above'
      return { value: h.price, firing: above ? h.price > t : h.price < t,
        message: `${h.symbol} at ${money(h.price)}, ${above ? 'above' : 'below'} ${money(t)}` }
    }
    case 'drawdown': {
      const last = a.risk.drawdown.at(-1)
      if (!last) return null
      const depth = -last.v
      return { value: depth, firing: depth > t, message: `Down ${pct(depth)} from its peak, more than ${pct(t)}` }
    }
    case 'volatility': {
      const last = a.risk.rollingVol.at(-1)
      if (!last) return null
      return { value: last.v, firing: last.v > t, message: `${a.risk.window}-day volatility ${pct(last.v)}, above ${pct(t)}` }
    }
    case 'concentration': {
      if (!a.holdings.length) return null
      const top = a.holdings.reduce((m, h) => (h.weight > m.weight ? h : m))
      return { value: top.weight, firing: top.weight > t, message: `${top.symbol} is ${pct(top.weight)} of the portfolio, above ${pct(t)}` }
    }
    case 'behind_benchmark': {
      const last = a.benchmark?.performance.at(-1)
      if (!last) return null
      const gap = last.benchmark - last.portfolio
      return { value: gap, firing: gap > t, message: `${pts(gap)} behind ${a.benchmarkLabel}, more than ${pts(t)}` }
    }
  }
}

/** Checks every rule of a portfolio against fresh analytics. Returns how many started firing. */
export async function checkPortfolio(pid: number): Promise<number> {
  const { rows: rules } = await pool.query('SELECT id, kind, symbol, threshold FROM alert_rules WHERE portfolio_id = $1', [pid])
  if (!rules.length) return 0
  const run = await analyzePortfolio(pid)
  if (!run) return 0
  const a = run.response as unknown as Analytics
  let fired = 0
  for (const r of rules) {
    const m = measure(r, a)
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // The row lock orders concurrent checks, so only the one that flips firing from false to true logs it.
      const { rows: [cur] } = await client.query('SELECT firing FROM alert_rules WHERE id = $1 FOR UPDATE', [r.id])
      if (cur) {
        // Unmeasurable keeps the firing state: a rule doesn't re-arm just because a price was missing.
        await client.query('UPDATE alert_rules SET firing = $2, last_value = $3, last_checked_at = now() WHERE id = $1',
          [r.id, m ? m.firing : cur.firing, m?.value ?? null])
        if (m?.firing && !cur.firing) {
          await client.query('INSERT INTO alert_events (rule_id, portfolio_id, as_of, value, message) VALUES ($1, $2, $3, $4, $5)',
            [r.id, pid, a.asOf || null, m.value, m.message])
          fired++
        }
      }
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK')
      throw e
    } finally {
      client.release()
    }
  }
  return fired
}

/**
 * Checks every portfolio that has rules, every `minutes`. Prices are daily closes, so hourly is plenty.
 * ponytail: every app instance runs this; the row lock keeps events single, but the engine runs once per
 * instance. Elect one runner with pg_try_advisory_lock if that ever costs too much.
 */
export function startAlertChecks(minutes = Number(process.env.ALERT_CHECK_MINUTES) || 60) {
  const run = async () => {
    const { rows } = await pool.query('SELECT DISTINCT portfolio_id FROM alert_rules')
    let fired = 0
    for (const { portfolio_id } of rows) {
      try {
        fired += await checkPortfolio(Number(portfolio_id))
      } catch (e) {
        log('warn', 'alert check failed', { portfolioId: Number(portfolio_id), error: (e as Error).message })
      }
    }
    log('info', 'alerts checked', { portfolios: rows.length, fired })
  }
  const timer = setInterval(() => { run().catch((e) => log('warn', 'alert checks failed', { error: (e as Error).message })) }, minutes * 60_000)
  timer.unref()
  return timer
}

// ---------- routes ----------

const ruleJson = (r: Record<string, unknown>) => ({
  id: Number(r.id), kind: r.kind, symbol: r.symbol, threshold: r.threshold, firing: r.firing,
  lastValue: r.last_value, lastCheckedAt: r.last_checked_at, createdAt: r.created_at,
})
const eventJson = (e: Record<string, unknown>) => ({
  id: Number(e.id), ruleId: Number(e.rule_id), firedAt: e.fired_at, asOf: e.as_of, value: e.value, message: e.message,
})

async function state(pid: number) {
  const [{ rows: rules }, { rows: events }] = await Promise.all([
    pool.query('SELECT * FROM alert_rules WHERE portfolio_id = $1 ORDER BY created_at, id', [pid]),
    pool.query(`SELECT id, rule_id, fired_at, to_char(as_of, 'YYYY-MM-DD') AS as_of, value, message
      FROM alert_events WHERE portfolio_id = $1 ORDER BY fired_at DESC, id DESC LIMIT 50`, [pid]),
  ])
  return { rules: rules.map(ruleJson), events: events.map(eventJson) }
}

export const alertsRouter = Router({ mergeParams: true })

alertsRouter.get('/', async (_req, res) => {
  res.json(await state(pidOf(res)))
})

alertsRouter.post('/', rateLimit(30, 60_000, perUser), async (req, res) => {
  const pid = pidOf(res)
  const body = (req.body ?? {}) as Record<string, unknown>
  const c = new Checker()
  const kind = body.kind as Kind
  c.check(KINDS.includes(kind), 'kind', `Use one of ${KINDS.join(', ')}`)
  const threshold = body.threshold
  const isPrice = PRICE_KINDS.includes(kind)
  const max = isPrice ? 1e9 : kind === 'drawdown' || kind === 'concentration' ? 1 : 10
  c.check(typeof threshold === 'number' && Number.isFinite(threshold) && threshold > 0 && threshold <= max, 'threshold',
    isPrice ? 'Must be a price above 0' : `Must be a fraction above 0 and at most ${max}`)
  let symbol: string | null = null
  if (isPrice) {
    symbol = c.string(body, 'symbol', { max: 20 }).toUpperCase()
    if (symbol) {
      const { rowCount } = await pool.query('SELECT 1 FROM transactions WHERE portfolio_id = $1 AND symbol = $2 LIMIT 1', [pid, symbol])
      c.check(!!rowCount, 'symbol', 'Not in this portfolio')
    }
  }
  c.done()
  const { rows: [{ n }] } = await pool.query('SELECT count(*)::int AS n FROM alert_rules WHERE portfolio_id = $1', [pid])
  if (n >= MAX_RULES) throw new HttpError(409, `Keep at most ${MAX_RULES} alerts on a portfolio; delete one first`)
  let id: number
  try {
    const { rows } = await pool.query(
      'INSERT INTO alert_rules (portfolio_id, kind, symbol, threshold) VALUES ($1, $2, $3, $4) RETURNING id', [pid, kind, symbol, threshold])
    id = Number(rows[0].id)
  } catch (e) {
    if ((e as { code?: string }).code === PG_UNIQUE_VIOLATION) throw new HttpError(409, 'This portfolio already has that alert')
    throw e
  }
  // Check at once, so the new rule shows where things stand. A failed check (prices down) leaves it unchecked.
  try {
    await checkPortfolio(pid)
  } catch (e) {
    log('warn', 'alert check failed', { portfolioId: pid, error: (e as Error).message })
  }
  const s = await state(pid)
  res.status(201).json({ rule: s.rules.find((r) => r.id === id), ...s })
})

alertsRouter.post('/check', rateLimit(30, 60_000, perUser), async (_req, res) => {
  const pid = pidOf(res)
  const fired = await checkPortfolio(pid)
  res.json({ fired, ...(await state(pid)) })
})

alertsRouter.delete('/:aid', async (req, res) => {
  const { rowCount } = await pool.query('DELETE FROM alert_rules WHERE id = $1 AND portfolio_id = $2', [idParam(req, 'aid'), pidOf(res)])
  if (!rowCount) throw notFound()
  res.status(204).end()
})
