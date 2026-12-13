# 02 — Engine contract (1.2)

The C++ engine (`engine/build/investedge-engine`) is a pure function: CSV
sections on stdin, one JSON object on stdout. It has no network, file or clock
access, so the same input always gives the same output. On invalid input it
writes `engine: <message>` to stderr and exits 1.

## Versioning

The contract version covers both input and output, as `MAJOR.MINOR`:

- **Minor** bump: fields only added. Old readers keep working.
- **Major** bump: a field removed, renamed or changing meaning.

1.1 added the portfolio lab (`#lab`, `#shocks`, output `lab`). 1.2 added stock
splits (`#splits`, activity side `SPLIT`).

The input may start with a `#contract` section naming the version it was
written for; the engine refuses a different major instead of misreading it.
The output always starts with `contract` and `engineVersion` (the engine's own
release, bumped whenever its numbers could change). The API checks the major
and answers 502 if the engine speaks another one.

`engine/tests/fixtures/output_shape.txt` pins the output's structure: every key
path, and the version. `make -C engine check` fails if either changes without
the other; the fix is to bump `CONTRACT_VERSION` in `src/engine.hpp` and rerun
`tests/shape_check.py` with `--write`.

## Input

Sections start with `#name`. The line after each marker is a header and is skipped.

```
#contract             (optional)
version
1.2
#securities
symbol,name,sector
AAPL,Apple Inc.,Technology
#trades
date,symbol,side,qty,price,fee      (fee is optional per row; default 0)
2025-12-02,AAPL,BUY,40,197.13,1
#cash                 (optional)
date,type,symbol,amount
2025-12-01,DEPOSIT,,40000
2026-02-13,DIVIDEND,AAPL,10.4
#splits               (optional)
date,symbol,ratio     (new shares per old share: 2 is 2-for-1, 0.1 is 1-for-10)
2026-03-02,JPM,2
#benchmark            (optional)
symbol
SPY
#prices
date,symbol,close
2025-12-01,AAPL,196.40
#lab                  (optional; any setting may be left out)
name,value
maxWeight,0.4         (frontier cap per holding, 0 < x <= 1)
paths,2000            (Monte Carlo paths, 1 to 100000)
horizon,252           (trading days, 1 to 5000)
seed,1                (0 to 2^53 - 1)
#shocks               (optional; one hypothetical scenario per row)
scope,target,move
market,,-0.2          (each holding moves by beta x move)
sector,Technology,-0.25
symbol,NVDA,-0.3
```

A `#lab` or `#shocks` section turns the lab on. Its settings are validated like
everything else: unknown settings, out-of-range values and a `move` at or below
-1 are errors.

Validation (all errors are fatal):
- `side` is `BUY` or `SELL`; `qty`, `price` and `close` are positive, finite numbers; `fee` is not negative.
- Cash `type` is `DEPOSIT`, `WITHDRAWAL`, `DIVIDEND` or `FEE`; `amount` is positive; a dividend names a symbol.
- A split's `ratio` is positive and its symbol is in `#securities`.
- Every traded symbol is in `#securities` and has prices; a cash event's symbol, if any, is in `#securities`; the benchmark has prices.
- At least two distinct price dates.
- A sell may not exceed the open quantity at that point in the replay.
- Commas inside fields are not supported (no CSV quoting).

## Data handling

