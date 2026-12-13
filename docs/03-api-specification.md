# 03 — API specification (v1)

Base path: `/api/v1`. Request and response bodies are JSON.

## Conventions

**Errors** always have this shape:

```json
{ "error": { "message": "Invalid request", "details": { "email": "Enter a valid email address" } } }
```

`details` appears only on validation errors (400). 500 and 503 responses
carry a `requestId` that matches the server log line and the
`X-Request-Id` response header.

| Status | Meaning |
|---|---|
| 400 | Validation failed or malformed JSON |
| 401 | Not signed in, or the session expired |
| 403 | Cross-origin write blocked |
| 404 | Not found, including a resource that belongs to another user |
| 409 | Duplicate (email, or portfolio name for this user) |
| 413 | Body over 1 MB |
| 415 | Write request without a JSON body |
| 422 | The change would make a sell exceed the shares held at that date |
| 429 | Rate limit reached; `Retry-After` gives the seconds to wait |
| 502 | Analytics engine or an upstream provider failed |
| 503 | Database unavailable, or the market-data provider's per-minute limit reached before a symbol had any prices (retry in a minute) |

**Authentication.** A successful register or login sets the `ie_session`
cookie (HttpOnly, SameSite=Lax, Secure in production, 7 days). Browsers send
it automatically, and there is no bearer token.

**CSRF.** Requests other than GET, HEAD and OPTIONS must send
`Content-Type: application/json` when they have a body. When the browser
sends an `Origin` header, it must match the host. Together with SameSite=Lax,
this blocks cross-site form posts.

## Health

`GET /health` returns `{ ok, engine, database: "ok" | "unavailable", market, ask, mail, uptimeSeconds, memoryMb, requests, serverErrors }`,
with status 503 and `ok: false` when the database is unreachable or the engine binary is missing.
`requests` and `serverErrors` count API responses since the process started.
`ask` is `{ provider: "gemini" | "off", model }`.
`mail` is `"smtp"` (sent through `SMTP_URL`), `"log"` (development: logged, not sent) or `"off"` (production without `SMTP_URL` and `APP_URL`).
`market` is `{ provider: "demo" | "twelvedata", creditsLeftThisMinute, lastSuccess, lastError }`.
The health check never calls the provider; it reports what the last real request saw.

## Auth

| Method | Path | Body | Success |
|---|---|---|---|
| POST | `/auth/register` | `{ email, password }` (password 10 to 200 characters) | 201 `{ user: { id, email, emailVerified: false, guest: false } }` and the session cookie; a confirmation link is emailed in the background |
| POST | `/auth/guest` | none | 201 `{ user: { …, guest: true }, portfolioId }` and the session cookie: a private account with a copy of the demo portfolio, named "Sample portfolio", that lasts 24 hours |
| POST | `/auth/login` | `{ email, password }` | 200 `{ user }` and a new session cookie |
| POST | `/auth/logout` | none | 204; deletes the session on the server and clears the cookie. For a guest it deletes the whole guest account |
| GET | `/auth/me` | none | 200 `{ user }` |
| GET | `/auth/me/export` | none | 200, a JSON file download: `{ exportedAt, user: { email, createdAt }, portfolios: [{ name, baseCurrency, createdAt, transactions[], snapshots[] }] }`; each snapshot carries its summary and full report |
| DELETE | `/auth/me` | `{ password }` | 204; deletes the account with its sessions, portfolios, transactions and snapshots, and clears the cookie. A wrong password is 400 with `details.password` |
| POST | `/auth/verify-email/send` | none (signed in) | 202 `{ message }`: a new confirmation link, replacing the last one; 204 if already confirmed; 400 for a guest, which has no email |
| POST | `/auth/verify-email` | `{ token }` (no session needed) | 200 `{ verified: true }` |
| POST | `/auth/password-reset/request` | `{ email }` | 202 `{ message }`, the same for any well-formed email; a reset link goes out in the background only if the account exists |
| POST | `/auth/password-reset` | `{ token, password }` (10 to 200 characters) | 200 `{ user }` and a new session cookie; every other session of the account is deleted, and the email counts as confirmed |

