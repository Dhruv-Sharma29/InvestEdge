// Email + password accounts with server-side sessions.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import type { ScryptOptions } from 'node:crypto'
import { Router } from 'express'
import type { NextFunction, Request, Response } from 'express'
import type { PoolClient } from 'pg'
import { dbReady, pool } from '../db.ts'
import { Checker, HttpError, PG_UNIQUE_VIOLATION, rateLimit } from '../http.ts'
import { log } from '../logger.ts'
import { appUrl, mailEnabled, sendMail } from '../mail.ts'
import { demoBook } from './demo.ts'
import { SUMMARY, summary } from './snapshots.ts'
import { ENGINE_ORDER, TX_COLS, txJson } from './transactions.ts'

export const COOKIE = 'ie_session'
const SESSION_DAYS = 7
const COOKIE_OPTS = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' } as const
const SCRYPT = { N: 16384, r: 8, p: 1 }
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface SessionUser { id: number; email: string; emailVerified: boolean; guest: boolean }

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
    `SELECT u.id, u.email, u.email_verified_at IS NOT NULL AS verified, u.guest_expires_at IS NOT NULL AS guest
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND (u.guest_expires_at IS NULL OR u.guest_expires_at > now())`,
    [sha256(token)],
  )
  if (!rows.length) throw new HttpError(401, 'Sign in required')
  res.locals.user = { id: Number(rows[0].id), email: rows[0].email, emailVerified: rows[0].verified, guest: rows[0].guest } satisfies SessionUser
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

// ---------- email links ----------

type Purpose = 'verify' | 'reset'
const LINK_HOURS: Record<Purpose, number> = { verify: 48, reset: 1 }
const MAIL_OFF = 'Email is not set up on this server'

async function sendLink(userId: number | string, email: string, purpose: Purpose) {
  const token = randomBytes(32).toString('base64url')
  await pool.query('DELETE FROM email_tokens WHERE expires_at < now() OR (user_id = $1 AND purpose = $2)', [userId, purpose])
  await pool.query(
    `INSERT INTO email_tokens (token_hash, user_id, purpose, expires_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4))`,
    [sha256(token), userId, purpose, LINK_HOURS[purpose]],
  )
  const link = `${appUrl()}/#/${purpose}?token=${token}`
  await sendMail(purpose === 'verify'
    ? { to: email, subject: 'Confirm your InvestEdge email', text: `Confirm this address for your InvestEdge account:\n\n${link}\n\nThe link works once, for ${LINK_HOURS.verify} hours. If you didn't create an account, ignore this email.` }
    : { to: email, subject: 'Reset your InvestEdge password', text: `Choose a new password for your InvestEdge account:\n\n${link}\n\nThe link works once, for ${LINK_HOURS.reset} hour. If you didn't ask for this, ignore this email; your password is unchanged.` })
}

// In the background: the response can't wait on (or reveal) whether an email went out.
const sendLater = (userId: number | string, email: string, purpose: Purpose) =>
  void sendLink(userId, email, purpose).catch((e) => log('error', 'email failed', { purpose, userId, error: (e as Error).message }))

/** Uses a link: deletes it and returns its user id, or null when it's unknown, used or expired. */
async function useLink(client: Pick<PoolClient, 'query'>, token: unknown, purpose: Purpose): Promise<string | null> {
  if (typeof token !== 'string' || !/^[\w-]{20,100}$/.test(token)) return null
  const { rows } = await client.query(
    'DELETE FROM email_tokens WHERE token_hash = $1 AND purpose = $2 AND expires_at > now() RETURNING user_id',
    [sha256(token), purpose])
  return rows[0]?.user_id ?? null
}
const BAD_LINK = 'This link is invalid, already used or expired. Ask for a new one.'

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
  if (mailEnabled()) sendLater(id, email, 'verify')
  res.status(201).json({ user: { id: Number(id), email, emailVerified: false, guest: false } })
})

authRouter.post('/login', loginLimit, async (req, res) => {
  const { email, password } = credentials(req.body, 1)
  await dbReady()
  const { rows } = await pool.query('SELECT id, password_hash, email_verified_at IS NOT NULL AS verified FROM users WHERE email = $1', [email])
  const ok = await verifyPassword(password, rows[0]?.password_hash ?? (await DUMMY_HASH))
  if (!rows.length || !ok) throw new HttpError(401, 'Invalid email or password')
  loginLimit.reset(req, res)
  await startSession(res, rows[0].id)
  res.json({ user: { id: Number(rows[0].id), email, emailVerified: rows[0].verified, guest: false } })
})

// Signing out of a guest account deletes it: nothing could sign back into it anyway.
authRouter.post('/logout', async (req, res) => {
  const token = readCookie(req, COOKIE)
  if (token) {
    await dbReady()
    await pool.query(
      `DELETE FROM users WHERE guest_expires_at IS NOT NULL AND id = (SELECT user_id FROM sessions WHERE token_hash = $1)`, [sha256(token)])
    await pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)])
  }
  res.clearCookie(COOKIE, COOKIE_OPTS)
  res.status(204).end()
})

// ---------- guests ----------

