# InvestEdge development plan

A full-stack software engineering and quantitative finance portfolio project:
portfolio tracking, historical performance, risk analysis, benchmark comparison
and hypothetical scenarios. It is an academic and personal project, not
investment advice or a brokerage service.

**Rule:** a financial calculation is done only when its output has been
independently validated, not when the dashboard shows it.

## Architecture

A modular monolith. The React frontend calls a versioned REST API in Node.js and
Express. Node orchestrates; the C++17 engine is the numerical source of truth.
PostgreSQL holds persistent data from Phase 1. External providers: Twelve Data
(prices), NewsAPI (news), an LLM behind the backend (Ask InvestEdge).

Existing files move into the target structure incrementally; the working
project is not rewritten just to match a folder layout.

## Modules

1. **Portfolio intelligence**: portfolios, transactions, FIFO, P&L, TWR and MWR, dividends and fees, allocation
2. **Risk intelligence**: volatility, Sharpe, Sortino, drawdown, VaR and ES, beta and alpha, correlation and covariance, risk contribution, tracking error and information ratio
3. **Market intelligence**: prices, history, instrument info, news, movers
4. **Portfolio lab**: mean-variance optimization, efficient frontier, Monte Carlo, stress tests, what-if
5. **Ask InvestEdge**: explains verified numbers; never computes or invents them
6. **News intelligence**: holding-related news, relevance, deduplication, attribution
7. **Monitoring and alerts**: price, drawdown, volatility, concentration and benchmark alerts
8. **Reporting**: performance and risk reports, CSV and PDF export, reproducible summaries

## Roadmap and status

Every item below is done. How each phase closed, with its evidence, is in
[docs/08-roadmap.md](docs/08-roadmap.md).

### Phase 0: Stabilize (week 1) (done)
- S&P 500 comparison (beta, alpha, correlation, tracking error, information ratio)
- Sortino and Expected Shortfall
- Unit tests with hand-derived values; independent Python reference check (14/14 metrics)
- Sample data labeled as fictional (`backend/data/README.md`)
- Secrets review: keys only in git-ignored `backend/.env`; history checked clean
- CI: engine tests, reference check, frontend build
- Methodology written down in [docs/02-engine-contract.md](docs/02-engine-contract.md)

### Phase 1: Backend and database (weeks 2–3) (done)
- PostgreSQL 17 in Docker, forward-only SQL migrations under an advisory lock
- Email and password accounts (scrypt), server-side sessions stored as hashes, login throttling
- Per-user ownership on every portfolio query; another user's portfolio is a 404
- Structured JSON logs with request ids; one error format; CSRF guards
- `/api/v1` prefix; backend in TypeScript; integration tests against a real database
- Decimal-safe money columns land with the transactions table in Phase 2

### Phase 2: Portfolio management (weeks 4–5) (done)
- Sign-in, portfolio list and transaction ledger in the UI; analytics for each portfolio
- Transactions with exact `NUMERIC` money, per-type validation, and an oversell check over the whole history
- CSV import: preview, per-line errors, duplicate detection, all-or-nothing commit
- Cash ledger with auto-funding, dividends and fees; money-weighted return (validated against the Python reference, 21/21 metrics)
- CSV export, with spreadsheet formula injection defused

### Phase 3: Market data (weeks 6–7) (done)
- One provider interface with two implementations: seeded demo market and Twelve Data
- Postgres price cache with incremental top-ups, a per-minute request budget, stale-data fallback, no silent simulated prices in live mode; provider status in `/health`
- Instrument lookup and search (name, exchange, currency, type); unknown tickers refused; per-portfolio news
- Demo and live modes, labeled in the UI
- Base currency per portfolio, with daily-rate conversion of prices, trades and dividends
- Sectors beyond the built-in list need a paid data plan (`/profile`), so they stay "Unclassified"

### Phase 4: Quantitative analytics (weeks 8–9) (done)
- Benchmark, beta, alpha, correlation, Sortino, ES
- Versioned engine contract (`contract`, `engineVersion`); a different major is refused on both sides; the output shape is pinned in CI
- Engine integrated with persistent portfolios (since Phase 2)
- Analytics snapshots: exact input and output saved; verify re-runs the engine and lists any differences; input downloadable to re-run by hand
- Input stays CSV sections rather than JSON: it is the documented, versioned contract, and a JSON parser would be the engine's first dependency

### Phase 5: Portfolio lab (weeks 10–11) (done)
- Covariance and correlation matrices (annualized, last year of daily returns)
- Mean-variance optimization, efficient frontier, constraints (long only, per-holding cap); every frontier point checked optimal by its KKT conditions in the Python reference
- Monte Carlo simulation (bootstrap of past days, seeded and replayed draw for draw by the reference; labeled as hypothetical, never a prediction)
- Historical (worst 1, 5, 21-day runs) and hypothetical (market × beta, sector, symbol) stress tests

