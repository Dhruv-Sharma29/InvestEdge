import { useCallback, useEffect, useMemo, useState } from 'react'
import { AccountCard, AuthPage, ForgotPage, PortfoliosPage, ResetPage, TransactionsView, SnapshotsView, VerifyBanner, VerifyPage } from './account.jsx'
import { C, Legend, LineChart, PairedBars, SegmentedBar, SLOTS, Sparkline } from './charts.jsx'
import * as f from './format.js'
import { Ask } from './ask.jsx'
import { Lab } from './lab.jsx'
import { ActivityTable, api, Card, Signed, Tile } from './ui.jsx'
import { Report } from './report.jsx'
import { Alerts } from './alerts.jsx'
import { savedTheme, setTheme } from './theme.js'

const BASE_VIEWS = [['overview', 'Overview'], ['holdings', 'Holdings'], ['activity', 'Activity'], ['risk', 'Risk'], ['lab', 'Lab'], ['ask', 'Ask'], ['report', 'Report']]
const DEMO_VIEWS = [...BASE_VIEWS, ['news', 'News']]
const PORTFOLIO_VIEWS = [...BASE_VIEWS, ['news', 'News'], ['alerts', 'Alerts'], ['transactions', 'Transactions'], ['snapshots', 'Snapshots']]
const PAGES = { welcome: 'Welcome', login: 'Sign in', register: 'Create account', portfolios: 'Portfolios', forgot: 'Reset password', reset: 'Choose a new password', verify: 'Confirm email' }
const RANGES = [['1M', 30], ['3M', 91], ['6M', 182], ['1Y', 365], ['All', Infinity]]
const REFRESH_MS = 15_000

// #/ (welcome), #/overview (demo), #/p/12/holdings (a portfolio), #/login, #/register, #/portfolios, #/forgot,
// and #/reset?token=… and #/verify?token=… from the emails.
// A query after the path carries view options: #/p/12/report?from=2026-01-01.
function parseHash() {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?')
  const [a, b, c] = path.split('/')
  const from = new URLSearchParams(query).get('from')
  if (!a) return { page: 'welcome' }
  if (PAGES[a]) return { page: a, token: new URLSearchParams(query).get('token') ?? '' }
  if (a === 'p' && /^\d+$/.test(b ?? '')) {
    return { page: 'dash', pid: Number(b), view: PORTFOLIO_VIEWS.some(([k]) => k === c) ? c : 'overview', from }
  }
  return { page: 'dash', pid: null, view: DEMO_VIEWS.some(([k]) => k === a) ? a : 'overview', from }
}

