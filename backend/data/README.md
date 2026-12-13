# Sample dataset

**These files are a fictional test portfolio, not anyone's real trades.**

| File | Contents |
|---|---|
| `securities.csv` | `symbol,name,sector` for 7 real US tickers |
| `trades.csv` | 15 fictional trades, Dec 2025 – Nov 2026 |
| `cash.csv` | A fictional opening deposit, a withdrawal, a fee and four dividends |

The trade prices were generated from the demo market simulation in
`backend/src/market.ts` (seeded, starting 2025-12-01), so every fill matches the
simulated close for its date. That makes the book internally consistent in demo
mode.

With `TWELVEDATA_API_KEY` set, the app values these fictional trades at **real**
prices, so the P&L figures no longer mean anything. Replace `trades.csv` with
your own trades before using live mode for real analysis.

`engine/tests/fixtures/sample_input.csv` freezes this book (plus a few broker fees and a 2-for-1 JPM split, with JPM's closes halved to match) and simulated prices
as of 2026-12-07. The engine's reference check (`make -C engine check`) runs on it.
