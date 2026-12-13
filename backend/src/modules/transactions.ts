// Transactions inside a portfolio: CRUD, CSV import (preview, then commit) and CSV export, plus the
// engine analytics for the portfolio. Numbers stay decimal strings end to end; Postgres NUMERIC
// stores them exactly.
import { Router } from 'express'
import type { Request, Response } from 'express'
import type { PoolClient } from 'pg'
import { analyze, labParams } from '../analytics.ts'
import type { Lab } from '../analytics.ts'
import { askQuestion, ASK_LAB, readQuestion } from '../ask.ts'
import { parseCsv, toCsv } from '../csv.ts'
import { getNews, lookupInstruments } from '../market.ts'
import { pool } from '../db.ts'
import { sendReportPdf } from '../pdf.ts'
import { HttpError, idParam, notFound, rateLimit } from '../http.ts'
import type { SessionUser } from './auth.ts'

export const TYPES = ['BUY', 'SELL', 'DEPOSIT', 'WITHDRAWAL', 'DIVIDEND', 'FEE', 'SPLIT'] as const
type TxType = (typeof TYPES)[number]
export interface Tx {
  type: TxType; date: string; symbol: string | null
  quantity: string | null; price: string | null; amount: string | null; fee: string; note: string | null
}

const SYMBOL = /^[A-Z][A-Z0-9.-]{0,11}$/
const MAX_IMPORT_ROWS = 5000
// Engine order: by date, buys before sells on the same day (so a same-day round trip works), then entry order.
export const ENGINE_ORDER = `trade_date, (type = 'SELL'), id`
export const TX_COLS = `id, type, to_char(trade_date, 'YYYY-MM-DD') AS date, symbol, quantity::text, price::text,
  amount::text, fee::text, note`

/** "040.5000" -> "40.5". Exact: works on the digits, never through a float. */
export function canonDecimal(s: string | null): string | null {
  if (s == null) return null
  const [int, frac = ''] = s.split('.')
  const i = int.replace(/^0+(?=\d)/, '')
  const f = frac.replace(/0+$/, '')
  return f ? `${i}.${f}` : i
}

const today = () => new Date().toISOString().slice(0, 10)

/** Validates one transaction from JSON or a CSV row. Returns field errors instead of throwing. */
export function validateTx(raw: Record<string, unknown>): { tx?: Tx; errors?: Record<string, string> } {
  const errors: Record<string, string> = {}
  const text = (k: string) => {
    const v = raw[k]
    if (v == null) return null
    const s = String(v).trim()
    return s === '' ? null : s
  }
  const num = (k: string, scale: number, opts: { allowZero?: boolean } = {}) => {
    const s = text(k)
    if (s == null) return null
    if (!new RegExp(`^\\d{1,12}(\\.\\d{1,${scale}})?$`).test(s)) errors[k] = `Use a plain number with up to ${scale} decimals`
    else if (!opts.allowZero && !/[1-9]/.test(s)) errors[k] = 'Must be greater than 0'
    return canonDecimal(s)
  }

  const type = text('type')?.toUpperCase() as TxType | undefined
  if (!type || !TYPES.includes(type)) errors.type = `Use one of ${TYPES.join(', ')}`

  const date = text('date')
  const parsed = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null
  if (!date || !parsed || Number.isNaN(+parsed) || parsed.toISOString().slice(0, 10) !== date) errors.date = 'Use a real date as YYYY-MM-DD'
  else if (date > today()) errors.date = 'Date cannot be in the future'
  else if (date < '1970-01-01') errors.date = 'Date is too far in the past'

  const symbol = text('symbol')?.toUpperCase() ?? null
  const quantity = num('quantity', 8)
  const price = num('price', 8)
  const amount = num('amount', 4)
  const fee = num('fee', 4, { allowZero: true }) ?? '0'
  const note = text('note')
  if (note && note.length > 500) errors.note = 'Keep notes under 500 characters'
  if (symbol && !SYMBOL.test(symbol)) errors.symbol = 'Use a ticker like AAPL or BRK.B'

  const need = (k: string, v: unknown) => { if (v == null && !errors[k]) errors[k] = 'Required for this type' }
  const forbid = (k: string, v: unknown) => { if (v != null && v !== '0' && !errors[k]) errors[k] = `Not used for ${type}` }
  if (type === 'BUY' || type === 'SELL') {
    need('symbol', symbol); need('quantity', quantity); need('price', price); forbid('amount', amount)
  } else if (type === 'SPLIT') { // quantity is the ratio: new shares per old share
    need('symbol', symbol); need('quantity', quantity); forbid('price', price); forbid('amount', amount); forbid('fee', fee)
  } else if (type === 'DIVIDEND') {
    need('symbol', symbol); need('amount', amount); forbid('quantity', quantity); forbid('price', price); forbid('fee', fee)
  } else if (type && !errors.type) {
    need('amount', amount); forbid('symbol', symbol); forbid('quantity', quantity); forbid('price', price); forbid('fee', fee)
  }

  if (Object.keys(errors).length) return { errors }
  return { tx: { type: type!, date: date!, symbol, quantity, price, amount, fee, note } }
}

