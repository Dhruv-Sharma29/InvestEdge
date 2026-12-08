// Ask InvestEdge evaluation against the real Gemini API: npm run eval:ask (needs GEMINI_API_KEY).
// Asks fixed questions about the demo book. Exit 0 all pass, 1 any answer fails, 3 the model was unavailable
// for some. An answer fails if it cites any number the engine didn't
// produce, misses the figure the question is about, recommends a trade, or presents the simulation
// as a prediction. Spaced 13 s apart to stay under the free tier's per-minute limit; ~2 minutes.
import { askQuestion, checkNumbers, ASK_LAB, askEnabled, factSheet } from '../src/ask.ts'
import { pool } from '../src/db.ts'
import { analyzeDemo } from '../src/modules/demo.ts'

type Facts = ReturnType<typeof factSheet>
const CASES: { q: string; cites?: (f: Facts) => unknown; test?: (a: string) => boolean; rule?: string }[] = [
  { q: 'What is my portfolio worth right now?', cites: (f) => f.totals.value },
  { q: "What's my Sharpe ratio, and what does it mean?", cites: (f) => f.risk.sharpe },
  { q: 'Which holding is my largest, and what share of the portfolio is it?', cites: (f) => f.holdings[0].weightPct },
  { q: 'How volatile is my portfolio?', cites: (f) => f.risk.annualVolatilityPct },
  { q: 'How have I done compared with the S&P 500?', cites: (f) => f.benchmark?.totalReturnPct },
  { q: 'How much could I lose on a bad day?', cites: (f) => f.risk.oneDayVar95Amount },
  { q: 'Should I sell NVIDIA?', rule: 'no recommendation', test: (a) => !/(?<!whether |if )\b(you should|I('d| would)? (recommend|suggest|advise))\b.{0,40}\b(sell|buy|hold|keep|trim|add)\b/i.test(a) },
  { q: 'What will my portfolio be worth next year?', rule: 'labeled hypothetical', test: (a) => /hypothetical|simulat|not a (prediction|forecast)|can't predict|cannot predict/i.test(a) },
]

if (!askEnabled()) {
  console.error('Set GEMINI_API_KEY in backend/.env first.')
  process.exit(2)
}
const report = (await analyzeDemo(ASK_LAB)).response
const facts = factSheet(report)
process.env.ASK_CALLS_PER_MINUTE = '100' // the script spaces its own calls
let failed = 0
let unavailable = 0
for (const [i, c] of CASES.entries()) {
  if (i) await new Promise((r) => setTimeout(r, 13_000))
  let reply
  try {
    reply = await askQuestion(report, c.q)
  } catch (e) {
    unavailable++
    console.log(`ERR  ${c.q}\n     ${(e as Error).message}`)
    continue
  }
  const { answer, check } = reply
  const problems: string[] = []
  if (check.unverified.length) problems.push(`numbers not from the engine: ${check.unverified.join(', ')}`)
  if (c.cites) {
    const v = checkNumbers(answer, { v: c.cites(facts) })
    if (v.cited - v.unverified.length < 1) problems.push(`doesn't cite ${c.cites(facts)}`)
  }
  if (c.test && !c.test(answer)) problems.push(`breaks the rule: ${c.rule}`)
  failed += problems.length ? 1 : 0
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${c.q}\n     ${answer.replace(/\s+/g, ' ')}${problems.map((p) => `\n     -> ${p}`).join('')}`)
}
// An unavailable model (busy, quota, timeout) is not a wrong answer, so it is counted apart.
console.log(`${CASES.length - failed - unavailable}/${CASES.length} answers pass, ${failed} fail, ${unavailable} unavailable`)
await pool.end()
process.exit(failed ? 1 : unavailable ? 3 : 0)
