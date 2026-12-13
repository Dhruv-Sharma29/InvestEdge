# 00 — Charter

## The problem

Brokerage apps show a balance and a percentage, and they rarely say how the
percentage was computed. Did a deposit count as a gain? Is the return weighted
by time or by money? Which positions actually drive the swings? Portfolio
spreadsheets answer these questions, but only for someone who already knows
the formulas, and a spreadsheet formula with a mistake looks the same as a
correct one.

InvestEdge is a portfolio analytics app where every number has a written
definition and an independent check. A C++ engine replays a ledger of trades
and cash events day by day. The rule the project is built around comes from
[PLAN.md](../PLAN.md):

> A financial calculation is done only when its output has been independently
> validated, not when the dashboard shows it.

## What it does

**Input:** a ledger of `BUY`, `SELL`, `DEPOSIT`, `WITHDRAWAL`, `DIVIDEND` and
`FEE` records, entered by hand or imported from CSV, plus daily closing prices
from a simulated market or Twelve Data.

**Output:**
1. Performance: FIFO cost basis, realized and unrealized P&L, time-weighted
   and money-weighted returns, cash, dividends and fees.
2. Risk: volatility, Sharpe, Sortino, maximum drawdown, historical VaR and
   Expected Shortfall, rolling volatility, and each holding's share of risk.
3. A comparison with the S&P 500 (SPY): beta, alpha, correlation, tracking
   error and information ratio.
4. A lab that describes the past and labels itself as hypothetical: an
   efficient frontier, Monte Carlo bands and stress tests.
5. Explanations in plain language (Ask InvestEdge), with every number in an
   answer checked against the engine output.
6. Alerts, a printable report, snapshots that can be verified later, and
   export of all data.

## Who it is for

- **Learners of portfolio math.** Each metric is defined in
  [02](02-engine-contract.md), and the report prints a
  one-line definition beside each risk number.
- **Individual investors with a small book** who want to see their own
  ledger analyzed honestly, including a rupee or euro portfolio that holds
  dollar stocks.
- **Reviewers of the code** (the project is part of a software engineering
  portfolio). The docs are written so the design can be checked without
  running anything.

## Scope

### In
- One user, many portfolios, one ledger per portfolio, one base currency per
  portfolio.
- Daily closes. US listings on Twelve Data's free plan; anything at all in the
  simulated market.
- Long-only portfolios. The lab's optimizer is long only with a cap per
  holding.
- A single server: one Node process, one Postgres database, one engine binary.

### Out, on purpose
- **Trading, brokerage links and recommendations.** The app describes a
  portfolio; it never tells anyone what to buy or sell, and Ask InvestEdge is
  instructed never to recommend a trade (its evaluation fails on one).
- **Intraday or real-time data.** "Live" in the demo is a simulated tick on
  the latest daily bar.
- **Automatic corporate actions.** Splits and dividends are entered by hand;
  the free data plan has no feed for them ([09](09-risks.md)).
- **Payments, mobile apps, institutional workspaces, microservices.** Listed
  as deferred in [PLAN.md](../PLAN.md#deliberately-deferred).

## Non-goals

- **Forecasting.** The lab and Monte Carlo describe the last year of returns.
  They are labeled hypothetical everywhere, and Ask InvestEdge is told never
  to present a simulation as a prediction.
- **Matching a broker's statement to the cent.** The engine follows its own
  written conventions (fees in lot cost, closes as fill prices for returns)
  and states them.
- **Scale.** Rate limits and the alert timer are per process
  ([01](01-architecture.md#design-decisions)). That is enough for one
  small VM, and the code marks where it would need to change.

## Success criteria

Each criterion has a check that runs, not a promise. Commands run from the
repository root. State as of 2026-12-13.

| # | Criterion | How it's checked | State |
|---|---|---|---|
| S1 | Every metric matches an independent implementation | `make -C engine check`: a separate Python implementation reproduces 444 values to a relative tolerance of 1e-9 ([06](06-evaluation.md)) | Met |
| S2 | Every lab portfolio is provably optimal, not just plausible | The same check verifies the KKT conditions for each frontier point and replays the Monte Carlo draw for draw | Met |
| S3 | The engine's output shape can't change by accident | `tests/shape_check.py` compares 155 key paths with `tests/fixtures/output_shape.txt`; a change needs a contract bump | Met |
| S4 | No user can see or change another user's data | `backend/tests/security.test.ts` calls every portfolio route, and its child ids, as another user and expects 404 | Met |
| S5 | A sell can never exceed the shares held, whatever the order of edits | A window-function check under a row lock; tests back-date and delete buys to try to break it | Met |
| S6 | A saved analysis can be reproduced later | Snapshots store the gzipped engine input and its SHA-256; verify re-runs the engine and lists differences | Met |
| S7 | Ask InvestEdge never states a number the engine didn't produce | Every answer is checked; `npm --prefix backend run eval:ask` runs 8 fixed questions against the real model (8/8 on 2026-12-08, `gemini-3.5-flash-lite`) | Met; the number check catches invented figures, not wrong reasoning ([09](09-risks.md#r5-a-plausible-explanation-built-from-the-right-numbers-medium-likelihood-medium-impact)) |
| S8 | It runs with no API keys | The simulated market is the default, labeled in the UI; CI runs every test with no keys | Met |
| S9 | One command deploys it | `docker compose -f compose.prod.yml up -d --build` on a free e2-micro VM ([07](07-deployment.md)) | Partly: CI builds the image on every push, and the PDF route was run inside it; a full VM deployment is not recorded in this repo **[verify]** |

## The honest risk

The engine can be internally consistent and still answer the wrong question:
two implementations of the same mistaken convention agree with each other.
The Python reference guards against coding mistakes, not against a convention
a reader wouldn't expect. The mitigation is to write every convention down
([02](02-engine-contract.md#methodology)) so a reader can
disagree with it, and to show it in the UI next to the number. The full
register is in [09](09-risks.md).