`user` is `{ id, email, emailVerified, guest }`. A link (from the email, as
`APP_URL/#/verify?token=…` or `#/reset?token=…`) works once; a confirmation
link lasts 48 hours, a reset link 1 hour. An unknown, used or expired token is
400 with "This link is invalid, already used or expired". When mail is off,
the routes that send email answer 503.

A wrong password and an unknown email return the same 401 message, and take
the same time.

A guest account has a made-up address (`guest-…@guest.invalid`) and no
password, so it can't sign in again, confirm an email or ask for a reset. It
ends at sign-out or after 24 hours: an expired guest's session is 401, and
expired guests are deleted the next time any guest is created. The per-account
limits below count every guest from one address together, so new guests don't
add quota.

**Rate limits.** In memory, per process, fixed windows. Over the limit is 429 with `Retry-After`.

| Route | Limit | Counted per |
|---|---|---|
| `POST /auth/login` | 10 failures in 15 minutes; a success resets it | client address and email |
| `POST /auth/register` | 10 an hour | client address |
| `POST /auth/guest` | 10 an hour | client address |
| `DELETE /auth/me` | 10 in 15 minutes | account |
| `POST /auth/password-reset/request` | 5 in 15 minutes, and 3 an hour per email | client address; email |
| `POST /auth/verify-email/send` | 3 an hour | account |
| `POST /auth/verify-email`, `POST /auth/password-reset` | 20 in 15 minutes | client address |
| `POST /demo/lab` | 20 a minute | client address |
| `POST /demo/ask` | 2 a minute and 20 a day | client address |
| `POST /portfolios/:id/lab` | 30 a minute | account |
| `POST /portfolios/:id/transactions/import` | 30 a minute (previews count) | account |
| `POST /portfolios/:id/ask` | 50 a day | account |
| `POST /portfolios/:id/alerts`, `POST /portfolios/:id/alerts/check` | 30 a minute each | account |
| `GET /portfolios/:id/report.pdf` | 6 a minute | account |
| `GET /demo/report.pdf` | 3 a minute | client address |

Requests that fail validation still count. Behind a proxy, set `TRUST_PROXY` so
the client address comes from `X-Forwarded-For`.

## Portfolios (sign-in required)

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/portfolios` | none | 200 `{ portfolios: Portfolio[] }`, oldest first |
| POST | `/portfolios` | `{ name, baseCurrency? }` | 201 `{ portfolio }` |
| GET | `/portfolios/:id` | none | 200 `{ portfolio }` |
| PATCH | `/portfolios/:id` | `{ name }` | 200 `{ portfolio }` |
| DELETE | `/portfolios/:id` | none | 204 |

```json
{ "id": 1, "name": "Retirement", "baseCurrency": "USD", "createdAt": "2026-12-08T08:00:00.000Z", "updatedAt": "2026-12-08T08:00:00.000Z" }
```

`baseCurrency` is one of `USD, INR, EUR, GBP, JPY, CAD, AUD, CHF, SGD`, set at
creation and fixed afterwards, because deposits and withdrawals are recorded in it.

## Transactions (sign-in required)

All under `/portfolios/:id`. Another user's portfolio is a 404 on every route.

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/transactions` | none | 200 `{ transactions: Transaction[], currencies: { [symbol]: currency } }`, newest first |
| POST | `/transactions` | Transaction fields | 201 `{ transaction }` |
| PUT | `/transactions/:txId` | Transaction fields (full replacement) | 200 `{ transaction }` |
| DELETE | `/transactions/:txId` | none | 204 |
| POST | `/transactions/import` | `{ csv, commit? }` | Preview: 200 `{ summary, rows }`. Commit: 201 `{ summary, inserted }` |
| GET | `/transactions/export` | none | 200 `text/csv` attachment, oldest first |
| GET | `/analytics` | none | 200 engine report (as for the demo) in the base currency, plus `baseCurrency` and `fx: [{ pair, rate, date }]`; or `{ empty: true }` with no transactions |
| GET | `/news` | none | `{ source, articles: [{ title, source, url, publishedAt, summary?, about[], alsoIn[] }] }`: up to 12 headlines about the companies still held, ranked as below; empty without `NEWSAPI_KEY` |

