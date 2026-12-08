# Engine contract (v0)

The C++ engine (`engine/build/investedge-engine`) is a pure function: CSV
sections on stdin, one JSON object on stdout. It has no network or file access.
On invalid input it writes `engine: <message>` to stderr and exits 1. Phase 4 of
the [plan](plan.md) replaces this with a versioned JSON contract.

## Input

Sections start with `#name`. The line after each marker is a header and is skipped.

```
#securities
symbol,name,sector
AAPL,Apple Inc.,Technology
#trades
date,symbol,side,qty,price
2025-12-02,AAPL,BUY,40,197.13
#benchmark            (optional)
symbol
SPY
#prices
date,symbol,close
2025-12-01,AAPL,196.40
```

Validation (all errors are fatal):
- `side` is `BUY` or `SELL`; `qty`, `price` and `close` are positive, finite numbers.
- Every traded symbol is in `#securities` and has prices; the benchmark has prices.
- At least two distinct price dates.
- A sell may not exceed the open quantity at that point in the replay.
- Commas inside fields are not supported (no CSV quoting).

## Data handling

| Rule | Behavior |
|---|---|
| Date order | ISO `YYYY-MM-DD`, compared as strings. Trades are stably sorted by date. |
| Missing bar | Carry the last close forward. |
| Leading gap | Use the symbol's first known close (wrong for a mid-window IPO). |
| Trade timing | Trades dated on or before a price date apply at that day's close. Trades after the last price date apply at the end. |
| Cost basis | FIFO lots per symbol. |

## Methodology

`r` is the series of daily portfolio returns; `b` is the benchmark's returns on the same days.

| Output | Definition |
|---|---|
| Daily return | `Σ qᵢ(t−1)·(pᵢ(t) − pᵢ(t−1)) / Σ qᵢ(t−1)·pᵢ(t−1)`, using holdings at the previous close. Trades never count as returns (time-weighted). |
| `totalReturn` | `Π(1 + r) − 1` |
| `annVol` | sample stdev (n − 1) of `r` × √252 |
| `sharpe` | `mean(r) / stdev(r) × √252`, risk-free rate = 0 |
| `sortino` | `mean(r) / √(Σ min(r,0)² / n) × √252`, target 0; 0 when there are no losing days |
| `maxDrawdown` | min over time of `index / running peak − 1`, where index = `Π(1 + r)` |
| `var95` | `−sorted(r)[⌊0.05·(n−1)⌋]`, floored at 0 |
| `es95` | `−mean(sorted(r)[0 … ⌊0.05·(n−1)⌋])`, the average of the returns at or below the VaR return |
| `rollingVol` | 20-day window, sample stdev × √252, sliding Welford update |
| holding `beta` | `cov(rᵢ, r) / var(r)` over days the portfolio was invested |
| holding `riskShare` | `weight × beta`; sums to about 1 |
| benchmark `beta` | `cov(r, b) / var(b)` |
| benchmark `alpha` | `(mean(r) − beta·mean(b)) × 252` (Jensen's alpha, risk-free rate = 0) |
| `correlation` | Pearson correlation of `r` and `b` |
| `trackingError` | sample stdev of `r − b` × √252 |
| `infoRatio` | `mean(r − b) × 252 / trackingError` |

## Output (top level)

`asOf`, `totals`, `holdings[]`, `sectors[]`, `movers`, `series[]`, `risk`
(including `rollingVol[]` and `drawdown[]`), `benchmark` (only with a `#benchmark`
section; includes `performance[]`), and `activity[]` (newest first; `realized` is
`null` for buys). Numbers are printed with 10 significant digits; non-finite
values are printed as `null`.

## Verification

- `make -C engine test`: unit tests with hand-derived expected values.
- `make -C engine check`: compares 14 outputs against an independent Python
  implementation (`tests/reference_check.py`) on a frozen fixture, to a relative
  tolerance of 1e-9.
