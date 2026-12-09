// Performance and risk report: one printable sheet built from the same analytics as the dashboard.
// "Save as PDF" is the browser's print dialog; print styles in styles.css lay it out on A4.
import { useEffect } from 'react'
import { C, Legend, LineChart } from './charts.jsx'
import * as f from './format.js'
import { ActivityTable, Signed, Tile } from './ui.jsx'

export function Report({ p, name, pid }) {
  const t = p.totals
  const r = p.risk
  const b = p.benchmark
  const generated = new Date()

  // The PDF's suggested file name comes from the page title.
  useEffect(() => {
    let saved
    const before = () => { saved = document.title; document.title = `${name} report ${p.asOf}` }
    const after = () => { if (saved) document.title = saved }
    addEventListener('beforeprint', before)
    addEventListener('afterprint', after)
    return () => { removeEventListener('beforeprint', before); removeEventListener('afterprint', after) }
  }, [name, p.asOf])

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
        <button className="btn primary" onClick={() => print()}>Save as PDF</button>
        <span className="muted small">Opens the print dialog. Choose “Save as PDF” as the destination.</span>
      </div>

      <article className="report" aria-labelledby="report-title">
        <header className="report-head">
          <div className="muted small">InvestEdge · Performance and risk report</div>
          <h2 id="report-title">{name}</h2>
          <p className="muted small">
            Prices as of {f.date(p.asOf)}. Values in {p.baseCurrency}
            {p.fx?.length > 0 && `, converted at ${p.fx.map((x) => `${x.pair} ${x.rate.toFixed(4)}`).join(', ')}`}.
            {' '}{p.source === 'demo' ? 'Prices are simulated for demonstration.' : 'Prices from Twelve Data.'}
            {' '}Generated {generated.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.
          </p>
        </header>

        <section className="report-block" aria-labelledby="r-summary">
          <h3 id="r-summary">Summary</h3>
          <div className="tiles">
            <Tile label="Value" value={f.money0(t.value)} sub={`${f.money0(t.holdingsValue)} invested, ${f.money0(t.cash)} cash`} />
            <Tile label="Money put in" value={f.money0(t.netContributions)} sub="Deposits minus withdrawals" />
            <Tile label="Unrealized P&L" value={<Signed v={t.unrealized} />} sub={`${f.signedPct(t.unrealizedPct)} on cost`} />
            <Tile label="Realized P&L" value={<Signed v={t.realized} />} sub="Closed lots, FIFO" />
          </div>
          <div className="tiles">
            <Tile label="Dividends less fees" value={<Signed v={t.dividends - t.fees} />} sub={`${f.money0(t.dividends)} dividends, ${f.money0(t.fees)} fees`} />
            <Tile label="Time-weighted return" value={<Signed v={r.totalReturn} fmt={f.signedPct} />} sub="Since the first transaction" />
            <Tile label="Money-weighted return" value={t.mwr == null ? '—' : <Signed v={t.mwr} fmt={f.signedPct} />}
              sub={t.mwr == null ? 'Not enough history' : t.mwrAnnualized ? 'Per year' : 'Since the start'} />
            <Tile label="Positions" value={p.holdings.length} sub={`${held.filter((s) => s.sector !== 'Cash').length} sectors`} />
          </div>
        </section>

        {p.series.length > 1 && (
          <section className="report-block" aria-labelledby="r-value">
            <div className="report-row">
              <h3 id="r-value">Value and money put in</h3>
              <Legend items={[{ label: 'Value', color: C.value }, { label: 'Money put in', color: C.cost, dash: true }]} />
            </div>
            <LineChart data={p.series} height={220} gap label="Portfolio value and money put in over time"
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
              <div><dt>Portfolio return</dt><dd><Signed v={b.performance.at(-1).portfolio} fmt={(v) => f.signedPct(v, 1)} /></dd></div>
              <div><dt>Benchmark return</dt><dd><Signed v={b.performance.at(-1).benchmark} fmt={(v) => f.signedPct(v, 1)} /></dd></div>
              <div><dt>Beta</dt><dd>{b.beta.toFixed(2)}</dd></div>
              <div><dt>Alpha a year</dt><dd><Signed v={b.alpha} fmt={(v) => f.signedPct(v, 1)} /></dd></div>
              <div><dt>Correlation</dt><dd>{b.correlation.toFixed(2)}</dd></div>
              <div><dt>Tracking error</dt><dd>{f.pct(b.trackingError, 1)}</dd></div>
              <div><dt>Information ratio</dt><dd>{b.infoRatio.toFixed(2)}</dd></div>
            </dl>
            <LineChart data={b.performance} height={180} label={`Cumulative return compared with ${p.benchmarkLabel}`}
              series={[{ key: 'portfolio', label: 'Portfolio', color: C.value }, { key: 'benchmark', label: p.benchmarkLabel, color: C.cost, width: 1.5, dash: true }]}
              yFormat={(v) => f.pct(v, 0)} tipFormat={(v) => f.signedPct(v, 1)} />
          </section>
        )}

        <section className="report-block" aria-labelledby="r-risk">
          <h3 id="r-risk">Risk</h3>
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
          <h3 id="r-holdings">Holdings</h3>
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
          <h3 id="r-sectors">Allocation by sector</h3>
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
          <h3 id="r-activity">Activity</h3>
          <ActivityTable rows={p.activity} />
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