### Phase 6: AI and news (weeks 12–13) (done)
- Holding-related news with attribution: each headline lists the holdings it names
- Question-answering backend (Ask InvestEdge) reading engine output for the owner's portfolio only (Gemini free tier). One request per question with a server-built fact sheet instead of a tool-calling loop, which would spend 2–4 of the free tier's few daily requests
- Evaluation set: every number cited must match the engine (checked on every answer; `npm run eval:ask` runs 8 fixed questions against the real model: 8/8 on 2026-12-08 with `gemini-3.5-flash-lite`)
- News relevance scoring (position size × title or summary mention × recency) and deduplication (title word overlap, other outlets kept)

### Phase 7: Security and deployment (weeks 14–15) (done)
- Production Docker image, Compose stack and Caddy HTTPS with security headers, sized for a free Google Cloud e2-micro ([docs/07-deployment.md](docs/07-deployment.md)); CI builds the image
- Rate limits per address or account on sign-in, sign-up, account deletion, the public demo lab and Ask InvestEdge, and the signed-in lab, Ask InvestEdge and CSV import, with `Retry-After`
- Security tests: a session on every private route, ownership on every portfolio route (and on child ids), CSRF, oversized bodies (found a 500, now 413), no stack traces in errors, SQL as data, rate limits
- Monitoring: `/health` answers 503 when the database or engine is down (for an uptime monitor) and reports uptime, memory and 5xx counts; JSON request logs with request ids; Docker log rotation
- Account deletion (password confirmed, cascades) · full data export (JSON: portfolios, transactions, snapshots with reports) · per-portfolio transactions CSV
- Nightly database backups, kept 14 days on the VM (copying them off the VM is the owner's step, see [docs/07-deployment.md](docs/07-deployment.md))
- End-to-end test in Chrome (Playwright): the demo, sign-up, portfolio, manual and CSV transactions, a session ended elsewhere, data download, account deletion; runs in CI

### Phase 8: Demonstration (week 16) (done)
- Demo datasets: three importable portfolios (balanced, concentrated, rupee-based) filled at real closes, plus an import sample with duplicates and errors ([demo-data](docs/demo-data/README.md)); a test keeps them importable
- Walkthrough recording: a script drives Chrome through the whole workflow with captions and records a video and screenshots against any running instance
- Full workflow documented in [walkthrough.md](docs/walkthrough.md): register → import → analyze → benchmark → simulate → ask a question → export, then account deletion (alerts, report period and dark theme added 2026-12-13)

### Alerts (module 7) (done)
- Rules: price above or below, drawdown, rolling volatility, concentration, trailing the benchmark; at most 20 a portfolio, no duplicates
- Edge-triggered: logged when a condition starts to hold, re-armed when it clears; a row lock keeps concurrent checks from logging twice (a test removes the lock and fails)
- Checked on creation, on demand and on a server timer (`ALERT_CHECK_MINUTES`); in-app only, no email
- Alerts view with status and history; included in the account export; deleted with the account

### Reporting (module 8) (done)
- Report view: summary, value and benchmark charts, risk table with definitions, holdings, sectors and full activity on one sheet
- PDF through the browser's print dialog, with A4 print styles; an e2e test prints it and checks the page count
- Reproducible: the report states the engine version, contract and SHA-256 of the engine input, the same hash a snapshot of that data stores
- Report period: full history, year to date, last 12, 6 or 3 months, or a custom start, kept in the URL; period figures (gain, time-weighted return, benchmark return, realized P&L, dividends less fees, activity, charts) are measured from the last close on or before the start, and risk, holdings and sectors stay full history or as of today and say so
- One-click PDF: `GET /portfolios/:id/report.pdf` and `/demo/report.pdf` render the Report view in headless Chrome as the requesting user; one render at a time, 20-second limit, Save as PDF kept as the fallback. Chromium takes the image from about 360 MB to about 1.4 GB

### Dark mode (done)
- Every color is a theme token; a sidebar switch picks System, Light or Dark (stored in `localStorage` as `ie-theme`, applied before the first render)
- Its own chart palette, validated with the dataviz palette validator against the dark surface `#151c2b`, and text at 4.5:1 contrast or better on both backgrounds
- Print and the PDF always use the light theme; an e2e test checks both

## Deliberately deferred

Brokerage and trade execution, automated trading, autonomous recommendations,
real-time exchange feeds, mobile apps, institutional workspaces, payments,
microservices.

## Open decisions

- **Tooling migration** (TypeScript, Tailwind, TanStack Query, CMake, GoogleTest):
  migrate incrementally, each at the phase where it pays off, keeping the existing
  tests green throughout.
- **Market data terms:** check Twelve Data's terms before showing live data on a
  public deployment; the demo mode avoids the question.
- **Indian listings:** the free Twelve Data plan prices US listings only. NSE/BSE holdings need its paid plan or another provider behind the same interface. Decided 2026-12-13: out of scope, as a portfolio project.
