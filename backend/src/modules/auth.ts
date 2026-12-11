// Email + password accounts with server-side sessions.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import type { ScryptOptions } from 'node:crypto'
import { Router } from 'express'
import type { NextFunction, Request, Response } from 'express'
import { dbReady, pool } from '../db.ts'
import { Checker, HttpError, PG_UNIQUE_VIOLATION, rateLimit } from '../http.ts'
import { log } from '../logger.ts'
import { SUMMARY, summary } from './snapshots.ts'
import { ENGINE_ORDER, TX_COLS, txJson } from './transactions.ts'

export const COOKIE = 'ie_session'
const SESSION_DAYS = 7
const COOKIE_OPTS = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' } as const
const SCRYPT = { N: 16384, r: 8, p: 1 }
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface SessionUser { id: number; email: string }

const scrypt = (pw: string, salt: Buffer, len: number, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scryptCb(pw, salt, len, opts, (e, key) => (e ? reject(e) : resolve(key))))

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await scrypt(password, salt, 64, SCRYPT)
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, N, r, p, salt, hash] = stored.split('$')
  if (alg !== 'scrypt') return false
  const expected = Buffer.from(hash, 'base64')
  const key = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: +N, r: +r, p: +p })
  return timingSafeEqual(key, expected)
}

// Checked when the email is unknown, so a login takes the same time whether or not the account exists.
const DUMMY_HASH = hashPassword(randomBytes(16).toString('hex'))

const sha256 = (s: string) => createHash('sha256').update(s).digest()

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim())
  }
  return undefined
}

async function startSession(res: Response, userId: number | string): Promise<void> {
  const token = randomBytes(32).toString('base64url')
  await pool.query('DELETE FROM sessions WHERE expires_at < now()')
  await pool.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))`,
    [sha256(token), userId, SESSION_DAYS],
  )
  res.cookie(COOKIE, token, { ...COOKIE_OPTS, maxAge: SESSION_DAYS * 86_400_000 })
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = readCookie(req, COOKIE)
  if (!token) throw new HttpError(401, 'Sign in required')
  await dbReady()
  const { rows } = await pool.query(
    `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  )
  if (!rows.length) throw new HttpError(401, 'Sign in required')
  res.locals.user = { id: Number(rows[0].id), email: rows[0].email } satisfies SessionUser
  next()
}

// Failed sign-ins per address and email; a success clears the count.
const loginLimit = rateLimit(10, 15 * 60_000, (req) => `${req.ip}|${String(req.body?.email ?? '').trim().toLowerCase()}`)
// Account creation per address: enough for a household, too few to farm accounts.
const registerLimit = rateLimit(10, 60 * 60_000)

function credentials(body: unknown, minPassword: number) {
  const c = new Checker()
  const email = c.string(body, 'email', { max: 254 }).toLowerCase()
  c.check(EMAIL.test(email), 'email', 'Enter a valid email address')
  const password = c.string(body, 'password', { min: minPassword, max: 200, trim: false })
  c.done()
  return { email, password }
}

export const authRouter = Router()

authRouter.post('/register', registerLimit, async (req, res) => {
  const { email, password } = credentials(req.body, 10)
  await dbReady()
  let id: string
  try {
    const { rows } = await pool.query('INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [
      email, await hashPassword(password),
    ])
    id = rows[0].id
  } catch (e) {
    if ((e as { code?: string }).code === PG_UNIQUE_VIOLATION) throw new HttpError(409, 'An account with this email already exists')
    throw e
  }
  await startSession(res, id)
  res.status(201).json({ user: { id: Number(id), email } })
})

authRouter.post('/login', loginLimit, async (req, res) => {
  const { email, password } = credentials(req.body, 1)
  await dbReady()
  const { rows } = await pool.query('SELECT id, password_hash FROM users WHERE email = $1', [email])
  const ok = await verifyPassword(password, rows[0]?.password_hash ?? (await DUMMY_HASH))
  if (!rows.length || !ok) throw new HttpError(401, 'Invalid email or password')
  loginLimit.reset(req, res)
  await startSession(res, rows[0].id)
  res.json({ user: { id: Number(rows[0].id), email } })
})

