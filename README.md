# InvestEdge

A portfolio analytics app. You keep a ledger of trades, deposits, dividends
and fees; a **C++ engine** replays it day by day to compute FIFO cost basis,
P&L, time- and money-weighted returns and risk; a **Node API** with accounts
and **PostgreSQL** serves the results to a **React** dashboard. Every metric
matches **an independent Python implementation**, 444 values to a relative
tolerance of 1e-9.

> **Status:** complete (phases 0–8, alerts, reports, dark mode, stock splits,
> email confirmation and password reset, guest sessions, backups off the VM). Reference check
> 444/444, API tests 117/117, browser tests 11/11 (2026-12-13); Ask
> InvestEdge evaluation 8/8 (2026-12-08); CI green (2026-12-13). Runs with
> **no API keys** on a simulated market, labeled as such. Not yet run for
> real: a recorded VM deployment and the backup bucket. Out of scope for a
> portfolio project: Indian listings, more than one instance.

The first screen offers three ways in: sign in, create an account, or
continue as a guest. A guest gets a private copy of the sample portfolio to
edit freely, with no sign-up; it is deleted at sign-out or after 24 hours.
The read-only demo is a link away too. An account keeps your own
portfolios: add transactions one by one or import a CSV (previewed,
validated and de-duplicated before anything is saved), and export it back.
Portfolios can be valued in rupees, euros or other currencies, converted at
each day's rate. Alerts watch for a price level, a drawdown, rising
volatility, one holding growing too large or falling behind the S&P 500. The
Report view makes an A4 PDF for any period, stating the engine version and a
SHA-256 of the exact engine input. Ask InvestEdge explains the numbers in
plain language. A sidebar switch picks a light or dark theme.

| Welcome | Overview |
|---|---|
| ![Welcome](screenshots/welcome.png) | ![Overview](screenshots/overview.png) |

| Holdings | Risk |
|---|---|
| ![Holdings](screenshots/holdings.png) | ![Risk](screenshots/risk.png) |

**[Walkthrough](docs/walkthrough.md)** of the full workflow, from the first screen and a guest session through sign-up, a CSV
import to the lab, Ask InvestEdge and export, with screenshots. To try it yourself,
import one of the [demo portfolios](docs/demo-data/README.md).

## Architecture

```mermaid
flowchart LR
    UI[React UI] -->|JSON, session cookie| API[Node + Express 5<br/>accounts, ownership,<br/>ledger, prices, FX, alerts]
    API -->|stdin: CSV sections| ENG[C++17 engine<br/>pure function]
    ENG -->|stdout: one JSON report| API
    API <--> PG[(PostgreSQL 17)]
    API -. optional .-> EXT[Twelve Data, NewsAPI,<br/>Gemini]
    FIX[Frozen fixture] --> ENG
    FIX --> REF[Python reference]
    ENG --> CMP{444 values<br/>to 1e-9}
    REF --> CMP
```

The engine has no network, file or clock access, so the same input always
gives the same output, a snapshot can be re-run years later, and no request
data ever reaches a command line. Node decides who may see what and gathers
the data; it never computes a number shown to a user. Components and the
eight design decisions are in [docs/01-architecture.md](docs/01-architecture.md);
every formula is defined in [docs/02-engine-contract.md](docs/02-engine-contract.md).

## Results

### Correctness: every metric checked twice

| Check | Result | Command |
| --- | --- | --- |
| Independent Python implementation, frozen fixture with fees, deposits, a withdrawal, dividends and a split | 444/444 values to 1e-9 (21 portfolio metrics, 423 lab values) | `make -C engine check` |
| Every efficient-frontier portfolio optimal by its KKT conditions | All 15 points | same |
| Monte Carlo replayed draw for draw with the reference's own SplitMix64 | Exact | same |
| Output shape pinned to the contract | 155 key paths, contract 1.2 | same |
| Hand-worked unit tests | 19/19 | `make -C engine test` |

### The product around it

| Check | Result | Command |
| --- | --- | --- |
| API against a real Postgres: ownership on every route, oversell under edits, CSV import, snapshots, alerts, rate limits, password reset, guest sessions | 117/117 | `npm --prefix backend test` |
| The built UI in Google Chrome: demo, sign-up, import, report and PDF, dark theme, alerts, email confirmation and password reset, guest sessions, export, account deletion | 11/11 | `npm run test:e2e` |
| Ask InvestEdge cites only engine numbers, recommends no trade, predicts nothing | 8/8 on `gemini-3.5-flash-lite` | `npm --prefix backend run eval:ask` |

