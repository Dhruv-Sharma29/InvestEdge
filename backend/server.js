import express from 'express'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getCloses, getNews } from './market.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const ENGINE = process.env.ENGINE_PATH || path.join(here, '../engine/build/investedge-engine')
const DATA = path.join(here, 'data')
const DIST = path.join(here, '../frontend/dist')
const PORT = Number(process.env.PORT) || 5055
const BENCHMARK = process.env.BENCHMARK_SYMBOL || 'SPY'
const BENCHMARK_LABEL = process.env.BENCHMARK_LABEL || 'S&P 500 (SPY)'

// The engine is a fixed binary; nothing from the request reaches its path or arguments.
function runEngine(input) {
  return new Promise((resolve, reject) => {
    const child = spawn(ENGINE, [], { timeout: 10_000 })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(err.trim() || `engine exited with ${code}`))
      try { resolve(JSON.parse(out)) } catch (e) { reject(e) }
    })
    child.stdin.end(input)
  })
}

const readData = (name) => readFile(path.join(DATA, name), 'utf8').then((s) => s.trim())

async function loadBook() {
  const [securities, trades] = await Promise.all([readData('securities.csv'), readData('trades.csv')])
  const rows = securities.split('\n').slice(1).map((l) => l.split(','))
  return {
    securities, trades,
    symbols: rows.map((r) => r[0]),
    names: rows.map((r) => r[1]),
    sectorOrder: [...new Set(rows.map((r) => r[2]))],
  }
}

const app = express()

app.get('/api/portfolio', async (_req, res) => {
  try {
    const book = await loadBook()
    const { source, warning, closes } = await getCloses([...book.symbols, BENCHMARK])
    const prices = closes.map((c) => `${c.date},${c.symbol},${c.close}`).join('\n')
    const report = await runEngine(
      `#securities\n${book.securities}\n#trades\n${book.trades}\n#benchmark\nsymbol\n${BENCHMARK}\n` +
        `#prices\ndate,symbol,close\n${prices}\n`,
    )
    res.json({ source, warning, sectorOrder: book.sectorOrder, benchmarkLabel: BENCHMARK_LABEL, ...report })
  } catch (e) {
    console.error('[portfolio]', e.message)
    res.status(500).json({ error: e.message })
  }
})

app.get('/api/news', async (_req, res) => {
  try {
    const { names } = await loadBook()
    res.json(await getNews(names))
  } catch (e) {
    console.error('[news]', e.message)
    res.status(502).json({ error: e.message })
  }
})

app.get('/api/health', (_req, res) => res.json({ ok: true, engine: existsSync(ENGINE) }))

if (existsSync(DIST)) app.use(express.static(DIST))

app.listen(PORT, () => {
  console.log(`InvestEdge API on http://localhost:${PORT}`)
  if (!existsSync(ENGINE)) console.warn(`Engine not built at ${ENGINE}. Run: make -C engine`)
  if (!process.env.TWELVEDATA_API_KEY) console.log('No TWELVEDATA_API_KEY: serving simulated demo prices')
})
