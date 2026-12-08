import { useEffect, useMemo, useState } from 'react'
import { Legend, LineChart, PairedBars, SegmentedBar, Sparkline } from './charts.jsx'
import * as f from './format.js'

// Validated categorical order (dark surface). Slots are assigned in this order, never cycled.
const SLOTS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263']
const C = { value: SLOTS[0], cost: '#9c9c9c', drawdown: '#eb6263', weight: SLOTS[0], risk: SLOTS[1] }
const VIEWS = [['overview', 'Overview'], ['holdings', 'Holdings'], ['activity', 'Activity'], ['risk', 'Risk'], ['news', 'News']]
const RANGES = [['1M', 30], ['3M', 91], ['6M', 182], ['1Y', 365], ['All', Infinity]]
const REFRESH_MS = 15_000

function useHashView() {
  const read = () => location.hash.replace('#/', '') || 'overview'
  const [view, setView] = useState(read)
  useEffect(() => {
    const on = () => setView(read())
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  return VIEWS.some(([k]) => k === view) ? view : 'overview'
}

function usePoll(url, ms) {
  const [state, setState] = useState({ data: null, error: null, loading: true, updated: null })
  useEffect(() => {
    let alive = true
    let timer
    let first = true
    const load = async () => {
      clearTimeout(timer)
      if (first || !document.hidden) {
        first = false
        setState((s) => ({ ...s, loading: true }))
        try {
          const res = await fetch(url)
          const body = await res.json()
          if (!res.ok) throw new Error(body.error?.message || res.statusText)
          if (alive) setState({ data: body, error: null, loading: false, updated: new Date() })
        } catch (e) {
          if (alive) setState((s) => ({ ...s, error: e.message, loading: false }))
        }
      }
      if (alive && ms) timer = setTimeout(load, ms)
    }
    const onVisible = () => { if (!document.hidden && ms) load() }
    document.addEventListener('visibilitychange', onVisible)
    load()
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [url, ms])
  return state
}

// ---------- small pieces ----------

function Delta({ value, pct, suffix }) {
  const t = f.tone(value)
  return (
    <span className={`delta ${t}`}>
      <span aria-hidden="true">{t === 'up' ? '▲' : t === 'down' ? '▼' : '•'}</span>
      {f.signedMoney(value)} ({f.signedPct(pct)}){suffix && <span className="muted"> {suffix}</span>}
    </span>
  )
}

function Tile({ label, value, sub, tone }) {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className={`tile-value ${tone ?? ''}`}>{value}</div>
      {sub && <div className="tile-sub">{sub}</div>}
    </div>
  )
}

function Card({ title, aside, children, className = '' }) {
  return (
    <section className={`card ${className}`}>
      {(title || aside) && (
        <div className="card-head">
          <h2>{title}</h2>
          {aside}
        </div>
      )}
      {children}
    </section>
  )
}

const Signed = ({ v, fmt = f.signedMoney }) => <span className={`num ${f.tone(v)}`}>{fmt(v)}</span>

function Logo() {
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="7" fill="#1f2a3a" />
      <path d="M6 19l5-5 4 3 7-8" fill="none" stroke="#338ced" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="22" cy="9" r="2.2" fill="#efefef" />
    </svg>
  )
}

// ---------- views ----------

function Overview({ p }) {
  const t = p.totals
  const [range, setRange] = useState('All')
  const days = RANGES.find(([k]) => k === range)[1]
  const inRange = (rows) => {
    const end = Date.parse(rows.at(-1).date)
    return rows.filter((d) => end - Date.parse(d.date) <= days * 86_400_000)
  }
  const series = useMemo(() => inRange(p.series), [p.series, range])
  const bench = p.benchmark
  // Rebase both cumulative returns to 0% at the start of the selected range.
  const perf = useMemo(() => {
    if (!bench) return []
    const rows = inRange(bench.performance)
    const [p0, b0] = [rows[0].portfolio, rows[0].benchmark]
    return rows.map((d) => ({ date: d.date, portfolio: (1 + d.portfolio) / (1 + p0) - 1, benchmark: (1 + d.benchmark) / (1 + b0) - 1 }))
  }, [bench, range])
  const lead = perf.length ? perf.at(-1).portfolio - perf.at(-1).benchmark : 0

  // Bar order and color slots follow the fixed sector order, counting only sectors held,
  // so neighbors in the bar are always neighbors in the validated palette.
  const parts = p.sectorOrder
    .map((name) => p.sectors.find((s) => s.sector === name))
    .filter(Boolean)
    .map((s, i) => ({ label: s.sector, value: s.value, color: SLOTS[i % SLOTS.length] }))
  const bySym = Object.fromEntries(p.holdings.map((h) => [h.symbol, h]))

  return (
    <>
      <div className="hero-row">
        <div>
          <div className="eyebrow">Portfolio value</div>
          <div className="hero">{f.money(t.value)}</div>
          <Delta value={t.dayChange} pct={t.dayChangePct} suffix="today" />
        </div>
      </div>

      <div className="tiles">
        <Tile label="Unrealized P&L" value={<Signed v={t.unrealized} />} sub={`${f.signedPct(t.unrealizedPct)} on cost`} />
        <Tile label="Realized P&L" value={<Signed v={t.realized} />} sub="Closed lots, FIFO" />
        <Tile label="Cost basis" value={f.money(t.cost)} sub={`${t.positions} open positions`} />
        <Tile label="Time-weighted return" value={<Signed v={p.risk.totalReturn} fmt={f.signedPct} />} sub="Price moves only; buying in isn't a gain" />
      </div>

      <div className="filters" role="group" aria-label="Chart range">
        {RANGES.map(([k]) => (
          <button key={k} className={`chip ${k === range ? 'on' : ''}`} aria-pressed={k === range} onClick={() => setRange(k)}>{k}</button>
        ))}
      </div>

      <Card
        title="Value vs cost basis"
        aside={<Legend items={[{ label: 'Market value', color: C.value }, { label: 'Cost basis', color: C.cost }]} />}
      >
        <LineChart
          data={series} height={280} label="Portfolio market value and cost basis over time"
          series={[{ key: 'value', label: 'Market value', color: C.value }, { key: 'cost', label: 'Cost basis', color: C.cost, width: 1.5 }]}
          yFormat={f.moneyCompact} tipFormat={f.money0}
        />
      </Card>

      {bench && (
        <Card
          title={`Return vs ${p.benchmarkLabel}`}
          aside={<Legend items={[{ label: 'Portfolio', color: C.value }, { label: p.benchmarkLabel, color: C.cost }]} />}
        >
          <div className="bench-stats">
            <span><span className={`num ${f.tone(lead)}`}>{f.signedPct(lead, 1).replace('%', ' pts')}</span> <span className="muted">vs benchmark ({range})</span></span>
            <span><strong>{bench.beta.toFixed(2)}</strong> <span className="muted">beta</span></span>
            <span><strong className={f.tone(bench.alpha)}>{f.signedPct(bench.alpha, 1)}</strong> <span className="muted">alpha / yr</span></span>
            <span><strong>{bench.correlation.toFixed(2)}</strong> <span className="muted">correlation</span></span>
            <span><strong>{f.pct(bench.trackingError, 1)}</strong> <span className="muted">tracking error</span></span>
            <span><strong>{bench.infoRatio.toFixed(2)}</strong> <span className="muted">information ratio</span></span>
          </div>
          <LineChart
            data={perf} height={240} label={`Portfolio cumulative return compared with ${p.benchmarkLabel}`}
            series={[{ key: 'portfolio', label: 'Portfolio', color: C.value }, { key: 'benchmark', label: p.benchmarkLabel, color: C.cost, width: 1.5 }]}
            yFormat={(v) => f.pct(v, 0)} tipFormat={(v) => f.signedPct(v, 1)}
          />
          <p className="muted small note">Time-weighted, so buying and selling don't distort it. The statistics use the full history with a risk-free rate of 0; tracking error is how far daily returns stray from the benchmark.</p>
        </Card>
      )}

      <div className="grid-2">
        <Card title="Allocation by sector">
          <SegmentedBar parts={parts} format={(v) => f.pct(v, 0)} />
          <ul className="legend-list">
            {parts.map((s) => (
              <li key={s.label}>
                <span className="key-rect" style={{ background: s.color }} />
                <span>{s.label}</span>
                <span className="num muted">{f.money0(s.value)}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Today's movers">
          <div className="movers">
            {[['Gainers', p.movers.gainers], ['Losers', p.movers.losers]].map(([label, syms]) => (
              <div key={label}>
                <div className="eyebrow">{label}</div>
                {syms.length === 0 && <div className="muted small">None today</div>}
                {syms.map((s) => (
                  <div className="mover" key={s}>
                    <span className="sym">{s}</span>
                    <span className="muted small ellipsis">{bySym[s].name}</span>
                    <Signed v={bySym[s].dayChangePct} fmt={f.signedPct} />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card title="Recent activity" aside={<a className="link" href="#/activity">All activity →</a>}>
        <ActivityTable rows={p.activity.slice(0, 5)} />
      </Card>
    </>
  )
}

const HOLDING_COLS = [
  ['symbol', 'Holding', (h) => h.symbol],
  ['qty', 'Qty', (h) => h.qty],
  ['avgCost', 'Avg cost', (h) => h.avgCost],
  ['price', 'Price', (h) => h.price],
  ['dayChangePct', 'Day', (h) => h.dayChangePct],
  ['spark', '60 days', null],
  ['value', 'Market value', (h) => h.value],
  ['weight', 'Weight', (h) => h.weight],
  ['unrealized', 'Unrealized P&L', (h) => h.unrealized],
]

function Holdings({ p }) {
  const [sort, setSort] = useState({ key: 'value', dir: -1 })
  const rows = useMemo(() => {
    const get = HOLDING_COLS.find(([k]) => k === sort.key)[2]
    return [...p.holdings].sort((a, b) => (get(a) > get(b) ? 1 : get(a) < get(b) ? -1 : 0) * sort.dir)
  }, [p.holdings, sort])

  return (
    <Card title="Open positions" aside={<span className="muted small">{p.holdings.length} positions · FIFO cost basis</span>}>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {HOLDING_COLS.map(([key, label, get]) => (
                <th key={key} className={key === 'symbol' ? '' : 'r'}
                  aria-sort={sort.key === key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
                  {get ? (
                    <button onClick={() => setSort((s) => ({ key, dir: s.key === key ? -s.dir : key === 'symbol' ? 1 : -1 }))}>
                      {label}{sort.key === key && <span aria-hidden="true">{sort.dir > 0 ? ' ↑' : ' ↓'}</span>}
                    </button>
                  ) : label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((h) => (
              <tr key={h.symbol}>
                <td><div className="sym">{h.symbol}</div><div className="muted small">{h.name}</div></td>
                <td className="r num">{f.qty(h.qty)}</td>
                <td className="r num">{f.money(h.avgCost)}</td>
                <td className="r num">{f.money(h.price)}</td>
                <td className="r"><Signed v={h.dayChangePct} fmt={f.signedPct} /></td>
                <td className="r"><Sparkline values={h.spark} /></td>
                <td className="r num">{f.money(h.value)}</td>
                <td className="r num">{f.pct(h.weight, 1)}</td>
                <td className="r">
                  <Signed v={h.unrealized} />
                  <div className={`small num ${f.tone(h.unrealized)}`}>{f.signedPct(h.unrealizedPct)}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function ActivityTable({ rows }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr><th>Date</th><th>Side</th><th>Symbol</th><th className="r">Qty</th><th className="r">Price</th><th className="r">Amount</th><th className="r">Realized</th></tr>
        </thead>
        <tbody>
          {rows.map((a, i) => (
            <tr key={i}>
              <td className="num">{f.date(a.date)}</td>
              <td><span className={`pill ${a.side.toLowerCase()}`}>{a.side === 'BUY' ? 'Buy' : 'Sell'}</span></td>
              <td className="sym">{a.symbol}</td>
              <td className="r num">{f.qty(a.qty)}</td>
              <td className="r num">{f.money(a.price)}</td>
              <td className="r num">{f.money(a.amount)}</td>
              <td className="r">{a.realized == null ? <span className="muted">—</span> : <Signed v={a.realized} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Activity({ p }) {
  const sells = p.activity.filter((a) => a.side === 'SELL')
  const wins = sells.filter((a) => a.realized > 0).length
  return (
    <>
      <div className="tiles">
        <Tile label="Realized P&L" value={<Signed v={p.totals.realized} />} sub="Matched oldest lots first" />
        <Tile label="Trades" value={p.activity.length} sub={`${p.activity.length - sells.length} buys · ${sells.length} sells`} />
        <Tile label="Winning sells" value={sells.length ? f.pct(wins / sells.length, 0) : '—'} sub={`${wins} of ${sells.length}`} />
        <Tile label="Capital deployed" value={f.money0(p.activity.filter((a) => a.side === 'BUY').reduce((s, a) => s + a.amount, 0))} sub="Sum of all buys" />
      </div>
      <Card title="Trade log"><ActivityTable rows={p.activity} /></Card>
    </>
  )
}

function Risk({ p }) {
  const r = p.risk
  const rows = [...p.holdings]
    .sort((a, b) => b.riskShare - a.riskShare)
    .map((h) => ({ label: h.symbol, weight: h.weight, risk: h.riskShare }))
  return (
    <>
      <div className="tiles tiles-3">
        <Tile label="Annualized volatility" value={f.pct(r.annVol, 1)} sub="Std. dev. of daily returns × √252" />
        <Tile label="Sharpe ratio" value={r.sharpe.toFixed(2)} sub="Annualized, risk-free rate = 0" />
        <Tile label="Sortino ratio" value={r.sortino.toFixed(2)} sub="Like Sharpe, but only losing days count as risk" />
        <Tile label="Max drawdown" value={f.pct(r.maxDrawdown, 1)} sub="Worst peak-to-trough fall" />
        <Tile label="1-day VaR (95%)" value={f.money0(r.var95Amount)} sub={`${f.pct(r.var95)} · a bad day, not the worst day`} />
        <Tile label="Expected Shortfall (95%)" value={f.money0(r.es95Amount)} sub={`${f.pct(r.es95)} · average loss on the worst 5% of days`} />
      </div>
      <div className="grid-2">
        <Card title="Drawdown from peak">
          <LineChart data={r.drawdown} height={220} zeroBased label="Portfolio drawdown from running peak"
            series={[{ key: 'v', label: 'Drawdown', color: C.drawdown, area: true }]}
            yFormat={(v) => f.pct(v, 0)} tipFormat={(v) => f.pct(v, 1)} />
        </Card>
        <Card title={`Rolling ${r.window}-day volatility`}>
          <LineChart data={r.rollingVol} height={220} zeroBased label="Rolling annualized volatility"
            series={[{ key: 'v', label: 'Volatility', color: C.value }]}
            yFormat={(v) => f.pct(v, 0)} tipFormat={(v) => f.pct(v, 1)} />
        </Card>
      </div>
      <Card
        title="Where the risk comes from"
        aside={<Legend kind="rect" items={[{ label: 'Share of value', color: C.weight }, { label: 'Share of risk', color: C.risk }]} />}
      >
        <p className="muted small note">
          Share of risk is weight × beta to the portfolio, so it shows which positions drive the swings.
          A position whose risk share is well above its weight is concentrating risk.
        </p>
        <PairedBars rows={rows} format={(v) => f.pct(v, 1)}
          keys={[{ key: 'weight', label: 'Share of value', color: C.weight }, { key: 'risk', label: 'Share of risk', color: C.risk }]} />
      </Card>
    </>
  )
}

function News() {
  const { data, error, loading } = usePoll('/api/v1/demo/news', 0)
  if (loading && !data) return <Card title="News"><p className="muted">Loading headlines…</p></Card>
  if (error) return <Card title="News"><p className="down">Couldn't load news: {error}</p></Card>
  if (!data.articles.length) {
    return (
      <Card title="News">
        <div className="empty">
          <h3>Headlines need a NewsAPI key</h3>
          <p className="muted">
            Add <code>NEWSAPI_KEY=…</code> to <code>backend/.env</code> and restart the server to see recent
            headlines for your holdings. The demo leaves this empty rather than invent news.
          </p>
        </div>
      </Card>
    )
  }
  return (
    <Card title="News" aside={<span className="muted small">via NewsAPI</span>}>
      <ul className="news">
        {data.articles.map((a) => (
          <li key={a.url}>
            <a href={a.url} target="_blank" rel="noreferrer noopener">{a.title}</a>
            <div className="muted small">{a.source} · {f.date(a.publishedAt)}</div>
            {a.summary && <p className="small">{a.summary}</p>}
          </li>
        ))}
      </ul>
    </Card>
  )
}

// ---------- shell ----------

export default function App() {
  const view = useHashView()
  const { data: p, error, loading, updated } = usePoll('/api/v1/demo/portfolio', REFRESH_MS)
  const title = VIEWS.find(([k]) => k === view)[1]
  useEffect(() => { document.title = `${title} · InvestEdge` }, [title])

  return (
    <div className="shell">
      <aside className="side">
        <a className="brand" href="#/overview"><Logo /><span>InvestEdge</span></a>
        <nav>
          {VIEWS.map(([k, label]) => (
            <a key={k} href={`#/${k}`} className={k === view ? 'on' : ''} aria-current={k === view ? 'page' : undefined}>{label}</a>
          ))}
        </nav>
        <div className="side-foot muted small">C++ engine · Node API · React</div>
      </aside>

      <main className="main">
        <header className="top">
          <h1>{title}</h1>
          <div className="top-meta">
            {p && (p.source === 'demo'
              ? <span className="badge warn" title={p.warning ?? 'No TWELVEDATA_API_KEY set'}><span aria-hidden="true">◆</span> Demo data · simulated prices</span>
              : <span className="badge"><span className="dot" /> Live · Twelve Data</span>)}
            {p && <span className="muted small">As of {f.date(p.asOf)}</span>}
            {updated && <span className={`muted small ${loading ? 'pulse' : ''}`}>Updated {updated.toLocaleTimeString()}</span>}
          </div>
        </header>

        {error && p && <div className="banner">Couldn't refresh ({error}). Showing the last good data.</div>}

        {!p && error && (
          <Card title="Can't reach the analytics API">
            <p className="down">{error}</p>
            <p className="muted">Build the engine with <code>make -C engine</code>, then start the API with <code>npm run dev</code> in <code>backend/</code>.</p>
          </Card>
        )}
        {!p && !error && <p className="muted">Loading portfolio…</p>}

        {p && (
          <div className="view">
            {view === 'overview' && <Overview p={p} />}
            {view === 'holdings' && <Holdings p={p} />}
            {view === 'activity' && <Activity p={p} />}
            {view === 'risk' && <Risk p={p} />}
            {view === 'news' && <News />}
          </div>
        )}

        <footer className="foot muted small">
          {p?.source === 'demo' ? 'Prices are simulated for demonstration. ' : ''}For learning and analysis only, not investment advice.
        </footer>
      </main>
    </div>
  )
}
