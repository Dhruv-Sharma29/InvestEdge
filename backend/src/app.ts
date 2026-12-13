import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import { dbReady, pool } from './db.ts'
import { ENGINE } from './engine.ts'
import { errorHandler, HttpError, notFound } from './http.ts'
import { log } from './logger.ts'
import { authRouter } from './modules/auth.ts'
import { demoRouter } from './modules/demo.ts'
import { marketRouter } from './modules/market.ts'
import { askEnabled, askModel } from './ask.ts'
import { mailEnabled } from './mail.ts'
import { creditsLeft, marketStatus, provider } from './market.ts'
import { portfoliosRouter } from './modules/portfolios.ts'

const DIST = path.join(import.meta.dirname, '../../frontend/dist')
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

// Since the process started; /health reports them for a quick look without a log search.
const counts = { requests: 0, serverErrors: 0 }

function requestLog(req: Request, res: Response, next: NextFunction) {
  const start = performance.now()
  res.locals.requestId = randomUUID()
  res.setHeader('X-Request-Id', res.locals.requestId)
  const reqPath = req.path // captured now: mounted routers rewrite req.path
  if (reqPath.startsWith('/api')) {
    res.on('finish', () => {
      counts.requests++
      if (res.statusCode >= 500) counts.serverErrors++
      log('info', 'request', {
        requestId: res.locals.requestId, method: req.method, path: reqPath, status: res.statusCode,
        ms: Math.round(performance.now() - start), userId: res.locals.user?.id,
      })
    })
  }
  next()
}

// CSRF defense for cookie auth: state-changing requests must be JSON and, when a browser sends
// an Origin header, come from this same host. HTML forms can't send JSON cross-site.
function sameOriginJson(req: Request, _res: Response, next: NextFunction) {
  if (SAFE_METHODS.has(req.method)) return next()
  const origin = req.get('origin')
  if (origin) {
    let host = ''
    try { host = new URL(origin).host } catch { /* "null" or garbage: treat as cross-origin */ }
    if (host !== req.get('host')) throw new HttpError(403, 'Cross-origin request blocked')
  }
  if (Number(req.get('content-length') ?? 0) > 0 && !req.is('application/json')) {
    throw new HttpError(415, 'Send a JSON body (Content-Type: application/json)')
  }
  next()
}

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  // "1" means one proxy hop and must be a number: as a string Express reads it as an address to trust.
  const proxy = process.env.TRUST_PROXY
  if (proxy) app.set('trust proxy', /^\d+$/.test(proxy) ? Number(proxy) : proxy)
  app.use(requestLog)
  app.use('/api', sameOriginJson)
  app.use(express.json({ limit: '1mb' })) // room for a CSV import of a few thousand rows

  const v1 = express.Router()
  v1.get('/health', async (_req, res) => {
    let database = 'ok'
    try { await dbReady(); await pool.query('SELECT 1') } catch { database = 'unavailable' }
    const market = { provider: provider().name, creditsLeftThisMinute: creditsLeft(), ...marketStatus }
    const ask = { provider: askEnabled() ? 'gemini' : 'off', model: askModel() }
    const mail = !mailEnabled() ? 'off' : process.env.SMTP_URL ? 'smtp' : 'log'
    const engine = existsSync(ENGINE)
    const ok = engine && database === 'ok'
    // 503 when the app can't serve analytics, so an uptime monitor pointed here alerts.
    res.status(ok ? 200 : 503).json({
      ok, engine, database, market, ask, mail,
      uptimeSeconds: Math.round(process.uptime()), memoryMb: Math.round(process.memoryUsage.rss() / 2 ** 20), ...counts,
    })
  })
  v1.use('/auth', authRouter)
  v1.use('/portfolios', portfoliosRouter)
  v1.use('/demo', demoRouter)
  v1.use('/market', marketRouter)
  app.use('/api/v1', v1)
  app.use('/api', () => { throw notFound() })

  if (existsSync(DIST)) app.use(express.static(DIST))
  app.use(errorHandler)
  return app
}