**Scope of the claim.** The numbers follow the written definitions exactly.
Not claimed: matching a broker's statement, forecasting (the lab describes the
last year and is labeled hypothetical), or correct reasoning from Ask
InvestEdge beyond its numbers. Every result above, with its date, is in
[docs/06-evaluation.md](docs/06-evaluation.md).

### Bugs the checks found (each reproduced, then fixed)

1. **Rolling volatility drifted:** a running sum of squares lost precision. A hand-worked unit test caught it; the engine uses Welford's update.
2. **Oversized bodies returned 500:** the security suite found it; now 413.
3. **A month-13 report date returned 500:** now 400 with a field error, tested with other near-dates.
4. **Snapshots and live analytics disagreed on a key:** the existing snapshot test caught it when `inputSha256` was added.
5. **The concurrency test was proven, not assumed:** removing the alert row lock makes it fail.

Details in [docs/11-implementation-notes.md](docs/11-implementation-notes.md).

## What it computes

| Metric | How |
|---|---|
| Cost basis and realized P&L | **FIFO lot matching.** Each sell consumes the oldest open lots first (`std::deque` per symbol). Overselling is rejected. |
| Cash ledger | Sale proceeds and dividends stay in the portfolio as cash. A day that ends overdrawn (a buy with no recorded deposit) counts the shortfall as a deposit, so ledgers without cash records still work. |
| Time-weighted return | Each day chains the market move on what was already held with that day's events measured on the new base, with `V` including cash: deposits and withdrawals never count as gains (a big deposit can't swamp a small base), but fees and dividends do. |
| Money-weighted return | IRR of the actual deposits and withdrawals, by bisection. Annualized only when the history covers a year, since annualizing a short period overstates it. |
| Volatility, Sharpe, Sortino | Sample std. dev. of daily returns × √252; Sharpe with the risk-free rate at 0 (shown in the UI); Sortino counts only losing days as risk. |
| Max drawdown | Running peak of the compounded return index. |
| VaR and Expected Shortfall (95%) | Historical: the 5th-percentile daily return, and the average of the returns at or below it. |
| Benchmark (S&P 500 via SPY) | Beta, Jensen's alpha, correlation, tracking error and information ratio, with both return series rebased to the selected range. |
| Rolling volatility | 20-day sliding window with an O(1) Welford update. A running sum of squares was tried first; a unit test caught it losing precision. |
| Share of risk | Weight × beta to the portfolio, per holding. Shows which positions drive the swings (in the demo, NVDA is about 13% of the value but about 30% of the risk). |
| Top movers | Max- and min-heap over day change. |
| Efficient frontier (Lab) | Long-only mean-variance optimization with a per-holding cap, solved by accelerated projected gradient. The Python reference doesn't re-run an optimizer: it proves each portfolio optimal from its KKT conditions. |
| Monte Carlo (Lab) | Bootstrap of past days of the current mix from a seeded SplitMix64, replayed draw for draw by the reference. Labeled hypothetical. |
| Stress tests (Lab) | Worst 1, 5 and 21-day runs in the history, plus market (× beta), sector and single-stock shocks. |

## Quick start

Requirements: Node 24+, Docker, `make`, a C++17 compiler and Python 3.

```bash
npm run setup          # build the engine, install dependencies
make -C engine check   # 444 values vs the Python reference, before anything else runs
npm run db:up          # PostgreSQL 17 in Docker, bound to 127.0.0.1 only
npm start              # build the UI, serve everything on http://localhost:5055
npm test               # engine, reference, type check, API tests
npm run test:e2e       # the built UI in your installed Google Chrome
```

[start.md](start.md) is the guided version, with what to look at while it
runs. Steps that need an API key, an image build or a server are in
[RUNBOOK.md](RUNBOOK.md); deploying to a free Google Cloud VM is in
[docs/07-deployment.md](docs/07-deployment.md) (the stack idles at about
110 MB).

## Use your own data

Create an account, make a portfolio, and add transactions or import a CSV with
the columns `date,type,symbol,quantity,price,fee,amount,note`. Types are `BUY`,
`SELL`, `DEPOSIT`, `WITHDRAWAL`, `DIVIDEND` and `FEE`. A sell that would exceed
the shares held at that date is rejected, including one created by deleting or
back-dating an earlier buy.

