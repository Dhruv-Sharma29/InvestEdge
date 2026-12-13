# Start here

How to get InvestEdge to a result on your own machine, and what to look at
while it runs. The [README](README.md) argues for the design, and
[docs/](docs/README.md) is the design record.

Everything here runs with **no API keys**: prices come from a deterministic
simulated market, labeled as such in the UI. Steps that need a key, a Docker
image build or a server are in [RUNBOOK.md](RUNBOOK.md).

---

## 1. Install

Requirements: Node 24 or later, Docker (for PostgreSQL), `make`, a C++17
compiler (clang or g++) and Python 3 (for the reference check). Google Chrome
is needed only for the browser tests and the one-click PDF.

```bash
npm run setup     # build the engine, install backend and frontend dependencies
```

---

## 2. Check the engine, before anything else is involved

```bash
make -C engine test check
```

Expect `engine tests passed`, then `444/444 metrics match` and `output shape
matches contract 1.2 (155 paths)` (last run 2026-12-13, a few seconds).

What just happened: `check` fed the frozen fixture
`engine/tests/fixtures/sample_input.csv` (plus the lab settings in
`lab_params.csv`) to the engine binary, wrote `engine/build/sample_output.json`,
and had an independent Python implementation recompute every value from the
written definitions in [docs/02-engine-contract.md](docs/02-engine-contract.md).

The engine is a pure function, so you can run it by hand:

```bash
engine/build/investedge-engine < engine/tests/fixtures/sample_input.csv | head -c 600
```

---

## 3. Run the app

```bash
npm run db:up     # PostgreSQL 17 in Docker, bound to 127.0.0.1 only
npm start         # build the UI, serve everything on http://localhost:5055
```

The public demo works even without the database; accounts and portfolios
need it. Migrations run on startup.

Open http://localhost:5055. The first screen offers sign in, create
account, or **Continue as guest**, which gives you a private, editable copy
of the sample portfolio for 24 hours. The read-only demo (linked there)
shows a badge saying the prices are simulated. Then:

1. **Create account**, make a portfolio, and import
   `docs/demo-data/balanced-us.csv`. The preview shows every row before
   anything is saved.
2. Look at **Overview**, **Risk** and **Lab**. Each number is defined in
   [docs/02-engine-contract.md](docs/02-engine-contract.md).
3. Open **Report**, pick a period, and use **Save as PDF** (or
   **Download PDF** if Chrome is installed).
4. Add an alert under **Alerts**. It is checked at once.
5. Try the theme switch in the sidebar.

For development with hot reload, use two terminals:

```bash
npm --prefix backend run dev      # API on :5055
npm --prefix frontend run dev     # UI on :5173, proxies /api
```

---

## 4. Run the tests

```bash
npm test          # engine tests, reference check, type check, API tests (needs the database)
npm run test:e2e  # builds the UI, then drives it in your installed Google Chrome
```

Expect 117 API tests and 11 browser tests to pass (2026-12-13). The API tests
use their own database, `investedge_test`, created by the compose file, so
they don't touch your accounts. What each test file covers is in
[docs/06-evaluation.md](docs/06-evaluation.md).

---

## 5. Where to read next

- Why the numbers can be trusted: [docs/06-evaluation.md](docs/06-evaluation.md)
- How a request becomes an engine run: [docs/01-architecture.md](docs/01-architecture.md)
- What it doesn't do: [docs/09-risks.md](docs/09-risks.md)

## Troubleshooting

- **`ECONNREFUSED 127.0.0.1:5432`:** Docker isn't running or the database
  container stopped. Start Docker, then `npm run db:up`.
- **Port 5432 already in use:** another PostgreSQL is bound to it. Stop it, or
  change the port in `docker-compose.yml` and `DATABASE_URL` in `backend/.env`.
- **Browser tests or Download PDF fail to start Chrome:** install Google
  Chrome, or set `PDF_CHROME_PATH` to a Chrome or Chromium binary. Save as PDF
  works without it.
- **`make: g++: No such file`:** install a C++17 compiler (Xcode command line
  tools on macOS, `build-essential` on Debian).
