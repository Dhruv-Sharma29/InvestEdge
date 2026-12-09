import { existsSync } from 'node:fs'
import { createApp } from './app.ts'
import { dbReady } from './db.ts'
import { ENGINE } from './engine.ts'
import { log } from './logger.ts'
import { startAlertChecks } from './modules/alerts.ts'

const PORT = Number(process.env.PORT) || 5055

try {
  await dbReady()
  log('info', 'database ready')
} catch (e) {
  log('warn', 'database unavailable; demo pages still work, accounts will retry', { error: (e as Error).message })
}

startAlertChecks()

createApp().listen(PORT, () => {
  log('info', 'listening', {
    url: `http://localhost:${PORT}`,
    engine: existsSync(ENGINE) ? 'ok' : 'missing: run make -C engine',
    prices: process.env.TWELVEDATA_API_KEY ? 'twelvedata' : 'demo',
  })
})