authRouter.post('/logout', async (req, res) => {
  const token = readCookie(req, COOKIE)
  if (token) {
    await dbReady()
    await pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)])
  }
  res.clearCookie(COOKIE, COOKIE_OPTS)
  res.status(204).end()
})

authRouter.get('/me', requireAuth, (_req, res) => {
  res.json({ user: res.locals.user })
})

// Everything stored for this account, as one JSON file: portfolios, their transactions, and saved
// snapshots with their reports. Market prices are shared caches, not account data, so they stay out.
authRouter.get('/me/export', requireAuth, async (_req, res) => {
  const user = res.locals.user as SessionUser
  const [{ rows: [u] }, { rows: portfolios }] = await Promise.all([
    pool.query('SELECT created_at FROM users WHERE id = $1', [user.id]),
    pool.query('SELECT id, name, base_currency, created_at FROM portfolios WHERE user_id = $1 ORDER BY id', [user.id]),
  ])
  const ids = portfolios.map((p) => p.id)
  const [{ rows: txs }, { rows: snaps }, { rows: alerts }, { rows: fired }] = await Promise.all([
    pool.query(`SELECT portfolio_id, ${TX_COLS} FROM transactions WHERE portfolio_id = ANY($1) ORDER BY ${ENGINE_ORDER}`, [ids]),
    pool.query(`SELECT portfolio_id, ${SUMMARY}, report, context FROM analytics_snapshots WHERE portfolio_id = ANY($1) ORDER BY created_at`, [ids]),
    pool.query('SELECT id, portfolio_id, kind, symbol, threshold, created_at FROM alert_rules WHERE portfolio_id = ANY($1) ORDER BY id', [ids]),
    pool.query('SELECT rule_id, fired_at, as_of, value, message FROM alert_events WHERE portfolio_id = ANY($1) ORDER BY fired_at', [ids]),
  ])
  res.attachment('investedge-export.json').json({
    exportedAt: new Date().toISOString(),
    user: { email: user.email, createdAt: u.created_at },
    portfolios: portfolios.map((p) => ({
      name: p.name, baseCurrency: p.base_currency, createdAt: p.created_at,
      transactions: txs.filter((t) => t.portfolio_id === p.id).map((t) => {
        const { id: _, ...tx } = txJson(t)
        return tx
      }),
      snapshots: snaps.filter((s) => s.portfolio_id === p.id).map((s) => ({ ...summary(s), report: { ...s.context, ...s.report } })),
      alerts: alerts.filter((a) => a.portfolio_id === p.id).map((a) => ({
        kind: a.kind, symbol: a.symbol, threshold: a.threshold, createdAt: a.created_at,
        fired: fired.filter((e) => e.rule_id === a.id).map(({ rule_id: _, ...e }) => e),
      })),
    })),
  })
})

// Deletes the account and, by cascade, its sessions, portfolios, transactions and snapshots.
// Asks for the password again so an unattended signed-in browser can't do it.
const deleteLimit = rateLimit(10, 15 * 60_000, (_req, res) => String((res.locals.user as SessionUser).id))
authRouter.delete('/me', requireAuth, deleteLimit, async (req, res) => {
  const c = new Checker()
  const password = c.string(req.body, 'password', { max: 200, trim: false })
  c.done()
  const user = res.locals.user as SessionUser
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [user.id])
  if (!(await verifyPassword(password, rows[0].password_hash))) throw new HttpError(400, 'Invalid request', { password: 'Incorrect password' })
  await pool.query('DELETE FROM users WHERE id = $1', [user.id])
  log('info', 'account deleted', { requestId: res.locals.requestId, userId: user.id })
  res.clearCookie(COOKIE, COOKIE_OPTS)
  res.status(204).end()
})
