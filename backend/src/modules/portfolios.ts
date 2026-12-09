// Portfolio CRUD. Every query is scoped by the signed-in user's id; another user's
// portfolio answers 404, never 403, so its existence isn't revealed.
import { Router } from 'express'
import type { Response } from 'express'
import { pool } from '../db.ts'
import { CURRENCIES } from '../market.ts'
import { Checker, HttpError, idParam, notFound, PG_UNIQUE_VIOLATION } from '../http.ts'
import { requireAuth } from './auth.ts'
import type { SessionUser } from './auth.ts'
import { alertsRouter } from './alerts.ts'
import { snapshotsRouter } from './snapshots.ts'
import { owned, transactionsRouter } from './transactions.ts'

const COLS = 'id, name, base_currency, created_at, updated_at'
const toJson = (r: Record<string, unknown>) => ({
  id: Number(r.id), name: r.name, baseCurrency: r.base_currency, createdAt: r.created_at, updatedAt: r.updated_at,
})
const userId = (res: Response) => (res.locals.user as SessionUser).id
const duplicateName = (e: unknown) => {
  if ((e as { code?: string }).code === PG_UNIQUE_VIOLATION) return new HttpError(409, 'You already have a portfolio with this name')
  return e
}

export const portfoliosRouter = Router()
portfoliosRouter.use(requireAuth)

portfoliosRouter.get('/', async (_req, res) => {
  const { rows } = await pool.query(`SELECT ${COLS} FROM portfolios WHERE user_id = $1 ORDER BY created_at, id`, [userId(res)])
  res.json({ portfolios: rows.map(toJson) })
})

portfoliosRouter.post('/', async (req, res) => {
  const c = new Checker()
  const name = c.string(req.body, 'name', { max: 100 })
  const currency = req.body?.baseCurrency ?? 'USD'
  c.check((CURRENCIES as readonly unknown[]).includes(currency), 'baseCurrency', `Use one of ${CURRENCIES.join(', ')}`)
  c.done()
  try {
    const { rows } = await pool.query(
      `INSERT INTO portfolios (user_id, name, base_currency) VALUES ($1, $2, $3) RETURNING ${COLS}`,
      [userId(res), name, currency],
    )
    res.status(201).json({ portfolio: toJson(rows[0]) })
  } catch (e) {
    throw duplicateName(e)
  }
})

portfoliosRouter.get('/:id', async (req, res) => {
  const { rows } = await pool.query(`SELECT ${COLS} FROM portfolios WHERE id = $1 AND user_id = $2`, [idParam(req), userId(res)])
  if (!rows.length) throw notFound()
  res.json({ portfolio: toJson(rows[0]) })
})

// Only the name is editable. The base currency is fixed: deposits and withdrawals are recorded in it.
portfoliosRouter.patch('/:id', async (req, res) => {
  const id = idParam(req)
  const c = new Checker()
  const name = c.string(req.body, 'name', { max: 100 })
  c.done()
  try {
    const { rows } = await pool.query(
      `UPDATE portfolios SET name = $3, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING ${COLS}`,
      [id, userId(res), name],
    )
    if (!rows.length) throw notFound()
    res.json({ portfolio: toJson(rows[0]) })
  } catch (e) {
    throw duplicateName(e)
  }
})

portfoliosRouter.delete('/:id', async (req, res) => {
  const { rowCount } = await pool.query('DELETE FROM portfolios WHERE id = $1 AND user_id = $2', [idParam(req), userId(res)])
  if (!rowCount) throw notFound()
  res.status(204).end()
})

// Every sub-resource checks ownership first, so someone else's portfolio is a 404 whatever the
// request says. The routes above scope their own queries by user.
portfoliosRouter.use('/:id', owned)
portfoliosRouter.use('/:id/snapshots', snapshotsRouter)
portfoliosRouter.use('/:id/alerts', alertsRouter)
portfoliosRouter.use('/:id', transactionsRouter)
