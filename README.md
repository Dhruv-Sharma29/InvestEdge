# InvestEdge

A portfolio analytics dashboard. You keep a ledger of trades, deposits,
dividends and fees, and a C++ engine replays it day by day to compute FIFO
cost basis, realized and unrealized P&L, time- and money-weighted returns and
risk metrics. A Node API with accounts and PostgreSQL feeds the results to a
React dashboard.

Try the public demo without an account, or sign up to keep your own
portfolios: add transactions one by one or import a CSV (previewed,
validated and de-duplicated before anything is saved), and export it back.
Alerts watch a portfolio for a price level, a drawdown, rising volatility, one
holding growing too large or falling behind the S&P 500, and log when each
starts to hold. The Report view turns any portfolio into an A4 PDF, for the
full history, the year to date, the last 12, 6 or 3 months or a custom start:
summary, benchmark, risk, holdings, activity and the engine version plus a
SHA-256 of the exact engine input, so a saved snapshot can show which data
produced it. Download PDF renders it on the server in headless Chrome; Save
as PDF uses the browser's print dialog. A switch in the sidebar picks a light
or dark theme, or follows the system setting.

It runs with **no API keys**. Without keys it uses a
deterministic simulated market, clearly labeled in the UI. Add a Twelve Data
key to use real daily closes, cached in Postgres so the free plan's limits
stretch. Portfolios can be valued in rupees, euros or other currencies: a
dollar stock in a rupee portfolio is converted at each day's rate.

![Overview](screenshots/overview.png)

| Holdings | Risk |
|---|---|
| ![Holdings](screenshots/holdings.png) | ![Risk](screenshots/risk.png) |

**[Walkthrough](docs/walkthrough.md)** of the full workflow, from sign-up and a CSV
import to the lab, Ask InvestEdge and export, with screenshots. To try it yourself,
import one of the [demo portfolios](docs/demo-data/README.md).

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

## Architecture

```
frontend/  React + Vite. Hand-written SVG charts, no chart library.
   │  /api/v1/demo/*   (polls every 15 s)    /api/v1/auth, /api/v1/portfolios
backend/   Node + Express 5, TypeScript. Accounts, sessions, portfolios; runs the engine.
   │  stdin: CSV sections (#securities, #trades, #benchmark, #prices)   stdout: one JSON report
engine/    C++17, no dependencies. Parsing, FIFO ledger, risk math, JSON writer.
   PostgreSQL 17 (Docker): users, sessions, portfolios, transactions, market-data cache. Plain-SQL migrations.
```

The engine is a pure function from CSV to JSON. That keeps it testable
without a network, and the server never builds a command line from request
input.

## Run it

Needs Node 24+, Docker, `make` and a C++17 compiler (clang or g++).

```bash
npm run setup     # build the engine, install dependencies
npm run db:up     # PostgreSQL in Docker, bound to 127.0.0.1 only
npm start         # build the UI and serve everything on http://localhost:5055
```

The demo dashboard works without the database; accounts and portfolios need it.
Migrations run on startup.

For development with hot reload, use two terminals:

```bash
npm --prefix backend run dev      # API on :5055
npm --prefix frontend run dev     # UI on :5173, proxies /api
```

Tests:

```bash
npm test               # engine unit tests, Python cross-check, API typecheck and integration tests
npm run test:e2e       # builds the UI, then drives it in your installed Google Chrome
make -C engine check   # every metric, the lab's optimality conditions and Monte Carlo vs an independent Python implementation
```

The API tests run against a real Postgres (`investedge_test`, created by the
compose file). A security suite checks every private route for a session and
every portfolio route against another user, rate limits, CSRF guards, error
bodies and account deletion. The end-to-end test signs up, builds a portfolio,
downloads its data and deletes the account in a real browser. What each layer
proves is in [docs/testing.md](docs/testing.md).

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

## Deploy

[docs/deployment.md](docs/deployment.md) walks through running it on a free
Google Cloud e2-micro VM: one `docker compose -f compose.prod.yml up -d --build`
starts Postgres, the app and Caddy (automatic HTTPS). The whole stack idles at
about 110 MB of RAM.

## Limitations

- Daily closes only; "live" in demo mode is a simulated tick on the latest bar.
- No stock splits yet, and dividends are entered by hand.
- Twelve Data's free plan prices US listings only (Indian exchanges need its paid plan) and allows 8 requests a minute: a portfolio with more than 8 new symbols fills in over a couple of minutes, with a message saying so. After that, only new bars are fetched.
- No sector data on the free plan beyond the built-in list.
- The lab assumes the last year of returns is representative; its optimized mixes and simulations describe that history and say nothing certain about the future.
- Ask InvestEdge's number check catches figures that aren't in the engine output, not a wrong explanation built from the right figures.
- Not investment advice. Built for learning portfolio math and full-stack design.

The full risk register is in [docs/risks.md](docs/risks.md).

## Documentation

Start at the [docs index](docs/README.md). The main documents:

| Doc | What it settles |
|---|---|
| [Charter](docs/charter.md) | The problem, scope, non-goals and success criteria |
| [Architecture](docs/architecture.md) | Components, how an analysis runs, design decisions |
| [Engine contract](docs/engine-contract.md) | Engine input and output, and the definition of every metric |
| [API specification](docs/api-specification.md) | Routes, errors and rate limits |
| [Database schema](docs/database-schema.md) | Tables, constraints and indexes |
| [Security](docs/security.md) | Threats, controls and the tests that check them |
| [Testing and validation](docs/testing.md) | Test layers, the Python reference and CI |
| [Deployment](docs/deployment.md) | Running it on a free Google Cloud VM |
| [Plan](docs/plan.md) | Phases and status |
| [Risks and limitations](docs/risks.md) | What could mislead or fail, and what limits it |

## License

MIT
