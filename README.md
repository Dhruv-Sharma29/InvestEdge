# InvestEdge

A portfolio analytics dashboard. You give it a trade log, and a C++ engine
replays it day by day to compute FIFO cost basis, realized and unrealized
P&L, time-weighted returns and risk metrics. A Node API feeds the results
to a React dashboard.

It runs with **zero setup and no API keys**. Without keys it uses a
deterministic simulated market, clearly labeled in the UI. Add a Twelve Data
key to use real daily closes.

![Overview](screenshots/overview.png)

| Holdings | Risk |
|---|---|
| ![Holdings](screenshots/holdings.png) | ![Risk](screenshots/risk.png) |

## What it computes

| Metric | How |
|---|---|
| Cost basis and realized P&L | **FIFO lot matching.** Each sell consumes the oldest open lots first (`std::deque` per symbol). Overselling is rejected. |
| Time-weighted return | Each day's return uses the holdings at the previous close, so buying more shares never registers as a gain. |
| Volatility, Sharpe, Sortino | Sample std. dev. of daily returns × √252; Sharpe with the risk-free rate at 0 (shown in the UI); Sortino counts only losing days as risk. |
| Max drawdown | Running peak of the compounded return index. |
| VaR and Expected Shortfall (95%) | Historical: the 5th-percentile daily return, and the average of the returns at or below it. |
| Benchmark (S&P 500 via SPY) | Beta, Jensen's alpha, correlation, tracking error and information ratio, with both return series rebased to the selected range. |
| Rolling volatility | 20-day sliding window with an O(1) Welford update. A running sum of squares was tried first; a unit test caught it losing precision. |
| Share of risk | Weight × beta to the portfolio, per holding. Shows which positions drive the swings (in the demo, NVDA is 16% of the value but ~32% of the risk). |
| Top movers | Max- and min-heap over day change. |

## Architecture

```
frontend/  React + Vite. Hand-written SVG charts, no chart library.
   │  GET /api/portfolio, /api/news   (polls every 15 s)
backend/   Node + Express. Loads data/*.csv, fetches prices, runs the engine.
   │  stdin: CSV sections (#securities, #trades, #prices)   stdout: one JSON report
engine/    C++17, no dependencies. Parsing, FIFO ledger, risk math, JSON writer.
```

The engine is a pure function from CSV to JSON. That keeps it testable
without a network, and the server never builds a command line from request
input.

## Run it

Needs Node 22.9+, `make` and a C++17 compiler (clang or g++).

```bash
npm run setup     # build the engine, install dependencies
npm start         # build the UI and serve everything on http://localhost:5055
```

For development with hot reload, use two terminals:

```bash
npm --prefix backend run dev      # API on :5055
npm --prefix frontend run dev     # UI on :5173, proxies /api
```

Tests:

```bash
npm test               # engine unit tests with hand-derived expected values
make -C engine check   # 14 metrics vs an independent Python implementation, to 1e-9
```

Every formula convention (annualization, VaR index, Sortino target and so on)
is pinned down in [docs/engine-contract.md](docs/engine-contract.md). The
roadmap and status are in [docs/plan.md](docs/plan.md).

## Use your own data

- `backend/data/securities.csv`: `symbol,name,sector`
- `backend/data/trades.csv`: `date,symbol,side,qty,price` (side is `BUY` or `SELL`)

Copy `backend/.env.example` to `backend/.env` and set `TWELVEDATA_API_KEY`
for real daily closes, and `NEWSAPI_KEY` for headlines. With no news key, the
News page stays empty rather than showing invented headlines.

## Limitations

- One currency (USD). Mixing USD and INR holdings needs FX conversion, which isn't built.
- Daily closes only; "live" in demo mode is a simulated tick on the latest bar.
- No cash balance, dividends, splits or fees in the ledger.
- Twelve Data's free tier is rate-limited. Responses are cached for 15 minutes, so the first load with many symbols can be slow.
- Not investment advice. Built for learning portfolio math and full-stack design.

## License

MIT
