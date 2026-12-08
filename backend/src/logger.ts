// Structured logging: one JSON object per line on stdout. Never log bodies, cookies or passwords.
type Level = 'debug' | 'info' | 'warn' | 'error'
const QUIET = process.env.LOG_LEVEL === 'silent'

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  if (QUIET) return
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields })
  if (level === 'error' || level === 'warn') console.error(line)
  else console.log(line)
}