| Rule | Behavior |
|---|---|
| Date order | ISO `YYYY-MM-DD`, compared as strings. Trades are stably sorted by date. |
| Missing bar | Carry the last close forward. |
| Leading gap | Use the symbol's first known close (wrong for a mid-window IPO). |
| Event timing | Trades and cash events dated on or before a price date apply at that day's close, trades and cash in input order (the API sends buys before sells within a day). Events after the last price date change the totals but not the return history. |
| Splits | Closes are expected split-adjusted (Twelve Data's default), so every trade dated before a split of its symbol is restated in post-split shares before the replay: `qty × ratio`, `price ÷ ratio`, fee unchanged. Cost and proceeds do not change, so neither does P&L, and the value never shows a fake drop on the split date. A trade on the split date is already in post-split shares. Activity shows trades as entered. |
| Cost basis | FIFO lots per symbol. A buy's fee is part of its lot cost; a sell's fee comes out of its proceeds. |
| Cash | Sell proceeds and dividends add to cash; buys and fees take from it. If buys and fees leave cash negative at the end of a day, the shortfall is booked as a deposit (`autoFunded`) and cash is set to 0. Withdrawals come out after that and are never auto-funded: one larger than the cash is an error (`withdrawal on DATE exceeds the cash available (X)`). |

## Methodology

`r` is the series of daily portfolio returns; `b` is the benchmark's returns on the same days.

| Output | Definition |
|---|---|
| Daily return | `(1 + r1)(1 + r2) − 1`, with `r1 = Vpre / V(t−1) − 1` (yesterday's holdings and cash at today's close) and `r2 = V(t) / (Vpre + F(t)) − 1` (today's events on the new base). `V` is holdings at the close plus cash; `F` is that day's net deposits, auto-funding included. Skipped while `V(t−1)` is 0. Deposits never count as returns, and a large deposit is never measured against the small base before it; fees, dividends and the gap between a fill and the close do count. |
| `mwr` | Money-weighted return: the rate `g` over the whole span at which `Σ F(t)·(1+g)^((T−t)/span) = V(T)`, by bisection on `(−1, 1]`, widening the top tenfold up to `1e12` until the sign changes. If the span is at least 365 days it is annualized, `(1+g)^(365/span) − 1`, and `mwrAnnualized` is true; shorter spans report `g` itself. `null` when no rate balances. |
| `totalReturn` | `Π(1 + r) − 1` |
| `annVol` | sample stdev (n − 1) of `r` × √252 |
| `sharpe` | `mean(r) / stdev(r) × √252`, risk-free rate = 0 |
| `sortino` | `mean(r) / √(Σ min(r,0)² / n) × √252`, target 0; 0 when there are no losing days |
| `maxDrawdown` | min over time of `index / running peak − 1`, where index = `Π(1 + r)` |
| `var95` | `−sorted(r)[⌊0.05·(n−1)⌋]`, floored at 0 |
| `es95` | `−mean(sorted(r)[0 … ⌊0.05·(n−1)⌋])`, the average of the returns at or below the VaR return |
| `rollingVol` | 20-day window, sample stdev × √252, sliding Welford update |
| holding `beta` | `cov(rᵢ, r) / var(r)` over days the portfolio was invested |
| holding `weight` | holding value / total value including cash |
| holding `riskShare` | `weight × beta`; sums to about 1 (cash has beta 0) |
| benchmark `beta` | `cov(r, b) / var(b)` |
| benchmark `alpha` | `(mean(r) − beta·mean(b)) × 252` (Jensen's alpha, risk-free rate = 0) |
| `correlation` | Pearson correlation of `r` and `b` |
| `trackingError` | sample stdev of `r − b` × √252 |
| `infoRatio` | `mean(r − b) × 252 / trackingError` |

### Portfolio lab

Built from the current holdings and the last `W = min(252, dates − 1)` daily
returns of each. Annualized: mean × 252, sample covariance × 252. It describes
that history and is never a forecast.

| Output | Definition |
|---|---|
| `assets[]` | per holding: `meanReturn`, `vol` (√ of the covariance diagonal), `beta` vs the benchmark over the window (1 without one), `weight` (share of the invested value, cash excluded) |
| `correlation` | matrix, rows and columns in `assets` order |
| `frontier[]` | 15 portfolios from minimum variance to the highest return the cap allows, at evenly spaced returns. Each minimizes `w'Σw − λ·μ'w` subject to `Σw = 1`, `0 ≤ w ≤ maxWeight` (long only); `λ` is bisected to hit each return. Solved by accelerated projected gradient (FISTA with restart; projection onto the capped simplex by bisection on its threshold) until no weight moves by `1e-14`. Points carry `lambda`, `return`, `vol`, `sharpe` (risk-free 0) and `weights` |
| `minVariance` | the first frontier point (`λ = 0`) |
| `maxSharpe` | the frontier point with the highest Sharpe (the best of the 15, not the exact tangency portfolio) |
| `current` | today's invested mix on the same statistics; `lambda` is `null` |
| `monteCarlo` | `paths` paths of `horizon` days starting at `totals.value`. Each day is drawn with replacement from the window's daily returns of the current mix, cash included at 0% with weights held fixed. Draws go day by day across paths from SplitMix64 seeded with `seed`, index `next() mod W`. `bands[]` holds the `p5, p25, p50, p75, p95` path values (`sorted[⌊p·(paths−1)⌋]`) on day 0, every 5th day and the last; `probLoss` is the share of paths ending below the start |
| `stress.historical[]` | the worst compounded 1, 5 and 21-day runs of the current mix over the whole price history, with `from` (the close before) and `to`, `return` and `pnl` (`return × totals.value`) |
| `stress.scenarios[]` | per `#shocks` row: each holding moves by `beta × move` (market), `move` if its sector or symbol matches, else 0, floored at −100%; `return` is the value-weighted sum with cash unmoved |

If the lab can't run, `lab` is just `{ reason }`: fewer than two holdings,
fewer than 20 days of returns, or a cap below `1 / holdings`.

## Output (top level)

`contract`, `engineVersion`, `asOf`, `totals`, `holdings[]`, `sectors[]` (plus a `Cash` entry when cash is
held), `movers`, `series[]` (`value`, `cost` of open lots, cumulative
`contributions`), `risk` (including `rollingVol[]` and `drawdown[]`), `benchmark`
(only with a `#benchmark` section; includes `performance[]`), and `activity[]`
(newest first; cash events have `side` set to their type and `qty`, `price`,
`fee` and `realized` set to `null`; a split has `side` `SPLIT`, its ratio in
`qty` and everything else `null`; trades show `qty` and `price` as entered, not
restated; `realized` is also `null` for buys), and
`lab` (only with `#lab` or `#shocks`; see above, keys `from`, `to`, `days`,
`maxWeight`, `assets`, `correlation`, `current`, `minVariance`, `maxSharpe`,
`frontier`, `monteCarlo`, `stress`).

`totals` holds `value` (holdings + cash), `holdingsValue`, `cash`, `cost`,
`unrealized`, `unrealizedPct`, `realized`, `dividends`, `fees`,
`netContributions`, `autoFunded`, `mwr`, `mwrAnnualized`, `dayChange`,
`dayChangePct` and `positions`. `dayChange` is `V(T) − F(T) − V(T−1)` and `dayChangePct` the last daily return, so shares bought today add nothing. Numbers are printed with 10 significant digits; non-finite
values are printed as `null`.

## Verification

- `make -C engine test`: unit tests with hand-derived expected values.
- `make -C engine check`: compares 21 portfolio outputs, including the cash ledger and
  MWR, against an independent Python implementation (`tests/reference_check.py`)
  on a frozen fixture with fees, deposits, a withdrawal, dividends and a 2-for-1
  split, to a relative tolerance of 1e-9, and checks the output shape against the pinned
  contract (above). The fixture runs with `tests/fixtures/lab_params.csv`
  appended, and the lab is checked too: means, volatilities, betas and every
  correlation recomputed; every frontier portfolio shown optimal for its `λ`
  by the KKT conditions (equal gradient `2Σw − λμ` on weights strictly inside
  the bounds, no lower at 0, no higher at the cap), its endpoint equal to the
  highest return the cap allows; the Monte Carlo replayed draw for draw with
  its own SplitMix64; the stress results recomputed. 444 checks in all. The
  split is on JPM, with JPM's closes halved and its later buy entered in
  post-split shares, so the book is economically the one without the split:
  when it was added, every one of the 444 values stayed the same to 1e-9, and
  only JPM's per-share fields (`qty`, `avgCost`, prices) changed (2026-12-13).