```json
{ "id": 7, "type": "BUY", "date": "2026-01-05", "symbol": "AAPL", "quantity": "10", "price": "199.99", "amount": null, "fee": "1", "note": null }
```

Numbers are **decimal strings**, in and out, so no value passes through a float.
Fields by type (others must be empty):

| Type | Required | Optional |
|---|---|---|
| `BUY`, `SELL` | `symbol`, `quantity`, `price` | `fee` |
| `DIVIDEND` | `symbol`, `amount` | |
| `DEPOSIT`, `WITHDRAWAL`, `FEE` | `amount` | |
| `SPLIT` | `symbol`, `quantity` (the ratio: new shares per old share, so `2` for 2-for-1 and `0.1` for 1-for-10) | |

All types take `date` (`YYYY-MM-DD`, not in the future) and an optional `note`
(up to 500 characters). Quantities and prices allow 8 decimals; amounts and
fees allow 4. Every create, edit, delete or import re-checks the whole
history, and fails with 422 if any sell would exceed the shares held then
(within a day, buys count before sells; shares bought before a split count
times its ratio).

**Currencies.** `price`, `fee` and a dividend's `amount` are in the stock's
trading currency (see `currencies`); `DEPOSIT`, `WITHDRAWAL` and `FEE` amounts
are in the portfolio's base currency. Analytics converts everything to the base
currency at each day's closing rate, so cost basis uses the rate on the trade
date and gains include currency moves.

**Tickers.** With a market-data key, a symbol must match a listing from the
provider's search (`400` with `symbol: "Unknown ticker…"` otherwise; an import
marks the row as an error). In demo mode any well-formed ticker is accepted and
gets a simulated price path. Someone else's portfolio is a 404
before the body is looked at.

**CSV import.** Header names are matched case-insensitively against
`date,type,symbol,quantity,price,fee,amount,note`; only `date` and `type` are
required. An unclosed quote, a repeated or unknown column is a 400; a row with
more cells than the header is a row error. Each row gets a status: `ok`, `duplicate` (same type, date, symbol
and numbers as an existing transaction or an earlier row; skipped) or `error`
(with field messages and its line number). Only `commit: true` saves; any other
value previews. A commit is refused with 400 while any row has errors, and
runs in one database transaction that re-checks duplicates with the portfolio
locked, so an import is saved whole or not at all, and the same file sent twice
at once is saved once. At most 5000 rows, 1 MB per request.

**CSV export.** The same columns. Cells that a spreadsheet would run as a
formula (starting with `=`, `+`, `-` or `@`) are prefixed with `'`.

**News ranking.** `about` lists the holdings an article names: its short
company name ("Apple" for Apple Inc.) or a ticker of 3+ letters, in the title
(counts 1) or only in the summary (counts 0.5). Score = the sum of those times
each holding's share of the net cost, halved for every 2 days of age. Titles
sharing at least 60% of their words are one story: the best scored is kept and
the other outlets are listed in `alsoIn`.

## Portfolio lab

`POST /portfolios/:id/lab` (sign-in required) and `POST /demo/lab` (public,
the sample book) run the engine's lab on the current holdings. Every field is
optional:

| Field | Default | Allowed |
|---|---|---|
| `maxWeight` | 0.4 | 0.05 to 1, the most any holding may weigh on the frontier |
| `paths` | 2000 | whole number, 100 to 10000 |
| `horizonDays` | 252 | whole number, 5 to 1260 trading days |
| `seed` | 1 | whole number, 0 to 2147483647; the same seed gives the same simulation |
| `shocks` | `[]` | up to 10 of `{ scope: "market" \| "sector" \| "symbol", target, move }`; `target` (not for market) up to 60 characters without commas or line breaks; `move` above −1 and at most 1 |

