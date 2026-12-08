import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rankNews } from '../src/market.ts'

const now = Date.parse('2026-12-08T12:00:00Z')
const holdings = [
  { symbol: 'NVDA', name: 'NVIDIA Corp.', weight: 0.6 },
  { symbol: 'AAPL', name: 'Apple Inc.', weight: 0.3 },
  { symbol: 'XOM', name: 'Exxon Mobil Corp.', weight: 0.1 },
]
const art = (title: string, extra: Record<string, string> = {}) =>
  ({ title, url: `https://x/${title}`, publishedAt: '2026-12-08T10:00:00Z', source: 'Wire', ...extra })

test('headlines are attributed to holdings and ranked by weight, title match and age', () => {
  const out = rankNews([
    art('Exxon Mobil raises its dividend'),
    art('NVIDIA unveils a new chip'),
    art('Markets drift; Apple slips', { publishedAt: '2026-12-02T10:00:00Z' }), // 3 halvings old
    art('Chip stocks rally', { summary: 'Shares of Nvidia and Apple rose.' }),
    art('Applesauce prices soar'), // not "Apple" as a word
    art('XOM and peers gain on oil'),
  ], holdings, now)
  assert.deepEqual(out.map((a) => a.title), [
    'NVIDIA unveils a new chip', // 0.6
    'Chip stocks rally',         // (0.6 + 0.3) x 0.5 = 0.45
    'Exxon Mobil raises its dividend', // 0.1
    'XOM and peers gain on oil', // 0.1 (same score: stable order)
    'Markets drift; Apple slips', // 0.3 x 0.5^3 ≈ 0.04
  ])
  assert.deepEqual(out[1].about, ['NVDA', 'AAPL'])
})

test('near-identical headlines from several outlets become one story', () => {
  const out = rankNews([
    art('Apple to invest $500 billion in US manufacturing - Reuters', { source: 'Reuters' }),
    art('Apple to invest $500 billion in U.S. manufacturing', { source: 'CNBC' }),
    art('Apple will invest $500 billion in US manufacturing', { source: 'Reuters' }),
    art('Apple sued over battery claims', { source: 'CNBC' }),
  ], holdings, now)
  assert.equal(out.length, 2)
  assert.equal(out[0].source, 'Reuters')
  assert.deepEqual(out[0].alsoIn, ['CNBC'])
})
