# Architecture

A modular monolith: one Node process serves the API and the built React UI,
runs a C++ engine as a child process for every analysis, and keeps its state
in PostgreSQL. Node decides who can see what and gathers the data. The engine
is the only place numbers are computed.

```
browser ──▶ Node + Express 5 (TypeScript) ──spawn──▶ C++17 engine
  React UI        │  accounts, sessions, ownership,       stdin: CSV sections
  (static, same   │  ledger, prices, FX, alerts            stdout: one JSON report
  origin)         ▼
             PostgreSQL 17 ◀── Twelve Data (daily closes), NewsAPI (headlines),
                                Gemini (Ask InvestEdge), all optional
```

## Components

| Component | Where | Responsibility |
|---|---|---|
| Engine | `engine/src/` | Parses CSV sections, replays the ledger (`ledger.cpp`), computes risk (`risk.cpp`) and the lab (`lab.cpp`), writes JSON (`report.cpp`). No dependencies, and no network, file or clock access. |
| API | `backend/src/` | Express app (`app.ts`), error and validation helpers (`http.ts`), engine runner (`engine.ts`), input builder (`analytics.ts`), market data and news (`market.ts`), Ask InvestEdge (`ask.ts`), migrations (`db.ts`). |
| Routes | `backend/src/modules/` | `auth`, `portfolios`, `transactions`, `snapshots`, `alerts`, `market`, `demo`. Each router validates its own input. |
| Database | `backend/db/migrations/` | Five forward-only SQL files: users and sessions, transactions, market cache, snapshots, alerts. See [database-schema.md](database-schema.md). |
| PDF | `backend/src/pdf.ts` | Renders the Report view to PDF in headless Chrome (`playwright-core`), as the requesting user. |
| UI | `frontend/src/` | React 18 and Vite. `App.jsx` holds the shell and portfolio views, `charts.jsx` hand-written SVG charts (no chart library), `lab.jsx`, `ask.jsx`, `alerts.jsx`, `report.jsx`, `account.jsx`, and `theme.js` for the light and dark themes. |
| Deployment | `Dockerfile`, `compose.prod.yml`, `deploy/` | One image with the engine, API and UI; Compose adds Postgres and Caddy. See [deployment.md](deployment.md). |

## How an analysis runs

Every view of a portfolio (overview, holdings, risk, lab, report, alerts) goes
through the same path, in `analyze()` in `backend/src/analytics.ts`:

1. **Ownership.** The route loads the portfolio with `user_id` in the `WHERE`
   clause. Someone else's portfolio is a 404, the same as one that doesn't
   exist.
2. **Ledger.** Transactions are read in `(trade_date, id)` order, buys before
   sells within a day.
3. **Prices and rates.** `getCloses()` asks the provider for every symbol, SPY
   and each currency pair the portfolio needs, from the first ledger date. With
   Twelve Data, bars come from the Postgres cache and only missing days are
   fetched; the simulated market is computed on the fly.
4. **Currency.** Prices, trades and dividends are converted to the base
   currency at each day's closing rate, so the engine works in one currency.
   Cost basis uses the rate on the trade date, and unrealized gains include
   currency moves.
