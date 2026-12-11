// Performance and risk report: one printable sheet built from the same analytics as the dashboard.
// "Download PDF" renders it on the server (headless Chrome); "Save as PDF" is the browser's print dialog.
// Print styles in styles.css lay it out on A4 either way.
// A period (#/report?from=2026-01-01) always ends at the latest price date: holdings, sectors and risk are
// only known as of today, so those stay full-history and say so.
import { useEffect, useState } from 'react'
import { C, Legend, LineChart } from './charts.jsx'
import * as f from './format.js'
import { ActivityTable, Signed, Tile } from './ui.jsx'

const monthsBefore = (iso, months) => {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() - months)
  return d.toISOString().slice(0, 10)
}
const PERIODS = [
  ['full', 'Full history', () => null],
  ['ytd', 'Year to date', (end) => `${end.slice(0, 4)}-01-01`],
  ['12m', 'Last 12 months', (end) => monthsBefore(end, 12)],
  ['6m', 'Last 6 months', (end) => monthsBefore(end, 6)],
  ['3m', 'Last 3 months', (end) => monthsBefore(end, 3)],
]
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Rows from the baseline on: the last row dated on or before `from` (or the first row). */
const fromBaseline = (rows, from) => {
  if (!from) return rows
  return rows.slice(Math.max(rows.findLastIndex((x) => x.date <= from), 0))
}