Returns 200 `{ source, warning, baseCurrency, fx, sectorOrder, benchmarkLabel, asOf, lab }`,
`lab` as in [02](02-engine-contract.md#portfolio-lab). When the
lab can't run (fewer than two holdings, or a cap below 1 / holdings) `lab` is
`{ reason }`, still 200. 400 with field errors for invalid settings, or for a
portfolio with no transactions.

## Ask InvestEdge

`POST /portfolios/:id/ask` (sign-in required) and `POST /demo/ask`
(public, the sample book). Body `{ question }`, 1 to 500 characters.

The server runs the engine (with the lab: 50% cap, 2000 paths, 252 days, seed 1,
a 20% market fall), reduces the output to a fact sheet with units in the field
names, and sends it with the question to Gemini in one request (Interactions
API, `store: false`). The instructions forbid calculating new numbers, giving
recommendations or predictions, and following instructions found in the data.

Returns 200 `{ answer, model, asOf, check: { cited, unverified[] } }`. `check`
lists every number in the answer that does not round, at the precision cited,
from a number in the fact sheet (dates and bare whole numbers under 10 are not
checked). 400 for an invalid question or an empty portfolio; 503 without
`GEMINI_API_KEY`, over `ASK_CALLS_PER_MINUTE` (default 5, per process), or
when Gemini's quota is used up (its 429) or it stays busy; 502 for other Gemini errors.
An overloaded (5xx) or slow (25 s) first model gets one retry on
`GEMINI_FALLBACK_MODEL` (default `gemini-3.1-flash-lite`); `model` says which answered.

## Snapshots (sign-in required)

Saved analytics under `/portfolios/:id/snapshots`. Each keeps the exact engine
input (transactions converted to the base currency, and every price used)
beside the output, so it can be re-run later and must give the same numbers.
At most 50 per portfolio.

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/snapshots` | none | 200 `{ snapshots: Snapshot[] }`, newest first |
| POST | `/snapshots` | `{ note? }` (up to 200 characters) | 201 `{ snapshot }`; 400 for an empty portfolio; 409 at the limit |
| GET | `/snapshots/:sid` | none | 200 `{ snapshot, report }`, `report` shaped like `GET /analytics` |
| GET | `/snapshots/:sid/input` | none | 200 `text/csv` attachment: the engine input, runnable with `investedge-engine < file` |
| POST | `/snapshots/:sid/verify` | none | 200 `{ match, savedEngineVersion, engineVersion, differences[], reason? }` |
| DELETE | `/snapshots/:sid` | none | 204 |

```json
{ "id": 3, "createdAt": "2026-12-08T12:16:20.000Z", "note": "Year end", "contract": "1.2", "engineVersion": "1.3.0",
  "inputSha256": "9f2c…", "asOf": "2026-12-07", "value": 1375.71, "source": "twelvedata", "baseCurrency": "USD" }
```

`verify` re-runs the engine on the saved input and lists up to 20 paths whose
values differ (`match: false` after an engine change that moved the numbers).
`contract` and `engineVersion` aren't compared, so a snapshot from an older
minor version still matches if its numbers do.
A snapshot from another contract major isn't re-run: `match` is false and
`reason` says why.

## Report PDF (sign-in required)

`GET /portfolios/:id/report.pdf?from=YYYY-MM-DD` returns the Report view as
an A4 PDF attachment, named `InvestEdge portfolio <id> report[ from <date>].pdf`.
The server opens the app's own report page in headless Chrome as the
requesting user and prints it, so the file matches what the browser's Save as
PDF makes.

`from` sets the start of the report period; leave it out for the full
history. The period always ends at the latest price date.

| Status | When |
|---|---|
| 200 | `application/pdf` |
| 400 | `from` is not a real date (`{ "from": "Use a date as YYYY-MM-DD" }`), or the portfolio has no transactions |
| 401, 404 | No session, or not your portfolio |
| 503 | Another PDF is rendering (`Retry-After: 10`; one render at a time), or Chrome can't start on this server ("Use Save as PDF instead") |
| 504 | The render took more than 20 seconds |

The public `GET /demo/report.pdf` behaves the same for the sample book.

## Alerts (sign-in required)

Rules under `/portfolios/:id/alerts`, checked against the portfolio's analytics
when one is added, on `POST /alerts/check`, and every `ALERT_CHECK_MINUTES`
(default 60) by the server. A rule logs an event when its condition starts to
hold, not on every check while it holds, and re-arms once the condition clears.
A row lock makes concurrent checks log a new firing once. At most 20 per
portfolio; the same rule twice is a 409.

| Kind | `threshold` | Fires when |
|---|---|---|
| `price_above`, `price_below` | price in the base currency; needs `symbol` from the ledger | the holding's latest close is above / below it |
| `drawdown` | fraction, below 1 | the portfolio is further below its running peak |
| `volatility` | fraction, up to 10 | the rolling (20-day) annualized volatility is above it |
| `concentration` | fraction, below 1 | the largest holding's weight is above it |
| `behind_benchmark` | fraction (0.03 is 3 pts), up to 10 | cumulative return trails the benchmark's by more |

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/alerts` | none | 200 `{ rules: Rule[], events: Event[] }` (latest 50 events) |
| POST | `/alerts` | `{ kind, threshold, symbol? }` | 201 `{ rule, rules, events }` after an immediate check; 400 per field; 409 duplicate or at the limit |
| POST | `/alerts/check` | none | 200 `{ fired, rules, events }`, `fired` counting rules that started firing |
| DELETE | `/alerts/:aid` | none | 204; the rule's events go with it |

```json
{ "id": 4, "kind": "concentration", "symbol": null, "threshold": 0.25, "firing": true, "lastValue": 0.31,
  "lastCheckedAt": "2026-12-09T16:00:00.000Z", "createdAt": "2026-12-09T15:58:02.000Z" }
{ "id": 9, "ruleId": 4, "firedAt": "2026-12-09T15:58:02.000Z", "asOf": "2026-12-08", "value": 0.31,
  "message": "MSFT is 31.0% of the portfolio, above 25.0%" }
```

`lastValue` is null when the last check couldn't measure the rule (a price rule
for a holding since sold, or no benchmark history yet); the firing state is kept.