5. **Input.** The book becomes the CSV sections of
   [engine-contract.md](engine-contract.md#input), starting with
   `#contract 1.1`.
6. **Engine.** `runEngine()` spawns the fixed binary with no arguments and a
   10-second timeout, writes the input to stdin and parses stdout. A non-zero
   exit or a different contract major is a 502.
7. **Response.** The report plus what the API knows and the engine doesn't
   (`source`, `warning`, `baseCurrency`, `fx`, labels) and `inputSha256`, the
   SHA-256 of the exact input.

Snapshots store that input (gzipped), the report and the context, so
"verify" can re-run step 6 later and list any paths that differ. Alerts run
steps 2 to 6 on a timer and compare the result with each rule.

## Request handling

In order, for every `/api` request:

1. A request id, returned as `X-Request-Id` and written to one JSON log line
   when the response finishes.
2. The CSRF guard: a write must be JSON, and must come from the same host when
   the browser sends `Origin` ([security.md](security.md#csrf)).
3. A 1 MB JSON body limit.
4. The `/api/v1` routers. A private router first resolves the session cookie
   to a user.
5. One error handler: `HttpError` becomes its status and message, database
   outages become 503, anything else is logged with its stack and answered
   with a bare 500 and the request id.

Alongside requests, the process runs one timer: the alert check, every
`ALERT_CHECK_MINUTES` (default 60).

## Repository layout

```
engine/         C++17 engine, Makefile, tests (test_engine.cpp, reference_check.py, shape_check.py)
backend/
  src/          Express app and modules
  db/           migrations, test-database init
  data/         built-in securities and sectors, sample book (fictional)
  tests/        API integration and security tests (node:test, real Postgres)
  e2e/          browser tests (playwright-core, system Chrome)
  scripts/      Ask evaluation, demo datasets, walkthrough recorder
frontend/src/   React UI
deploy/         Caddyfile, backup script
docs/           these documents, demo datasets, walkthrough screenshots
```

## Design decisions

### 1. The engine is a pure function, called as a process

CSV in, JSON out, no I/O of its own. That makes it testable without a network
or database, lets the Python reference run against the same fixture, and makes
a snapshot reproducible from its stored input alone. Calling it as a process
rather than a Node addon keeps the C++ free of Node APIs, and a crash or a
runaway loop costs one request (the timeout kills it), not the server. The
binary path is fixed and it takes no arguments, so no request data ever
reaches a command line.

### 2. The engine's input is CSV sections, not JSON

Proposed for Phase 4 and kept as is. The CSV sections are already the
documented, versioned contract, and a JSON parser would be the engine's first
dependency. The cost is that commas inside fields aren't supported, so the API
strips commas from security names before building the input.

### 3. Node orchestrates; it never computes a metric

Every percentage, ratio and amount shown to a user comes from the engine. The
API only converts currency and formats context. Alerts read engine output
too, so a rule fires on the same drawdown the risk view shows. Ask InvestEdge
goes further: the model receives a fact sheet built from engine output and is
told never to calculate, and the server flags any number in its answer that
isn't on the sheet.

### 4. One request per question for Ask InvestEdge

A tool-calling loop would let the model fetch what it needs, but would spend
two to four requests of Gemini's small free daily quota on each question. The
server builds the fact sheet up front instead, and the model answers in one
request. A busy first model gets one retry on a second model.

### 5. Invariants live in the database where they can

`NUMERIC` money, a check constraint on which columns each transaction type
uses, `UNIQUE (user_id, name)` for portfolios, a unique index against
duplicate alert rules. "A sell never exceeds the shares held" depends on row
order, so it can't be a constraint: the API checks it with a window function
inside the same transaction as the change, with the portfolio row locked.

### 6. Single process, on purpose

Rate limits are in-memory fixed windows, and the alert timer runs in the
process. Both are marked in the code as the place to change if the API ever
runs on more than one instance (rate limits to Postgres or Redis; one alert
runner elected with `pg_try_advisory_lock`). Alert firings stay correct with several instances because
each check locks its rule row; only the engine work repeats.

### 7. The PDF is the Report view, printed

There is no second layout for the PDF. The Report view has A4 print styles,
so the browser's Save as PDF produces it. Download PDF does the same on the
server: `pdf.ts` starts headless Chrome, copies the requester's session
cookie into it, opens `/#/report` on the server's own port and prints the
page. The two can't drift apart, and the PDF shows exactly the numbers the
screen shows.

The cost is size and memory. Chromium takes the Docker image from about
360 MB to about 1.4 GB, and a render takes the container from about 110 MB to
about 270 MB, so renders run one at a time (a second request gets a 503 with
`Retry-After`) and each is stopped after 20 seconds. Each request starts its
own Chrome, about a second of overhead; the code marks keeping one shared
browser as the change to make if PDF volume grows. Without Chrome the route
answers 503 and Save as PDF still works.

### 8. The dark theme is a separate palette, not an inversion

Every color is a CSS token with a light and a dark value. The dark chart
palette was chosen and validated on its own against the dark surface, since
colors that separate well on white don't necessarily separate on navy. Print
always uses the light tokens, so a PDF made from a dark screen is still light.

## Changes made along the way

| Change | Why |
|---|---|
| Rolling volatility moved from a running sum of squares to Welford's update | A unit test caught the sum-of-squares version losing precision |
| The engine input stayed CSV sections instead of moving to JSON in Phase 4 | Decision 2 |
| Ask InvestEdge sends one request with a fact sheet instead of running a tool loop | Decision 4 |
| A body over 1 MB returned 500; it now returns 413 | Found by the security suite (`security.test.ts`) |
| The report PDF moved from print-only to a server route as well | One click instead of a print dialog; decision 7 |
| Tailwind, TanStack Query, CMake and GoogleTest were not adopted | An open decision in [plan.md](plan.md#open-decisions): migrate each only where it pays off |