function PeriodPicker({ from, end, first, href }) {
  const preset = PERIODS.find(([, , start]) => start(end) === from)?.[0]
  const [custom, setCustom] = useState(!preset)
  const choice = custom ? 'custom' : preset ?? 'full'
  const go = (start) => { location.hash = start ? `${href}?from=${start}` : href }
  return (
    <div className="period">
      <div className="field">
        <label htmlFor="report-period">Period</label>
        <select id="report-period" value={choice} onChange={(e) => {
          const k = e.target.value
          setCustom(k === 'custom')
          if (k !== 'custom') go(PERIODS.find(([key]) => key === k)[2](end))
        }}>
          {PERIODS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          <option value="custom">Custom start</option>
        </select>
      </div>
      {choice === 'custom' && (
        <div className="field">
          <label htmlFor="report-from">Start date</label>
          <input id="report-from" type="date" min={first} max={end} defaultValue={from ?? first}
            onChange={(e) => ISO_DATE.test(e.target.value) && go(e.target.value)} />
        </div>
      )}
    </div>
  )
}

export function Report({ p, name, pid, from: rawFrom }) {
  const t = p.totals
  const r = p.risk
  const b = p.benchmark
  const generated = new Date()
  const from = rawFrom && ISO_DATE.test(rawFrom) && rawFrom < p.asOf ? rawFrom : null
  const href = pid ? `#/p/${pid}/report` : '#/report'
  const pdf = `${pid ? `/api/v1/portfolios/${pid}/report.pdf` : '/api/v1/demo/report.pdf'}${from ? `?from=${from}` : ''}`

  // The period, measured from the baseline point so the first day's change counts.
  const series = fromBaseline(p.series, from)
  const [s0, s1] = [series[0], series.at(-1)]
  const start = from ? s0.date : p.series[0].date
  const gain = (s1.value - s0.value) - (s1.contributions - s0.contributions)
  const perf = b ? fromBaseline(b.performance, from) : []
  const rebased = perf.map((d) => ({
    date: d.date, portfolio: (1 + d.portfolio) / (1 + perf[0].portfolio) - 1, benchmark: (1 + d.benchmark) / (1 + perf[0].benchmark) - 1,
  }))
  const twr = b ? rebased.at(-1).portfolio : from ? null : r.totalReturn
  const activity = from ? p.activity.filter((a) => a.date > s0.date) : p.activity
  const sum = (rows, pick) => rows.reduce((acc, a) => acc + (pick(a) ?? 0), 0)
  const realized = from ? sum(activity, (a) => a.realized) : t.realized
  const dividends = from ? sum(activity, (a) => (a.side === 'DIVIDEND' ? a.amount : 0)) : t.dividends
  const fees = from ? sum(activity, (a) => (a.side === 'FEE' ? a.amount : a.fee)) : t.fees
  const periodText = `${f.date(start)} to ${f.date(p.asOf)}`

  // The PDF's suggested file name comes from the page title.
  useEffect(() => {
    let saved
    const before = () => { saved = document.title; document.title = `${name} report ${start} to ${p.asOf}` }
    const after = () => { if (saved) document.title = saved }
    addEventListener('beforeprint', before)
    addEventListener('afterprint', after)
    return () => { removeEventListener('beforeprint', before); removeEventListener('afterprint', after) }
  }, [name, start, p.asOf])

  const held = p.sectorOrder.map((s) => p.sectors.find((x) => x.sector === s)).filter(Boolean)
  const sectorTotal = held.reduce((a, s) => a + s.value, 0) || 1
  const riskRows = [
    ['Annualized volatility', f.pct(r.annVol, 1), 'Standard deviation of daily returns × √252'],
    ['Sharpe ratio', r.sharpe.toFixed(2), 'Annualized return over volatility, risk-free rate 0'],
    ['Sortino ratio', r.sortino.toFixed(2), 'Like Sharpe, counting only losing days as risk'],
    ['Max drawdown', f.pct(r.maxDrawdown, 1), 'Worst fall from a running peak'],
    ['1-day VaR (95%)', `${f.money0(r.var95Amount)} (${f.pct(r.var95)})`, 'A loss exceeded on 1 day in 20, from past days'],
    ['Expected Shortfall (95%)', `${f.money0(r.es95Amount)} (${f.pct(r.es95)})`, 'Average loss on the worst 5% of days'],
  ]

  return (
    <>
      <div className="report-tools no-print">
        <PeriodPicker key={from ?? 'full'} from={from} end={p.asOf} first={p.series[0].date} href={href} />
        <a className="btn primary" href={pdf} download>Download PDF</a>
        <button className="btn" onClick={() => print()}>Save as PDF</button>
        <span className="muted small">“Save as PDF” opens the print dialog, if the download doesn't work.</span>
      </div>

      <article className="report" aria-labelledby="report-title">
        <header className="report-head">
          <div className="muted small">InvestEdge · Performance and risk report</div>
          <h2 id="report-title">{name}</h2>
          <p className="report-period">{from ? 'Period' : 'Full history'}: {periodText}</p>
          <p className="muted small">
            Prices as of {f.date(p.asOf)}. Values in {p.baseCurrency}
            {p.fx?.length > 0 && `, converted at ${p.fx.map((x) => `${x.pair} ${x.rate.toFixed(4)}`).join(', ')}`}.
            {' '}{p.source === 'demo' ? 'Prices are simulated for demonstration.' : 'Prices from Twelve Data.'}
            {' '}Generated {generated.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.
          </p>
        </header>

        <section className="report-block" aria-labelledby="r-summary">
          <h3 id="r-summary">Summary</h3>
          <h4>As of {f.date(p.asOf)}</h4>
          <div className="tiles">
            <Tile label="Value" value={f.money0(t.value)} sub={`${f.money0(t.holdingsValue)} invested, ${f.money0(t.cash)} cash`} />
            <Tile label="Money put in" value={f.money0(t.netContributions)} sub="Deposits minus withdrawals" />
            <Tile label="Unrealized P&L" value={<Signed v={t.unrealized} />} sub={`${f.signedPct(t.unrealizedPct)} on cost`} />
            <Tile label="Positions" value={p.holdings.length} sub={`${held.filter((s) => s.sector !== 'Cash').length} sectors`} />
          </div>
          <h4>{from ? `Over the period, ${periodText}` : 'Since the first transaction'}</h4>
          <div className="tiles">
            <Tile label="Gain" value={<Signed v={gain} />} sub="Change in value less money put in" />
            <Tile label="Time-weighted return" value={twr == null ? '—' : <Signed v={twr} fmt={f.signedPct} />}
              sub={twr == null ? 'Needs benchmark history' : 'Deposits and withdrawals don’t move it'} />
            <Tile label="Realized P&L" value={<Signed v={realized} />} sub="Closed lots, FIFO" />
            <Tile label="Dividends less fees" value={<Signed v={dividends - fees} />} sub={`${f.money0(dividends)} dividends, ${f.money0(fees)} fees`} />
            {!from && (
              <Tile label="Money-weighted return" value={t.mwr == null ? '—' : <Signed v={t.mwr} fmt={f.signedPct} />}
                sub={t.mwr == null ? 'Not enough history' : t.mwrAnnualized ? 'Per year' : 'Since the start'} />
            )}
          </div>
        </section>

        {series.length > 1 && (
          <section className="report-block" aria-labelledby="r-value">
            <div className="report-row">
              <h3 id="r-value">Value and money put in</h3>
              <Legend items={[{ label: 'Value', color: C.value }, { label: 'Money put in', color: C.cost, dash: true }]} />
            </div>
            <LineChart data={series} height={220} gap label="Portfolio value and money put in over time"
              series={[{ key: 'value', label: 'Value', color: C.value }, { key: 'contributions', label: 'Money put in', color: C.cost, width: 1.5, dash: true }]}
              yFormat={f.moneyCompact} tipFormat={f.money0} />
          </section>
        )}

        {b && (
          <section className="report-block" aria-labelledby="r-bench">
            <div className="report-row">
              <h3 id="r-bench">Against {p.benchmarkLabel}</h3>
              <Legend items={[{ label: 'Portfolio', color: C.value }, { label: p.benchmarkLabel, color: C.cost, dash: true }]} />
            </div>
            <dl className="report-stats">
              <div><dt>Portfolio return</dt><dd><Signed v={rebased.at(-1).portfolio} fmt={(v) => f.signedPct(v, 1)} /></dd></div>
              <div><dt>Benchmark return</dt><dd><Signed v={rebased.at(-1).benchmark} fmt={(v) => f.signedPct(v, 1)} /></dd></div>
              <div><dt>Beta</dt><dd>{b.beta.toFixed(2)}</dd></div>
              <div><dt>Alpha a year</dt><dd><Signed v={b.alpha} fmt={(v) => f.signedPct(v, 1)} /></dd></div>
              <div><dt>Correlation</dt><dd>{b.correlation.toFixed(2)}</dd></div>
              <div><dt>Tracking error</dt><dd>{f.pct(b.trackingError, 1)}</dd></div>
              <div><dt>Information ratio</dt><dd>{b.infoRatio.toFixed(2)}</dd></div>
            </dl>
            {from && <p className="muted small note">Returns cover the period. Beta, alpha, correlation, tracking error and information ratio cover the full history.</p>}
            <LineChart data={rebased} height={180} label={`Cumulative return compared with ${p.benchmarkLabel}`}
              series={[{ key: 'portfolio', label: 'Portfolio', color: C.value }, { key: 'benchmark', label: p.benchmarkLabel, color: C.cost, width: 1.5, dash: true }]}
              yFormat={(v) => f.pct(v, 0)} tipFormat={(v) => f.signedPct(v, 1)} />
          </section>
        )}

        <section className="report-block" aria-labelledby="r-risk">
          <h3 id="r-risk">Risk{from && ', full history'}</h3>
          <table>
            <tbody>
              {riskRows.map(([label, value, how]) => (
                <tr key={label}><th scope="row">{label}</th><td className="r num">{value}</td><td className="muted wrap">{how}</td></tr>
              ))}
            </tbody>
          </table>
          {r.drawdown.length > 1 && (
            <>
              <h4>Drawdown from peak</h4>
              <LineChart data={r.drawdown} height={150} zeroBased label="Portfolio drawdown from running peak"
                series={[{ key: 'v', label: 'Drawdown', color: C.drawdown, area: true }]}
                yFormat={(v) => f.pct(v, 0)} tipFormat={(v) => f.pct(v, 1)} />
            </>
          )}
        </section>

        <section aria-labelledby="r-holdings">
          <h3 id="r-holdings">Holdings as of {f.date(p.asOf)}</h3>
          <table>
            <thead>
              <tr><th>Holding</th><th className="r">Qty</th><th className="r">Avg cost</th><th className="r">Price</th>
                <th className="r">Value</th><th className="r">Weight</th><th className="r">Share of risk</th><th className="r">Unrealized</th></tr>
            </thead>
            <tbody>
              {[...p.holdings].sort((a, z) => z.value - a.value).map((h) => (
                <tr key={h.symbol}>
                  <td><span className="sym">{h.symbol}</span> <span className="muted small">{h.sector}</span></td>
                  <td className="r num">{f.qty(h.qty)}</td>
                  <td className="r num">{f.money(h.avgCost)}</td>
                  <td className="r num">{f.money(h.price)}</td>
                  <td className="r num">{f.money0(h.value)}</td>
                  <td className="r num">{f.pct(h.weight, 1)}</td>
                  <td className="r num">{f.pct(h.riskShare, 1)}</td>
                  <td className="r"><Signed v={h.unrealized} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="report-block" aria-labelledby="r-sectors">
          <h3 id="r-sectors">Allocation by sector as of {f.date(p.asOf)}</h3>
          <table>
            <thead><tr><th>Sector</th><th className="r">Value</th><th className="r">Share</th></tr></thead>
            <tbody>
              {held.map((s) => (
                <tr key={s.sector}><td>{s.sector}</td><td className="r num">{f.money0(s.value)}</td><td className="r num">{f.pct(s.value / sectorTotal, 1)}</td></tr>
              ))}
            </tbody>
          </table>
        </section>

        <section aria-labelledby="r-activity">
          <h3 id="r-activity">Activity{from && ` over the period`}</h3>
          {activity.length ? <ActivityTable rows={activity} /> : <p className="muted">No transactions in this period.</p>}
        </section>

        <section className="report-block report-method" aria-labelledby="r-method">
          <h3 id="r-method">Method and provenance</h3>
          <ul>
            <li>Cost basis and realized P&L match sells to the oldest lots first (FIFO), after fees.</li>
            <li>Time-weighted return chains daily returns, so deposits and withdrawals don't move it. Money-weighted return is the
              internal rate of return of the cash flows, so it counts their timing.</li>
            <li>Risk figures use daily returns over the full history with a risk-free rate of 0. VaR and Expected Shortfall
              are historical, not forecasts.</li>
            <li>
              Computed by the InvestEdge engine {p.engineVersion} (contract {p.contract}). Engine input SHA-256:{' '}
              <code className="hash">{p.inputSha256}</code>.
              {pid ? ' A snapshot saved now keeps this exact input, so these numbers can be re-run and checked later.' : ''}
            </li>
          </ul>
          <p className="muted small">For learning and analysis only, not investment advice.</p>
        </section>
      </article>
    </>
  )
}
