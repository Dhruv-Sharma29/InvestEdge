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

## Demo (public)

The sample book in `backend/data`, so the dashboard can be tried without an
account.

| Method | Path | Returns |
|---|---|---|
| GET | `/demo/portfolio` | The engine report (see [engine-contract.md](engine-contract.md)) plus `source` (`demo` or `twelvedata`), `warning`, `sectorOrder` and `benchmarkLabel` |
| GET | `/demo/news` | Headlines for the holdings, or an empty list when no `NEWSAPI_KEY` is set |
