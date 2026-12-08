// Email + password accounts with server-side sessions.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import type { ScryptOptions } from 'node:crypto'
import { Router } from 'express'
import type { NextFunction, Request, Response } from 'express'
import { dbReady, pool } from '../db.ts'
import { Checker, HttpError, PG_UNIQUE_VIOLATION } from '../http.ts'

export const COOKIE = 'ie_session'
const SESSION_DAYS = 7
const SECURE_COOKIE = process.env.NODE_ENV === 'production'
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

function readCookie(req: Request, name: string): string | undefined {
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
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: SECURE_COOKIE, path: '/', maxAge: SESSION_DAYS * 86_400_000,
  })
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

// ponytail: in-memory and per process; move to Postgres or Redis if the API runs on several instances.
const attempts = new Map<string, { count: number; resetAt: number }>()
const MAX_ATTEMPTS = 10
const WINDOW_MS = 15 * 60_000
function throttle(key: string): void {
  const now = Date.now()
  if (attempts.size > 10_000) for (const [k, a] of attempts) if (a.resetAt < now) attempts.delete(k)
  const a = attempts.get(key)
  if (!a || a.resetAt < now) attempts.set(key, { count: 1, resetAt: now + WINDOW_MS })
  else if (++a.count > MAX_ATTEMPTS) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.')
}

function credentials(body: unknown, minPassword: number) {
  const c = new Checker()
  const email = c.string(body, 'email', { max: 254 }).toLowerCase()
  c.check(EMAIL.test(email), 'email', 'Enter a valid email address')
  const password = c.string(body, 'password', { min: minPassword, max: 200, trim: false })
  c.done()
  return { email, password }
}

export const authRouter = Router()

authRouter.post('/register', async (req, res) => {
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

authRouter.post('/login', async (req, res) => {
  const { email, password } = credentials(req.body, 1)
  const key = `${req.ip}|${email}`
  throttle(key)
  await dbReady()
  const { rows } = await pool.query('SELECT id, password_hash FROM users WHERE email = $1', [email])
  const ok = await verifyPassword(password, rows[0]?.password_hash ?? (await DUMMY_HASH))
  if (!rows.length || !ok) throw new HttpError(401, 'Invalid email or password')
  attempts.delete(key)
  await startSession(res, rows[0].id)
  res.json({ user: { id: Number(rows[0].id), email } })
})

authRouter.post('/logout', async (req, res) => {
  const token = readCookie(req, COOKIE)
  if (token) {
    await dbReady()
    await pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)])
  }
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: SECURE_COOKIE, path: '/' })
  res.status(204).end()
})

authRouter.get('/me', requireAuth, (_req, res) => {
  res.json({ user: res.locals.user })
})