function useRoute() {
  const [route, setRoute] = useState(parseHash)
  useEffect(() => {
    const on = () => setRoute(parseHash())
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  return route
}

function usePoll(url, ms) {
  const [state, setState] = useState({ data: null, error: null, loading: true, updated: null })
  const [nonce, setNonce] = useState(0)
  const reload = useCallback(() => setNonce((n) => n + 1), [])
  useEffect(() => {
    if (!url) return setState({ data: null, error: null, loading: false, updated: null })
    setState((s) => (s.url === url ? s : { data: null, error: null, loading: true, updated: null, url }))
    let alive = true
    let timer
    let first = true
    const load = async () => {
      clearTimeout(timer)
      if (first || !document.hidden) {
        first = false
        setState((s) => ({ ...s, loading: true }))
        try {
          const body = await api('GET', url)
          if (alive) setState({ data: body, error: null, status: 200, loading: false, updated: new Date(), url })
        } catch (e) {
          if (alive) setState((s) => ({ ...s, error: e.message, status: e.status, loading: false }))
        }
      }
      if (alive && ms) timer = setTimeout(load, ms)
    }
    const onVisible = () => { if (!document.hidden && ms) load() }
    document.addEventListener('visibilitychange', onVisible)
    load()
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [url, ms, nonce])
  return { ...state, reload }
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

// The first screen for a signed-out visitor: sign in, create an account, or try it as a guest.
function Welcome({ onGuest }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const guest = async () => {
    setBusy(true)
    setErr(null)
    try { onGuest(await api('POST', '/api/v1/auth/guest')) } catch (e) { setErr(e); setBusy(false) }
  }
  return (
    <main className="welcome">
      <div className="welcome-card">
        <div className="brand"><Logo /><span>InvestEdge</span></div>
        <h1>Portfolio analytics where every number is checked</h1>
        <p className="muted">Returns, risk and a portfolio lab from a C++ engine, matched against an independent reference implementation.</p>
        <button className="btn primary welcome-guest" onClick={guest} disabled={busy}>{busy ? 'Setting up your sample portfolio…' : 'Continue as guest'}</button>
        <p className="muted small">Get a sample portfolio of your own to explore and edit. No sign-up. It's deleted when you sign out, or after 24 hours.</p>
        {err && <p className="field-error" role="alert">{err.message}</p>}
        <div className="welcome-accounts">
          <a className="btn" href="#/login">Sign in</a>
          <a className="btn" href="#/register">Create account</a>
        </div>
        <a className="link" href="#/overview">Or look around the read-only demo</a>
      </div>
    </main>
  )
}

function Logo() {
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
      <path d="M4 21l6-6 5 4 9-11" fill="none" style={{ stroke: 'var(--accent)' }} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="24" cy="8" r="2.4" style={{ fill: 'var(--ink)' }} />
    </svg>
  )
}

const THEMES = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]

function ThemeSwitch() {
  const [theme, set] = useState(savedTheme)
  return (
    <div className="filters theme" role="group" aria-label="Theme">
      {THEMES.map(([k, label]) => (
        <button key={k} type="button" className={`chip${theme === k ? ' on' : ''}`} aria-pressed={theme === k}
          onClick={() => { setTheme(k); set(k) }}>{label}</button>
      ))}
    </div>
  )
}

// ---------- views ----------

function Overview({ p, prefix }) {
  const t = p.totals
  const [range, setRange] = useState('All')
  const days = RANGES.find(([k]) => k === range)[1]
  const inRange = (rows) => {
    if (!rows.length) return rows
    const end = Date.parse(rows.at(-1).date)
    return rows.filter((d) => end - Date.parse(d.date) <= days * 86_400_000)
  }
  const series = useMemo(() => inRange(p.series), [p.series, range])
  const bench = p.benchmark
  // Rebase both cumulative returns to 0% at the start of the selected range.
  const perf = useMemo(() => {
    if (!bench) return []
    const rows = inRange(bench.performance)
    if (!rows.length) return []
    const [p0, b0] = [rows[0].portfolio, rows[0].benchmark]
    return rows.map((d) => ({ date: d.date, portfolio: (1 + d.portfolio) / (1 + p0) - 1, benchmark: (1 + d.benchmark) / (1 + b0) - 1 }))
  }, [bench, range])
  const lead = perf.length ? perf.at(-1).portfolio - perf.at(-1).benchmark : 0

  // Bar order and color slots follow the fixed sector order, counting only sectors held,
  // so neighbors in the bar are always neighbors in the validated palette.
  // Cash is not a sector: it gets a neutral gray and takes no palette slot.
  const held = p.sectorOrder.map((name) => p.sectors.find((s) => s.sector === name)).filter(Boolean)
  const parts = held.filter((s) => s.sector !== 'Cash')
    .map((s, i) => ({ label: s.sector, value: s.value, color: SLOTS[i % SLOTS.length] }))
    .concat(held.filter((s) => s.sector === 'Cash').map((s) => ({ label: 'Cash', value: s.value, color: C.cash })))
  const bySym = Object.fromEntries(p.holdings.map((h) => [h.symbol, h]))

  return (
    <>
      <section className="hero-chart" aria-label="Portfolio value">
        <div className="hero-row">
          <span className="hero-label">Worth today</span>
          <span className="hero num">{f.money(t.value)}</span>
          <Delta value={t.dayChange} pct={t.dayChangePct} suffix="today" />
          <span className="muted small hero-sub">{f.money0(t.holdingsValue)} invested · {f.money0(t.cash)} cash</span>
        </div>
        <div className="chart-bar">
          <div className="filters" role="group" aria-label="Chart range">
            {RANGES.map(([k]) => (
              <button key={k} className={`chip ${k === range ? 'on' : ''}`} aria-pressed={k === range} onClick={() => setRange(k)}>{k}</button>
            ))}
          </div>
          <Legend items={[{ label: 'Portfolio value', color: C.value }, { label: 'Money put in', color: C.cost, dash: true }]} />
        </div>
        {series.length > 1 ? (
          <LineChart
            data={series} height={300} label="Portfolio value and money put in over time" gap
            end={{ value: f.money0(t.value), sub: `${f.money0(t.netContributions)} put in` }}
            series={[{ key: 'value', label: 'Portfolio value', color: C.value }, { key: 'contributions', label: 'Money put in', color: C.cost, width: 1.5, dash: true }]}
            yFormat={f.moneyCompact} tipFormat={f.money0}
          />
        ) : <p className="muted">Not enough price history for a chart yet.</p>}
        <p className="muted small note">
          Money put in is deposits minus withdrawals. The shaded gap between the lines is what the portfolio has earned or lost.
          {t.autoFunded > 0.005 && ` ${f.money0(t.autoFunded)} of it is buys with no recorded deposit, counted as deposits.`}
        </p>
      </section>

      <div className="tiles">
        <Tile label="Unrealized P&L" value={<Signed v={t.unrealized} />} sub={`${f.signedPct(t.unrealizedPct)} on ${f.money0(t.cost)} cost`} />
        <Tile label="Realized P&L" value={<Signed v={t.realized} />} sub="Closed lots, FIFO, after fees" />
        <Tile label="Dividends less fees" value={<Signed v={t.dividends - t.fees} />} sub={`${f.money0(t.dividends)} dividends, ${f.money0(t.fees)} fees`} />
        <Tile label="Time-weighted return" value={<Signed v={p.risk.totalReturn} fmt={f.signedPct} />} sub="Your picks, ignoring when money went in" />
        <Tile label="Money-weighted return" value={t.mwr == null ? '—' : <Signed v={t.mwr} fmt={f.signedPct} />}
          sub={t.mwr == null ? 'Not enough history yet' : t.mwrAnnualized ? 'Per year, counting your timing' : 'Since the start, counting your timing'} />
      </div>

      {bench && (
        <Card
          title={`Return vs ${p.benchmarkLabel}`}
          aside={<Legend items={[{ label: 'Portfolio', color: C.value }, { label: p.benchmarkLabel, color: C.cost, dash: true }]} />}
        >
          <div className="bench-stats">
            <span><strong className={f.tone(lead)}>{f.pct(Math.abs(lead), 1).replace('%', ' pts')}</strong> <span className="muted">{lead >= 0 ? 'ahead' : 'behind'} ({range})</span></span>
            <span><strong>{bench.beta.toFixed(2)}</strong> <span className="muted">beta</span></span>
            <span><strong className={f.tone(bench.alpha)}>{f.signedPct(bench.alpha, 1)}</strong> <span className="muted">alpha / yr</span></span>
            <span><strong>{bench.correlation.toFixed(2)}</strong> <span className="muted">correlation</span></span>
            <span><strong>{f.pct(bench.trackingError, 1)}</strong> <span className="muted">tracking error</span></span>
            <span><strong>{bench.infoRatio.toFixed(2)}</strong> <span className="muted">information ratio</span></span>
          </div>
          <LineChart
            data={perf} height={240} label={`Portfolio cumulative return compared with ${p.benchmarkLabel}`}
            series={[{ key: 'portfolio', label: 'Portfolio', color: C.value }, { key: 'benchmark', label: p.benchmarkLabel, color: C.cost, width: 1.5, dash: true }]}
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

      <Card title="Recent activity" aside={<a className="link" href={`${prefix}activity`}>All activity</a>}>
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
  const maxWeight = Math.max(...p.holdings.map((h) => h.weight), 0.0001)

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
                <td className="r num">
                  <span className="weight-cell">
                    <span className="weight-bar" aria-hidden="true"><span style={{ width: `${Math.min(h.weight / maxWeight, 1) * 100}%` }} /></span>
                    {f.pct(h.weight, 1)}
                  </span>
                </td>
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

function Activity({ p }) {
  const sells = p.activity.filter((a) => a.side === 'SELL')
  const buys = p.activity.filter((a) => a.side === 'BUY')
  const wins = sells.filter((a) => a.realized > 0).length
  const t = p.totals
  return (
    <>
      <div className="tiles">
        <Tile label="Realized P&L" value={<Signed v={t.realized} />} sub="Matched oldest lots first, after fees" />
        <Tile label="Trades" value={buys.length + sells.length} sub={`${buys.length} buys · ${sells.length} sells`} />
        <Tile label="Winning sells" value={sells.length ? f.pct(wins / sells.length, 0) : '—'} sub={`${wins} of ${sells.length}`} />
        <Tile label="Net contributions" value={f.money0(t.netContributions)} sub="Deposits minus withdrawals" />
      </div>
      <Card title="Activity"><ActivityTable rows={p.activity} /></Card>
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

function News({ url }) {
  const { data, error, loading } = usePoll(url, 0)
  if (loading && !data) return <Card title="News"><p className="muted">Loading headlines…</p></Card>
  if (error) return <Card title="News"><p className="down">Couldn't load news: {error}</p></Card>
  if (!data.articles.length && data.source === 'newsapi') {
    return <Card title="News"><p className="muted">No recent headlines name the companies you hold.</p></Card>
  }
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
    <Card title="News" aside={<span className="muted small">via NewsAPI · ranked by position size and recency</span>}>
      <ul className="news">
        {data.articles.map((a) => (
          <li key={a.url}>
            <a href={a.url} target="_blank" rel="noreferrer noopener">{a.title}</a>
            <div className="muted small">
              {a.about.join(', ')} · {a.source}{a.alsoIn.length > 0 && ` (also ${a.alsoIn.join(', ')})`} · {f.date(a.publishedAt)}
            </div>
            {a.summary && <p className="small">{a.summary}</p>}
          </li>
        ))}
      </ul>
    </Card>
  )
}

// ---------- shell ----------

function Dashboard({ route, p, poll, onChanged, currency, name }) {
  const { view, pid } = route
  if (view === 'transactions') return <TransactionsView pid={pid} currency={currency} onChanged={onChanged} />
  if (view === 'snapshots') return <SnapshotsView pid={pid} />
  if (view === 'ask') return <Ask key={pid ?? 'demo'} url={pid ? `/api/v1/portfolios/${pid}/ask` : '/api/v1/demo/ask'} />
  if (view === 'news') return <News url={pid ? `/api/v1/portfolios/${pid}/news` : '/api/v1/demo/news'} />
  if (!p) return null
  if (p.empty) {
    return (
      <Card title="Nothing to analyze yet">
        <div className="empty">
          <p className="muted">This portfolio has no transactions. Add some, or import a CSV, and the analytics appear here.</p>
          <p><a className="btn primary" href={`#/p/${pid}/transactions`}>Go to transactions</a></p>
        </div>
      </Card>
    )
  }
  return (
    <>
      {poll.error && <div className="banner">Couldn't refresh ({poll.error}). Showing the last good data.</div>}
      {!poll.error && p.warning && p.source !== 'demo' && <div className="banner">{p.warning}</div>}
      {view === 'overview' && <Overview p={p} prefix={pid ? `#/p/${pid}/` : '#/'} />}
      {view === 'holdings' && <Holdings p={p} />}
      {view === 'activity' && <Activity p={p} />}
      {view === 'risk' && <Risk p={p} />}
      {view === 'report' && <Report p={p} name={name} pid={pid} from={route.from} />}
      {view === 'alerts' && <Alerts key={pid} pid={pid} p={p} />}
      {view === 'lab' && <Lab key={pid ?? 'demo'} url={pid ? `/api/v1/portfolios/${pid}/lab` : '/api/v1/demo/lab'} p={p} />}
    </>
  )
}

export default function App() {
  const route = useRoute()
  const [user, setUser] = useState(undefined) // undefined while checking, null when signed out
  const [portfolios, setPortfolios] = useState([])

  const loadPortfolios = useCallback(() => api('GET', '/api/v1/portfolios').then((r) => setPortfolios(r.portfolios)), [])
  useEffect(() => {
    api('GET', '/api/v1/auth/me').then((r) => setUser(r.user), () => setUser(null))
  }, [])
  useEffect(() => { if (user) loadPortfolios().catch(() => {}) }, [user, loadPortfolios])
  useEffect(() => {
    const out = () => { setUser(null); setPortfolios([]) }
    addEventListener('ie:signed-out', out)
    return () => removeEventListener('ie:signed-out', out)
  }, [])

  const isDash = route.page === 'dash'
  const url = !isDash || ['news', 'transactions', 'snapshots'].includes(route.view) ? null
    : route.pid ? `/api/v1/portfolios/${route.pid}/analytics` : '/api/v1/demo/portfolio'
  const poll = usePoll(url, REFRESH_MS)
  const p = poll.data

  const current = route.pid ? portfolios.find((x) => x.id === route.pid) : null
  const views = route.pid ? PORTFOLIO_VIEWS : DEMO_VIEWS
  const viewTitle = isDash ? views.find(([k]) => k === route.view)[1] : PAGES[route.page]
  const title = isDash && route.pid ? `${current?.name ?? 'Portfolio'} · ${viewTitle}` : viewTitle
  useEffect(() => { document.title = `${title} · InvestEdge` }, [title])
  const currency = route.pid ? p?.baseCurrency ?? current?.baseCurrency : 'USD'
  f.setCurrency(currency)

  // Signed-out visitors on a private page go to sign in; signed-in ones don't need the auth pages.
  // Reads the live hash, not route state, which lags a render behind: otherwise a sign-out that already moved
  // to the welcome screen is bounced to sign in, and a new guest is bounced off their sample portfolio.
  const needsAuth = route.page === 'portfolios' || (isDash && route.pid)
  useEffect(() => {
    const live = parseHash()
    if (user === null && (live.page === 'portfolios' || live.pid)) location.hash = '#/login'
    if (user && ['login', 'register', 'welcome'].includes(live.page)) location.hash = '#/portfolios'
  }, [user, needsAuth, route.page])

  const signedOut = () => {
    setUser(null)
    setPortfolios([])
    location.hash = '#/'
  }
  const signOut = async () => {
    if (user?.guest && !confirm('Signing out deletes this guest session and every change you made in it.')) return
    await api('POST', '/api/v1/auth/logout').catch(() => {})
    signedOut()
  }
  const prefix = route.pid ? `#/p/${route.pid}/` : '#/'

  if (route.page === 'welcome' && !user) {
    return user === null ? <Welcome onGuest={(r) => { setUser(r.user); location.hash = `#/p/${r.portfolioId}/overview` }} /> : null
  }

  return (
    <div className="shell">
      <aside className="side">
        <a className="brand" href={user ? '#/portfolios' : '#/'}><Logo /><span>InvestEdge</span></a>
        {user && (
          <div className="switcher">
            <label htmlFor="portfolio-switch" className="eyebrow">Portfolio</label>
            <select id="portfolio-switch" value={route.pid ?? ''} onChange={(e) => {
              location.hash = e.target.value ? `#/p/${e.target.value}/overview` : '#/overview'
            }}>
              <option value="">Demo portfolio</option>
              {portfolios.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </div>
        )}
        <nav aria-label="Views">
          {views.map(([k, label]) => (
            <a key={k} href={`${prefix}${k}`} className={isDash && k === route.view ? 'on' : ''}
              aria-current={isDash && k === route.view ? 'page' : undefined}>{label}</a>
          ))}
        </nav>
        <div className="account">
          {user ? (
            <>
              <a href="#/portfolios" className={route.page === 'portfolios' ? 'on' : ''}>Manage portfolios</a>
              {user.guest
                ? <div className="muted small">Guest session, deleted when you sign out or after 24 hours</div>
                : <div className="muted small ellipsis" title={user.email}>{user.email}</div>}
              <button className="btn" onClick={signOut}>Sign out</button>
            </>
          ) : user === null && (
            <>
              <a className="btn primary" href="#/register">Create account</a>
              <a className="btn" href="#/login">Sign in</a>
            </>
          )}
        </div>
        <ThemeSwitch />
        <div className="side-foot muted small">C++ engine · Node API · React</div>
      </aside>

      <main className="main">
        <header className="top">
          <h1>{title}</h1>
          {isDash && url && (
            <div className="top-meta">
              {p && !p.empty && (p.source === 'demo'
                ? <span className="badge warn" title={p.warning ?? 'No TWELVEDATA_API_KEY set'}><span aria-hidden="true">◆</span> {route.pid ? 'Simulated prices' : 'Demo data · simulated prices'}</span>
                : <span className="badge"><span className="dot" /> Live · Twelve Data</span>)}
              {p?.fx?.length > 0 && (
                <span className="muted small" title="Prices, trades and dividends converted at each day's closing rate">
                  In {p.baseCurrency} · {p.fx.map((x) => `${x.pair} ${x.rate.toFixed(4)}`).join(' · ')}
                </span>
              )}
              {p?.asOf && <span className="muted small">As of {f.date(p.asOf)}</span>}
              {poll.updated && <span className={`muted small ${poll.loading ? 'pulse' : ''}`}>Updated {poll.updated.toLocaleTimeString()}</span>}
            </div>
          )}
        </header>

        {user && !user.guest && user.emailVerified === false && route.page !== 'verify' && <VerifyBanner email={user.email} />}
        {(route.page === 'login' || route.page === 'register') && (
          <AuthPage mode={route.page} onAuthed={(u) => { setUser(u); location.hash = '#/portfolios' }} />
        )}
        {route.page === 'forgot' && <ForgotPage />}
        {route.page === 'reset' && <ResetPage token={route.token} onAuthed={(u) => { setUser(u); location.hash = '#/portfolios' }} />}
        {route.page === 'verify' && (
          <VerifyPage token={route.token} onVerified={() => api('GET', '/api/v1/auth/me').then((r) => setUser(r.user), () => {})} />
        )}
        {route.page === 'portfolios' && user && (
          <>
            <PortfoliosPage portfolios={portfolios} reload={loadPortfolios} />
            <AccountCard onDeleted={signedOut} guest={user.guest} />
          </>
        )}

        {isDash && url && !p && poll.error && (
          poll.status === 404
            ? <Card title="Portfolio not found"><p className="muted">It may have been deleted. <a className="link" href="#/portfolios">Back to your portfolios</a></p></Card>
            : poll.status === 502 || poll.status === 503
              ? <Card title="Prices aren't available yet"><p className="down">{poll.error}</p><p className="muted">Retrying automatically.</p></Card>
            : poll.status !== 401 && (
              <Card title="Can't reach the analytics API">
                <p className="down">{poll.error}</p>
                <p className="muted">Build the engine with <code>make -C engine</code>, then start the API with <code>npm run dev</code> in <code>backend/</code>.</p>
              </Card>
            )
        )}
        {isDash && url && !p && !poll.error && <p className="muted">Loading portfolio…</p>}

        {isDash && (!route.pid || user) && (
          <div className="view">
            <Dashboard route={route} p={p} poll={poll} currency={currency} name={route.pid ? current?.name ?? 'Portfolio' : 'Demo portfolio'} onChanged={() => { poll.reload(); loadPortfolios().catch(() => {}) }} />
          </div>
        )}

        <footer className="foot muted small">
          {isDash && p?.source === 'demo' ? 'Prices are simulated for demonstration. ' : ''}For learning and analysis only, not investment advice.
        </footer>
      </main>
    </div>
  )
}
