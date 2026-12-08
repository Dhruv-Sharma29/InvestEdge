// Postgres pool and a minimal forward-only migration runner (plain SQL files, applied in name order).
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'
import { log } from './logger.ts'

export const DATABASE_URL =
  process.env.DATABASE_URL || 'postgres://investedge:investedge_dev@127.0.0.1:5432/investedge'

export const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10, connectionTimeoutMillis: 3000 })
pool.on('error', (err) => log('error', 'idle database client error', { error: err.message }))

const MIGRATIONS = path.join(import.meta.dirname, '../db/migrations')

let ready: Promise<unknown> | null = null
/** Applies pending migrations once. If the database was down, the next call tries again. */
export function dbReady(): Promise<unknown> {
  ready ??= migrate().catch((e) => {
    ready = null
    throw e
  })
  return ready
}

export async function migrate(): Promise<string[]> {
  const client = await pool.connect()
  try {
    // One migrator at a time, even with several app instances starting together.
    await client.query('SELECT pg_advisory_lock(727274)')
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name))
    const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort()
    const applied: string[] = []
    for (const file of files.filter((f) => !done.has(f))) {
      const sql = await readFile(path.join(MIGRATIONS, file), 'utf8')
      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file])
        await client.query('COMMIT')
        applied.push(file)
      } catch (e) {
        await client.query('ROLLBACK')
        throw new Error(`migration ${file} failed: ${(e as Error).message}`)
      }
    }
    return applied
  } finally {
    await client.query('SELECT pg_advisory_unlock(727274)').catch(() => {})
    client.release()
  }
}
