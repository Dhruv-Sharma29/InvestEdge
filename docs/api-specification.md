# API specification (v1)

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
| 422 | The change would make a sell exceed the shares held at that date |
| 415 | Write request without a JSON body |
| 429 | Too many login attempts |
| 502 | Analytics engine or an upstream provider failed |
| 503 | Database unavailable |

**Authentication.** A successful register or login sets the `ie_session`
cookie (HttpOnly, SameSite=Lax, Secure in production, 7 days). Browsers send
it automatically, and there is no bearer token.

**CSRF.** Requests other than GET, HEAD and OPTIONS must send
`Content-Type: application/json` when they have a body. When the browser
sends an `Origin` header, it must match the host. Together with SameSite=Lax,
this blocks cross-site form posts.

## Health

`GET /health` returns `{ "ok": true, "engine": true, "database": "ok" | "unavailable" }`.

## Auth

| Method | Path | Body | Success |
|---|---|---|---|
| POST | `/auth/register` | `{ email, password }` (password 10 to 200 characters) | 201 `{ user: { id, email } }` and the session cookie |
| POST | `/auth/login` | `{ email, password }` | 200 `{ user }` and a new session cookie |
| POST | `/auth/logout` | none | 204; deletes the session on the server and clears the cookie |
| GET | `/auth/me` | none | 200 `{ user }` |

A wrong password and an unknown email return the same 401 message, and take
the same time. After 10 failed logins for one email from one IP within 15
minutes, further attempts return 429 until the window ends.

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

## Transactions (sign-in required)

All under `/portfolios/:id`. Another user's portfolio is a 404 on every route.

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/transactions` | none | 200 `{ transactions: Transaction[] }`, newest first |
| POST | `/transactions` | Transaction fields | 201 `{ transaction }` |
| PUT | `/transactions/:txId` | Transaction fields (full replacement) | 200 `{ transaction }` |
| DELETE | `/transactions/:txId` | none | 204 |
| POST | `/transactions/import` | `{ csv, commit? }` | Preview: 200 `{ summary, rows }`. Commit: 201 `{ summary, inserted }` |
| GET | `/transactions/export` | none | 200 `text/csv` attachment, oldest first |
| GET | `/analytics` | none | 200 engine report (as for the demo), or `{ empty: true }` with no transactions |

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

All types take `date` (`YYYY-MM-DD`, not in the future) and an optional `note`
(up to 500 characters). Quantities and prices allow 8 decimals; amounts and
fees allow 4. Every create, edit, delete or import re-checks the whole
history, and fails with 422 if any sell would exceed the shares held then
(within a day, buys count before sells). Someone else's portfolio is a 404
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

## Demo (public)

The sample book in `backend/data`, so the dashboard can be tried without an
account.

| Method | Path | Returns |
|---|---|---|
| GET | `/demo/portfolio` | The engine report (see [engine-contract.md](engine-contract.md)) for the sample book, plus `source` (`demo` or `twelvedata`), `warning`, `sectorOrder` and `benchmarkLabel` |
| GET | `/demo/news` | Headlines for the holdings, or an empty list when no `NEWSAPI_KEY` is set |