// One click, nothing to fill in: a private account holding the sample portfolio, which the guest can
// change freely and which is deleted after GUEST_HOURS (or at sign-out). Each guest gets its own
// copy, so one guest's edits never show up for another.
const GUEST_HOURS = 24
const guestLimit = rateLimit(10, 60 * 60_000)
authRouter.post('/guest', guestLimit, async (_req, res) => {
  await dbReady()
  const book = await demoBook()
  // ponytail: expired guests are swept when the next one arrives (they can't sign in meanwhile);
  // a timer would also clear them on a server nobody visits.
  await pool.query('DELETE FROM users WHERE guest_expires_at < now()')
  const client = await pool.connect()
  let user, portfolioId
  try {
    await client.query('BEGIN')
    user = (await client.query(
      `INSERT INTO users (email, password_hash, guest_expires_at) VALUES ($1, 'guest', now() + make_interval(hours => $2))
       RETURNING id, email`,
      [`guest-${randomBytes(9).toString('base64url')}@guest.invalid`, GUEST_HOURS])).rows[0]
    portfolioId = Number((await client.query(
      "INSERT INTO portfolios (user_id, name) VALUES ($1, 'Sample portfolio') RETURNING id", [user.id])).rows[0].id)
    const insert = 'INSERT INTO transactions (portfolio_id, type, trade_date, symbol, quantity, price, amount) VALUES ($1, $2, $3, $4, $5, $6, $7)'
    for (const t of book.trades) await client.query(insert, [portfolioId, t.side, t.date, t.symbol, t.qty, t.price.toFixed(8), null])
    for (const [date, type, symbol, amount] of book.cash) await client.query(insert, [portfolioId, type, date, symbol || null, null, null, amount])
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
  await startSession(res, user.id)
  res.status(201).json({ user: { id: Number(user.id), email: user.email, emailVerified: false, guest: true }, portfolioId })
})

authRouter.get('/me', requireAuth, (_req, res) => {
  res.json({ user: res.locals.user })
})

// A fresh verification link for the signed-in user.
const resendLimit = rateLimit(3, 60 * 60_000, (_req, res) => String((res.locals.user as SessionUser).id))
authRouter.post('/verify-email/send', requireAuth, resendLimit, async (_req, res) => {
  const user = res.locals.user as SessionUser
  if (user.emailVerified) return void res.status(204).end()
  if (user.guest) throw new HttpError(400, 'A guest account has no email')
  if (!mailEnabled()) throw new HttpError(503, MAIL_OFF)
  await sendLink(user.id, user.email, 'verify')
  res.status(202).json({ message: `We sent a link to ${user.email}.` })
})

// Opened from the email, maybe in another browser, so it needs no session.
const linkLimit = rateLimit(20, 15 * 60_000)
authRouter.post('/verify-email', linkLimit, async (req, res) => {
  await dbReady()
  const userId = await useLink(pool, req.body?.token, 'verify')
  if (!userId) throw new HttpError(400, BAD_LINK)
  await pool.query('UPDATE users SET email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1', [userId])
  res.json({ verified: true })
})

// The same answer whether or not the account exists, so this can't be used to find accounts.
// Limited per address and per email, so it can't flood someone's inbox.
const resetAddressLimit = rateLimit(5, 15 * 60_000)
const resetEmailLimit = rateLimit(3, 60 * 60_000, (req) => String(req.body?.email ?? '').trim().toLowerCase())
authRouter.post('/password-reset/request', resetAddressLimit, resetEmailLimit, async (req, res) => {
  const c = new Checker()
  const email = c.string(req.body, 'email', { max: 254 }).toLowerCase()
  c.check(EMAIL.test(email), 'email', 'Enter a valid email address')
  c.done()
  if (!mailEnabled()) throw new HttpError(503, MAIL_OFF)
  await dbReady()
  const { rows } = await pool.query('SELECT id FROM users WHERE email = $1 AND guest_expires_at IS NULL', [email])
  if (rows.length) sendLater(rows[0].id, email, 'reset')
  res.status(202).json({ message: `If an account uses ${email}, we sent it a link. It works for ${LINK_HOURS.reset} hour.` })
})

// Sets the new password, signs out every session (one may be the intruder's) and signs in here.
// The link proves the inbox is the user's, so it also verifies the email.
authRouter.post('/password-reset', linkLimit, async (req, res) => {
  const c = new Checker()
  const password = c.string(req.body, 'password', { min: 10, max: 200, trim: false })
  c.done()
  await dbReady()
  const hash = await hashPassword(password)
  const client = await pool.connect()
  let user
  try {
    await client.query('BEGIN')
    const userId = await useLink(client, req.body?.token, 'reset')
    if (!userId) throw new HttpError(400, BAD_LINK)
    user = (await client.query(
      `UPDATE users SET password_hash = $2, email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1 RETURNING id, email`,
      [userId, hash])).rows[0]
    await client.query('DELETE FROM sessions WHERE user_id = $1', [userId])
    await client.query('DELETE FROM email_tokens WHERE user_id = $1 AND purpose = $2', [userId, 'reset'])
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
  log('info', 'password reset', { requestId: res.locals.requestId, userId: Number(user.id) })
  await startSession(res, user.id)
  res.json({ user: { id: Number(user.id), email: user.email, emailVerified: true } })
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