export const txJson = (r: Record<string, string | null>) => ({
  id: Number(r.id), type: r.type, date: r.date, symbol: r.symbol,
  quantity: canonDecimal(r.quantity), price: canonDecimal(r.price), amount: canonDecimal(r.amount),
  fee: canonDecimal(r.fee), note: r.note,
})
const dupKey = (t: Pick<Tx, 'type' | 'date' | 'symbol' | 'quantity' | 'price' | 'amount' | 'fee'>) =>
  [t.type, t.date, t.symbol, canonDecimal(t.quantity), canonDecimal(t.price), canonDecimal(t.amount), canonDecimal(t.fee)].join('|')

const userId = (res: Response) => (res.locals.user as SessionUser).id

async function ownedPortfolio(req: Request, res: Response, client: Pick<PoolClient, 'query'> = pool, lock = false) {
  const id = idParam(req)
  const { rowCount } = await client.query(
    `SELECT 1 FROM portfolios WHERE id = $1 AND user_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, userId(res)])
  if (!rowCount) throw notFound()
  return id
}

// Runs a change in one database transaction with the portfolio row locked, then checks that no sell
// ever exceeds the shares held at that point. Deleting or back-dating a buy can break a later sell,
// so the whole history is checked, not just the new row.
async function mutate<T>(req: Request, res: Response, change: (c: PoolClient, portfolioId: number) => Promise<T>) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const pid = await ownedPortfolio(req, res, client, true)
    const out = await change(client, pid)
    // f restates a trade in today's shares: the product of the ratios of later splits of its symbol.
    // held is in today's shares too; dividing by the sell's f gives the shares held on its date.
    const { rows } = await client.query(
      `SELECT symbol, date, quantity::text, round(held / f + quantity, 8)::text AS held FROM (
         SELECT id, symbol, to_char(trade_date, 'YYYY-MM-DD') AS date, quantity, type, f,
                sum(CASE type WHEN 'BUY' THEN quantity * f ELSE -quantity * f END)
                  OVER (PARTITION BY symbol ORDER BY ${ENGINE_ORDER}) AS held
         FROM (SELECT t.*, coalesce((SELECT numeric_product(s.quantity) FROM transactions s
                 WHERE s.portfolio_id = t.portfolio_id AND s.type = 'SPLIT' AND s.symbol = t.symbol
                   AND s.trade_date > t.trade_date), 1) AS f
               FROM transactions t WHERE portfolio_id = $1 AND type IN ('BUY', 'SELL')) x) t
       WHERE held < 0 AND type = 'SELL' ORDER BY date, id LIMIT 1`, [pid])
    if (rows.length) {
      const r = rows[0]
      throw new HttpError(422, `Selling ${canonDecimal(r.quantity)} ${r.symbol} on ${r.date} exceeds the ${canonDecimal(r.held)} held then`)
    }
    await client.query('UPDATE portfolios SET updated_at = now() WHERE id = $1', [pid])
    await client.query('COMMIT')
    return out
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

const insert = (c: PoolClient, pid: number, t: Tx) => c.query(
  `INSERT INTO transactions (portfolio_id, type, trade_date, symbol, quantity, price, amount, fee, note)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${TX_COLS}`,
  [pid, t.type, t.date, t.symbol, t.quantity, t.price, t.amount, t.fee, t.note])

const UNKNOWN_TICKER = 'Unknown ticker: pick one from the search suggestions'

async function bodyTx(body: unknown): Promise<Tx> {
  const { tx, errors } = validateTx((body ?? {}) as Record<string, unknown>)
  if (errors) throw new HttpError(400, 'Invalid request', errors)
  if (tx!.symbol && !(await lookupInstruments([tx!.symbol])).get(tx!.symbol)) {
    throw new HttpError(400, 'Invalid request', { symbol: UNKNOWN_TICKER })
  }
  return tx!
}

// Mounted under /portfolios/:id (mergeParams), after requireAuth and `owned`.
export const transactionsRouter = Router({ mergeParams: true })
export const pidOf = (res: Response) => res.locals.portfolioId as number
// Costly routes are limited per account, whichever portfolio they run on.
// Guests count per address instead: anyone can make a new guest, so per-guest limits would multiply.
export const perUser = (req: Request, res: Response) => {
  const user = res.locals.user as SessionUser
  return user.guest ? `guest|${req.ip}` : String(user.id)
}

/** Middleware: 404 unless the signed-in user owns portfolio :id. mutate() checks again with the row locked. */
export const owned = async (req: Request, res: Response, next: () => void) => {
  res.locals.portfolioId = await ownedPortfolio(req, res)
  next()
}

// `currencies` gives each symbol's trading currency, which its prices, fees and dividends are in.
transactionsRouter.get('/transactions', async (_req, res) => {
  const pid = pidOf(res)
  const { rows } = await pool.query(
    `SELECT ${TX_COLS} FROM transactions WHERE portfolio_id = $1 ORDER BY trade_date DESC, (type = 'SELL') DESC, id DESC`, [pid])
  const meta = await lookupInstruments(rows.flatMap((r) => (r.symbol ? [r.symbol] : [])))
  const currencies = Object.fromEntries([...meta].map(([s, m]) => [s, m?.currency ?? 'USD']))
  res.json({ transactions: rows.map(txJson), currencies })
})

transactionsRouter.post('/transactions', async (req, res) => {
  const tx = await bodyTx(req.body)
  const row = await mutate(req, res, async (c, pid) => (await insert(c, pid, tx)).rows[0])
  res.status(201).json({ transaction: txJson(row) })
})

// Full replacement: the client sends the whole transaction, as when creating it.
transactionsRouter.put('/transactions/:txId', async (req, res) => {
  const tx = await bodyTx(req.body)
  const txId = idParam(req, 'txId')
  const row = await mutate(req, res, async (c, pid) => {
    const { rows } = await c.query(
      `UPDATE transactions SET type = $3, trade_date = $4, symbol = $5, quantity = $6, price = $7, amount = $8,
         fee = $9, note = $10 WHERE id = $1 AND portfolio_id = $2 RETURNING ${TX_COLS}`,
      [txId, pid, tx.type, tx.date, tx.symbol, tx.quantity, tx.price, tx.amount, tx.fee, tx.note])
    if (!rows.length) throw notFound()
    return rows[0]
  })
  res.json({ transaction: txJson(row) })
})

transactionsRouter.delete('/transactions/:txId', async (req, res) => {
  const txId = idParam(req, 'txId')
  await mutate(req, res, async (c, pid) => {
    const { rowCount } = await c.query('DELETE FROM transactions WHERE id = $1 AND portfolio_id = $2', [txId, pid])
    if (!rowCount) throw notFound()
  })
  res.status(204).end()
})

const CSV_COLUMNS = ['date', 'type', 'symbol', 'quantity', 'price', 'fee', 'amount', 'note'] as const

// Parses and validates the CSV, then marks each row ok, duplicate (same type, date, symbol and
// numbers as an existing transaction or an earlier row) or error.
async function classify(csv: unknown, db: Pick<PoolClient, 'query'>, pid: number) {
  if (typeof csv !== 'string' || !csv.trim()) throw new HttpError(400, 'Invalid request', { csv: 'Paste or upload a CSV file' })
  let parsed: string[][]
  try { parsed = parseCsv(csv) } catch (e) { throw new HttpError(400, 'Invalid request', { csv: (e as Error).message }) }
  const [header = [], ...data] = parsed
  const cols = header.map((h) => h.trim().toLowerCase())
  const unknown = cols.filter((c) => !(CSV_COLUMNS as readonly string[]).includes(c))
  const missing = ['date', 'type'].filter((c) => !cols.includes(c))
  const repeated = cols.filter((c, i) => cols.indexOf(c) !== i)
  if (unknown.length || missing.length || repeated.length) {
    throw new HttpError(400, 'Invalid request', {
      csv: `${missing.length ? `Missing column ${missing.join(', ')}. ` : ''}${unknown.length ? `Unknown column ${unknown.join(', ')}. ` : ''}${repeated.length ? `Repeated column ${repeated.join(', ')}. ` : ''}Expected: ${CSV_COLUMNS.join(',')}`,
    })
  }
  if (data.length > MAX_IMPORT_ROWS) throw new HttpError(400, `Import at most ${MAX_IMPORT_ROWS} rows at a time`)

  const existing = await db.query(`SELECT ${TX_COLS} FROM transactions WHERE portfolio_id = $1`, [pid])
  const seen = new Set(existing.rows.map((r) => dupKey(r as unknown as Tx)))
  const checked = data.map((cells) => (cells.length > cols.length ? null : validateTx(Object.fromEntries(cols.map((c, k) => [c, cells[k]])))))
  // ponytail: looks up new tickers one at a time (cached afterwards); fine for the few dozen in a real import.
  const meta = await lookupInstruments(checked.flatMap((c) => (c?.tx?.symbol ? [c.tx.symbol] : [])))
  const rows = data.map((cells, i) => {
    const line = i + 2 // 1-based, header is line 1
    const { tx, errors } = checked[i] ?? {}
    if (!checked[i]) {
      return { line, status: 'error' as const, errors: { row: `Has ${cells.length} cells but the header has ${cols.length}` } }
    }
    if (errors) return { line, status: 'error' as const, errors }
    if (tx!.symbol && !meta.get(tx!.symbol)) return { line, status: 'error' as const, errors: { symbol: UNKNOWN_TICKER } }
    const key = dupKey(tx!)
    if (seen.has(key)) return { line, status: 'duplicate' as const, transaction: tx! }
    seen.add(key)
    return { line, status: 'ok' as const, transaction: tx! }
  })
  const count = (s: string) => rows.filter((r) => r.status === s).length
  return { rows, summary: { total: rows.length, ok: count('ok'), duplicates: count('duplicate'), errors: count('error') } }
}

// POST { csv, commit?: true }. Without commit it only previews. Commit is all-or-nothing, refused
// while any row has errors, and checks duplicates inside the locked transaction, so two commits of
// the same file at once can't both insert it.
transactionsRouter.post('/transactions/import', rateLimit(30, 60_000, perUser), async (req, res) => {
  if (req.body?.commit !== true) return void res.json(await classify(req.body?.csv, pool, pidOf(res)))
  const result = await mutate(req, res, async (c, p) => {
    const { rows, summary } = await classify(req.body.csv, c, p)
    if (summary.errors) throw new HttpError(400, `${summary.errors} row(s) have errors. Fix them and import again.`)
    for (const r of rows) if (r.status === 'ok') await insert(c, p, r.transaction!)
    return { summary, inserted: summary.ok }
  })
  res.status(201).json(result)
})

transactionsRouter.get('/transactions/export', async (_req, res) => {
  const pid = pidOf(res)
  const { rows } = await pool.query(`SELECT ${TX_COLS} FROM transactions WHERE portfolio_id = $1 ORDER BY ${ENGINE_ORDER}`, [pid])
  const body = toCsv([
    [...CSV_COLUMNS],
    ...rows.map(txJson).map((t) => [t.date, t.type, t.symbol, t.quantity, t.price, t.fee, t.amount, t.note]),
  ])
  res.type('text/csv').attachment(`portfolio-${pid}-transactions.csv`).send(body)
})

/** Runs the engine on a portfolio's whole ledger; null when it has no transactions. */
export async function analyzePortfolio(pid: number, lab?: Lab) {
  const { rows } = await pool.query(`SELECT ${TX_COLS} FROM transactions WHERE portfolio_id = $1 ORDER BY ${ENGINE_ORDER}`, [pid])
  const txs = rows.map(txJson)
  if (!txs.length) return null
  const { rows: [p] } = await pool.query('SELECT base_currency FROM portfolios WHERE id = $1', [pid])
  return analyze({
    baseCurrency: p.base_currency,
    symbols: [...new Set(txs.flatMap((t) => (t.symbol ? [t.symbol] : [])))],
    trades: txs.filter((t) => t.type === 'BUY' || t.type === 'SELL')
      .map((t) => `${t.date},${t.symbol},${t.type},${t.quantity},${t.price},${t.fee}`),
    cash: txs.filter((t) => !['BUY', 'SELL', 'SPLIT'].includes(t.type!))
      .map((t) => `${t.date},${t.type},${t.symbol ?? ''},${t.amount}`),
    splits: txs.filter((t) => t.type === 'SPLIT').map((t) => `${t.date},${t.symbol},${t.quantity}`),
  }, lab)
}

transactionsRouter.get('/analytics', async (_req, res) => {
  const run = await analyzePortfolio(pidOf(res))
  res.json(run ? run.response : { empty: true })
})

// Portfolio lab: frontier, Monte Carlo and stress tests on the current holdings.
transactionsRouter.post('/lab', rateLimit(30, 60_000, perUser), async (req, res) => {
  const lab = labParams(req.body)
  const run = await analyzePortfolio(pidOf(res), lab)
  if (!run) throw new HttpError(400, 'Add transactions before using the lab')
  res.json({ ...run.context, asOf: run.report.asOf, lab: run.report.lab })
})

// Ask InvestEdge: a question about this portfolio, answered from its engine numbers only.
transactionsRouter.post('/ask', rateLimit(50, 86_400_000, perUser), async (req, res) => {
  const question = readQuestion(req.body)
  const run = await analyzePortfolio(pidOf(res), ASK_LAB)
  if (!run) throw new HttpError(400, 'Add transactions before asking a question')
  res.json(await askQuestion(run.response, question))
})

// The Report view as a PDF, rendered by headless Chrome as this user (see pdf.ts).
transactionsRouter.get('/report.pdf', rateLimit(6, 60_000, perUser), async (req, res) => {
  const pid = pidOf(res)
  const { rowCount } = await pool.query('SELECT 1 FROM transactions WHERE portfolio_id = $1 LIMIT 1', [pid])
  if (!rowCount) throw new HttpError(400, 'Add transactions before making a report')
  await sendReportPdf(req, res, `p/${pid}/report`, `InvestEdge portfolio ${pid} report`)
})

// Headlines about the companies still held, weighted by each one's share of the net cost.
transactionsRouter.get('/news', async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT symbol, sum(CASE type WHEN 'BUY' THEN quantity * price ELSE -quantity * price END)::float8 AS cost
     FROM transactions WHERE portfolio_id = $1 AND type IN ('BUY', 'SELL') GROUP BY symbol
     HAVING sum(CASE type WHEN 'BUY' THEN quantity ELSE -quantity END) > 0
     ORDER BY cost DESC`, [pidOf(res)])
  const meta = await lookupInstruments(rows.map((r) => r.symbol))
  // ponytail: cost, not market value, and summed across currencies; close enough to rank headlines.
  const total = rows.reduce((t, r) => t + Math.max(r.cost, 0), 0) || 1
  try {
    res.json(await getNews(rows.map((r) => ({
      symbol: r.symbol, name: meta.get(r.symbol)?.name ?? r.symbol, weight: Math.max(r.cost, 0) / total,
    }))))
  } catch (e) {
    throw new HttpError(502, (e as Error).message)
  }
})
