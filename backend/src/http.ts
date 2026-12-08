// Errors and input validation shared by every route.
import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express'
import { log } from './logger.ts'

export class HttpError extends Error {
  status: number
  details?: Record<string, string>
  constructor(status: number, message: string, details?: Record<string, string>) {
    super(message)
    this.status = status
    this.details = details
  }
}

export const badRequest = (details: Record<string, string>) => new HttpError(400, 'Invalid request', details)
export const notFound = () => new HttpError(404, 'Not found')

/** Collects per-field errors so a client gets all of them at once. */
export class Checker {
  errors: Record<string, string> = {}
  string(body: unknown, field: string, { min = 1, max = 200, trim = true } = {}): string {
    const raw = (body as Record<string, unknown> | null)?.[field]
    if (typeof raw !== 'string') { this.errors[field] = 'Required'; return '' }
    const v = trim ? raw.trim() : raw
    if (v.length < min) this.errors[field] = min === 1 ? 'Required' : `Must be at least ${min} characters`
    else if (v.length > max) this.errors[field] = `Must be at most ${max} characters`
    return v
  }
  check(ok: boolean, field: string, message: string): void {
    if (!ok && !this.errors[field]) this.errors[field] = message
  }
  done(): void {
    if (Object.keys(this.errors).length) throw badRequest(this.errors)
  }
}

export function idParam(req: Request, name = 'id'): number {
  const v = Number(req.params[name])
  if (!Number.isSafeInteger(v) || v <= 0) throw notFound()
  return v
}

/** Postgres error codes we turn into client errors. */
export const PG_UNIQUE_VIOLATION = '23505'
const DB_DOWN = new Set(['ECONNREFUSED', 'ENOTFOUND', '57P03', '3D000', '28P01'])

export const errorHandler: ErrorRequestHandler = (err, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { message: err.message, details: err.details } })
    return
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: { message: 'Malformed JSON body' } })
    return
  }
  if (DB_DOWN.has(err?.code)) {
    log('error', 'database unavailable', { requestId: res.locals.requestId, code: err.code })
    res.status(503).json({ error: { message: 'Database unavailable', requestId: res.locals.requestId } })
    return
  }
  log('error', 'unhandled error', { requestId: res.locals.requestId, path: req.path, error: String(err?.stack ?? err) })
  res.status(500).json({ error: { message: 'Internal server error', requestId: res.locals.requestId } })
}