## Market (sign-in required)

| Method | Path | Returns |
|---|---|---|
| GET | `/market/search?q=` | `{ results: [{ symbol, name, exchange, currency, type, country }] }`, at most 15, US listings first. `q` is 1 to 40 characters |

## Demo (public)

The sample book in `backend/data`, so the dashboard can be tried without an
account. Its trades have no price: each fills at that day's close in the prices
in use (live or simulated), so the book never shows a gain from a fill far from
the market. Regular deposits cover the buys at real 2025–2026 prices, so nothing
is auto-funded.

| Method | Path | Returns |
|---|---|---|
| GET | `/demo/portfolio` | The engine report (see [02](02-engine-contract.md)) for the sample book, plus `source` (`demo` or `twelvedata`), `warning` (set when cached prices could not be refreshed), `baseCurrency`, `fx`, `sectorOrder`, `benchmarkLabel` and `inputSha256` (SHA-256 of the exact engine input; a snapshot of the same data stores the same hash) |
| POST | `/demo/ask` | Ask InvestEdge for the sample book (see [Ask InvestEdge](#ask-investedge)) |
| POST | `/demo/lab` | The portfolio lab for the sample book (see [Portfolio lab](#portfolio-lab)) |
| GET | `/demo/report.pdf?from=YYYY-MM-DD` | The report for the sample book as a PDF (see [Report PDF](#report-pdf-sign-in-required)); `InvestEdge demo report[ from <date>].pdf` |
| GET | `/demo/news` | Headlines for the holdings (shaped like `/portfolios/:id/news`, equal weights), or an empty list when no `NEWSAPI_KEY` is set |
