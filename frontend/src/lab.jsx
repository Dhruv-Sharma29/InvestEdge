// Portfolio lab: efficient frontier, Monte Carlo and stress tests, all computed by the engine from past
// daily returns. It illustrates that history; it is never a forecast or a recommendation.
import { useEffect, useState } from 'react'
import { GRAPHITE, Legend, LineChart, Scatter, SLOTS } from './charts.jsx'
import * as f from './format.js'
import { api, Card, Field, Signed, Tile } from './ui.jsx'

// Scatter marks share the plot, so they take the first three slots: the only ones that pass the all-pairs check.
const MARKS = [['current', 'Current mix', SLOTS[0]], ['minVariance', 'Minimum variance', SLOTS[1]], ['maxSharpe', 'Best Sharpe', SLOTS[2]]]
const BANDS = [
  { key: 'p95', label: '95th percentile', color: GRAPHITE, width: 1 },
  { key: 'p75', label: '75th', color: SLOTS[0], width: 1 },
  { key: 'p50', label: 'Median', color: SLOTS[0], width: 2.5 },
  { key: 'p25', label: '25th', color: SLOTS[0], width: 1 },
  { key: 'p5', label: '5th percentile', color: GRAPHITE, width: 1 },
]

export function Lab({ url, p }) {
  const sectors = p.sectors.map((s) => s.sector).filter((s) => s !== 'Cash')
  const [form, setForm] = useState({
    maxWeight: String(Math.max(40, Math.ceil(100 / Math.max(p.holdings.length, 1)))),
    paths: '2000', horizonDays: '252', seed: '1', market: '-20', sector: '-25',
  })
  const [res, setRes] = useState(null)
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)

  const run = async (e) => {
    e?.preventDefault()
    setBusy(true)
    setErr(null)
    try {
      setRes(await api('POST', url, {
        maxWeight: Number(form.maxWeight) / 100, paths: Number(form.paths),
        horizonDays: Number(form.horizonDays), seed: Number(form.seed),
        shocks: [
          { scope: 'market', move: Number(form.market) / 100 },
          ...sectors.map((target) => ({ scope: 'sector', target, move: Number(form.sector) / 100 })),
        ].slice(0, 10),
      }))
    } catch (e2) {
      setErr(e2)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => { run() }, []) // first run with the defaults

  const fieldError = (key) => {
    const d = err?.details ?? {}
    if (key === 'market') return d['shocks[0]']
    if (key === 'sector') return Object.entries(d).find(([k]) => k.startsWith('shocks[') && k !== 'shocks[0]')?.[1]
    if (key === 'maxWeight' && d.maxWeight) return 'Must be a number from 5 to 100' // the API takes a fraction
    return d[key]
  }
  const input = (key, label, hint) => (
    <Field id={`lab-${key}`} label={label} error={fieldError(key)} hint={hint}>
      <input id={`lab-${key}`} type="number" inputMode="decimal" value={form[key]} aria-invalid={!!fieldError(key)}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </Field>
  )
  const L = res?.lab

  return (
    <>
      <Card title="Portfolio lab">
        <p className="muted small note">
          Everything here is built from your current holdings' past daily returns. It shows what that history
          implies, not what will happen, and none of it is advice.
        </p>
        <form className="form tx-form" onSubmit={run} noValidate>
          <div className="form-grid">
            {input('maxWeight', 'Max weight per holding (%)', 'Frontier cap, long only')}
            {input('paths', 'Simulated paths', '100 to 10,000')}
            {input('horizonDays', 'Horizon (trading days)', '252 ≈ one year')}
            {input('seed', 'Random seed', 'Same seed, same result')}
            {input('market', 'Market shock (%)', 'Each holding moves by its beta')}
            {input('sector', 'Sector shock (%)', 'Applied to each sector in turn')}
          </div>
          <div><button className="btn primary" disabled={busy}>{busy ? 'Running…' : 'Run'}</button></div>
        </form>
        {err && !Object.keys(err.details ?? {}).length && <div className="banner" role="alert">{err.message}</div>}
        {!L && !err && <p className="muted">Running…</p>}
        {L?.reason && <p role="status">{L.reason}</p>}
        {L && !L.reason && (
          <p className="muted small">
            {L.days} trading days of returns, {f.date(L.from)} to {f.date(L.to)}. Returns and volatility are annualized;
            Sharpe uses a 0% risk-free rate.
          </p>
        )}
      </Card>
      {L && !L.reason && <LabResults lab={L} />}
    </>
  )
}