The symbol field suggests tickers from the market-data provider as you type,
and with a Twelve Data key an unknown ticker is refused. Each portfolio has a
base currency: prices, fees and dividends are entered in the stock's own
currency, deposits and withdrawals in the base currency. Sectors come from
`backend/data/securities.csv` (the free data plan has none), so other stocks
show as "Unclassified" and ETFs as "ETFs".

Copy `backend/.env.example` to `backend/.env` and set `TWELVEDATA_API_KEY`
for real daily closes, and `NEWSAPI_KEY` for headlines. With no news key, the
News page stays empty rather than showing invented headlines.

`GEMINI_API_KEY` (free, from Google AI Studio) turns on Ask InvestEdge. It answers
from a fact sheet of the engine's numbers for the portfolio you own, in one
request per question, and every number in an answer is checked against that
sheet; any that isn't there is flagged under the answer. On the free tier Google
may use what is sent to improve its products, and its page says so.
`npm run eval:ask` (in `backend`) asks the demo book 8 fixed questions and
fails on any unverified number, a missing figure, a trade recommendation or a
simulation presented as a prediction (8/8 on `gemini-3.5-flash-lite`). The free
models are sometimes overloaded; a busy first model gets one retry on a second.

## Repository layout

```text
engine/      C++17 engine: ledger, risk, lab, JSON writer; unit tests, Python reference, shape check
backend/     Node + Express 5 API (TypeScript): auth, portfolios, transactions, snapshots, alerts, PDF
  db/        forward-only SQL migrations
  tests/     API integration and security tests against a real Postgres
  e2e/       browser tests (playwright-core, system Chrome)
  scripts/   Ask evaluation, demo datasets, walkthrough recorder
frontend/    React 18 + Vite UI, hand-written SVG charts, light and dark themes
deploy/      Caddyfile, nightly backup script
docs/        numbered design record: 00-charter … 11-implementation-notes (index: docs/README.md)
```

## Design decisions

- **The engine is a pure function, called as a process.** CSV in, JSON out,
  no I/O of its own: testable without a network, reproducible from a stored
  input, and a crash costs one request, not the server.
- **A second implementation, not more unit tests.** The Python reference is
  written from the definitions document, not from the C++, and the optimizer
  is checked for optimality rather than compared output to output.
- **The AI explains; it never computes.** One request per question with a fact
  sheet built from engine output, and every number in the answer is checked.
- **The PDF is the Report view, printed.** Headless Chrome on the server or the
  browser's print dialog: one layout, so the PDF can't drift from the screen.

## Limitations

- Daily closes only; "live" in demo mode is a simulated tick on the latest bar.
- Splits and dividends are entered by hand (as `SPLIT` and `DIVIDEND` transactions); the free data plan has no feed for either. In demo mode the simulated market has no splits, so a `SPLIT` there only multiplies the shares.
- Twelve Data's free plan prices US listings only (Indian exchanges need its paid plan) and allows 8 requests a minute: a portfolio with more than 8 new symbols fills in over a couple of minutes, with a message saying so. After that, only new bars are fetched.
- No sector data on the free plan beyond the built-in list.
- The lab assumes the last year of returns is representative; its optimized mixes and simulations describe that history and say nothing certain about the future.
- Ask InvestEdge's number check catches figures that aren't in the engine output, not a wrong explanation built from the right figures.
- Not investment advice. Built for learning portfolio math and full-stack design.

Full register, with claim hygiene: [docs/09-risks.md](docs/09-risks.md).

## Docs

Start with [start.md](start.md) to run it locally, and [RUNBOOK.md](RUNBOOK.md)
for the steps that need keys or a server. The design record is in
[`docs/`](docs/README.md), with a reading order:

- [Charter](docs/00-charter.md): scope, non-goals, success criteria and which are met
- [Engine contract](docs/02-engine-contract.md): every metric's definition
- [Security](docs/05-security.md): each threat, its control and the test that checks it
- [Evaluation](docs/06-evaluation.md): every number above, with its command and date
- [Risks](docs/09-risks.md): claim hygiene and "how do you know the numbers are right?"
- [Implementation notes](docs/11-implementation-notes.md): where the code departs from the plan

Planning document: [PLAN.md](PLAN.md). Walkthrough with screenshots:
[docs/walkthrough.md](docs/walkthrough.md).

## License

MIT