function LabResults({ lab: L }) {
  const end = L.monteCarlo.bands.at(-1)
  return (
    <>
      <div className="tiles tiles-3">
        {MARKS.map(([key, label]) => (
          <Tile key={key} label={label} value={`${f.pct(L[key].return, 1)} a year`}
            sub={`Volatility ${f.pct(L[key].vol, 1)} · Sharpe ${L[key].sharpe.toFixed(2)}`} />
        ))}
      </div>

      <Card title="Efficient frontier" aside={<Legend kind="rect" items={[{ label: 'Frontier', color: GRAPHITE, kind: 'line' }, ...MARKS.map(([, label, color]) => ({ label, color }))]} />}>
        <Scatter height={280} label="Efficient frontier: annualized return against volatility"
          line={L.frontier.map((q) => ({ x: q.vol, y: q.return }))}
          marks={MARKS.map(([key, label, color]) => ({ label, color, x: L[key].vol, y: L[key].return }))}
          xFormat={(v) => f.pct(v, 0)} yFormat={(v) => f.pct(v, 0)} xLabel="Volatility" yLabel="Return" />
        <p className="muted small note">
          Each point on the line is the lowest-volatility mix of your holdings for its return, with no shorting and
          at most {f.pct(L.maxWeight, 0)} in any one holding. Cash is left out of these mixes.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Holding</th><th className="r">Return</th><th className="r">Volatility</th><th className="r">Beta</th>
                {MARKS.map(([key, label]) => <th key={key} className="r">{label}</th>)}</tr>
            </thead>
            <tbody>
              {L.assets.map((a, i) => (
                <tr key={a.symbol}>
                  <td><div className="sym">{a.symbol}</div><div className="muted small">{a.sector}</div></td>
                  <td className="r num">{f.pct(a.meanReturn, 1)}</td>
                  <td className="r num">{f.pct(a.vol, 1)}</td>
                  <td className="r num">{a.beta.toFixed(2)}</td>
                  {MARKS.map(([key]) => <td key={key} className="r num">{f.pct(L[key].weights[i], 1)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title={`Monte Carlo: ${L.monteCarlo.paths.toLocaleString()} paths over ${L.monteCarlo.horizon} trading days`}
        aside={<Legend items={[{ label: 'Median', color: SLOTS[0], width: 3 }, { label: '25th to 75th', color: SLOTS[0], width: 1 }, { label: '5th and 95th', color: GRAPHITE }]} />}>
        <div className="tiles tiles-3">
          <Tile label="Median outcome" value={f.money0(end.p50)} sub={`Starting from ${f.money0(L.monteCarlo.start)}`} />
          <Tile label="Bad case (5th percentile)" value={f.money0(end.p5)} sub="1 path in 20 ends lower" />
          <Tile label="Chance of a loss" value={f.pct(L.monteCarlo.probLoss, 1)} sub="Paths ending below the start" />
        </div>
        <LineChart data={L.monteCarlo.bands} series={BANDS} height={260} xKey="day" xFormat={(d) => `Day ${d}`}
          yFormat={f.moneyCompact} tipFormat={f.money0} label="Simulated portfolio value percentiles by trading day" />
        <p className="muted small note">
          Hypothetical. Each path replays randomly drawn past days of your current mix (cash earning 0%), so it
          assumes the future looks like that history. It is not a prediction.
        </p>
      </Card>

      <Card title="Stress tests">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Scenario</th><th>When</th><th className="r">Portfolio move</th><th className="r">Profit / loss</th></tr></thead>
            <tbody>
              {L.stress.historical.map((s) => (
                <tr key={s.days}>
                  <td>Worst {s.days === 1 ? 'day' : `${s.days} trading days`} in the price history</td>
                  <td className="num">{f.date(s.from)} – {f.date(s.to)}</td>
                  <td className="r"><Signed v={s.return} fmt={(v) => f.signedPct(v, 1)} /></td>
                  <td className="r"><Signed v={s.pnl} /></td>
                </tr>
              ))}
              {L.stress.scenarios.map((s, i) => (
                <tr key={i}>
                  <td>{s.scope === 'market' ? 'Market' : s.target} falls {f.pct(-s.move, 0)}{s.scope === 'market' ? ' (× each beta)' : ''}</td>
                  <td className="muted">Hypothetical</td>
                  <td className="r"><Signed v={s.return} fmt={(v) => f.signedPct(v, 1)} /></td>
                  <td className="r"><Signed v={s.pnl} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Correlation of daily returns">
        <div className="table-wrap">
          <table>
            <thead><tr><th /> {L.assets.map((a) => <th key={a.symbol} className="r">{a.symbol}</th>)}</tr></thead>
            <tbody>
              {L.assets.map((a, i) => (
                <tr key={a.symbol}>
                  <th scope="row">{a.symbol}</th>
                  {L.correlation[i].map((c, j) => (
                    <td key={j} className="r num" style={{ background: `color-mix(in srgb, var(--accent) ${(Math.max(c, 0) * 30).toFixed(0)}%, transparent)` }}>{c.toFixed(2)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  )
}
