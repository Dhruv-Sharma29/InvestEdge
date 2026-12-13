# 05 — Security

What InvestEdge protects, against whom, and the control for each threat. Each
row names the test that would fail if the control broke. The API-level details
(status codes, rate limit numbers) are in
[03](03-api-specification.md#conventions); the server
hardening is in [07](07-deployment.md).

## What is worth protecting

- **A user's ledger.** Holdings, trade sizes and cash amounts are financial
  data about a person.
- **Accounts.** Email addresses and the ability to act as a user.
- **API keys** for Twelve Data, NewsAPI and Gemini. They cost quota, and on
  paid plans they cost money.
- **The small VM.** The engine and the LLM calls are the expensive work, and
  an e2-micro has 1 GB of memory.

## Threats and controls

| Threat | Control | Checked by |
|---|---|---|
| Reading or changing another user's portfolio | Every query filters on `user_id`; another user's portfolio, transaction, snapshot or alert is a 404, the same as a missing one | `security.test.ts` calls every portfolio route and child id as another user |
| Using the API without signing in | Private routers run `requireAuth` first | `security.test.ts`: every private route is 401 without a session or with a forged one |
| Stolen database leaks passwords | scrypt (N=16384, r=8, p=1, 64-byte key, random salt), parameters stored with the hash so they can be raised | `api.test.ts` reads the stored hash |
| Stolen database leaks sessions | Only the SHA-256 of a session token is stored; the token exists only in the cookie | `api.test.ts`: sessions are stored only as hashes |
| Finding which emails have accounts by timing | An unknown email is checked against a dummy scrypt hash, so both paths cost the same; both answer "Invalid email or password" | Code review (`auth.ts`) |
| Password guessing | 10 failed sign-ins per 15 minutes per address and email; the window clears on success | `api.test.ts`, including behind a proxy |
| Session theft by script | Cookie is `HttpOnly`, `SameSite=Lax`, `Secure` in production, 7 days; logout deletes it server-side | `api.test.ts` |
| Cross-site request forgery | See [CSRF](#csrf) | `api.test.ts`, `security.test.ts` |
| SQL injection | Parameterized queries only | `security.test.ts`: SQL in input is stored as text |
| Command injection through the engine | The engine binary path is fixed, it takes no arguments, and input goes to stdin | Code review (`engine.ts`) |
| Engine hang, crash or wrong version | 10-second timeout per run; a failed run, or an engine on another contract major, is a 502 for that request only | `contract.test.ts` (wrong major) |
| Formula injection in exported CSV | Cells starting with `=`, `+`, `-`, `@`, a tab or a carriage return get a leading `'` on export | `transactions.test.ts`: export imports back unchanged, formulas defused |
| Oversized or malformed bodies | 1 MB limit (413), malformed JSON is 400 | `security.test.ts` |
| Information leaks in errors | Error bodies carry a message and a request id, never a stack trace; no `X-Powered-By` | `security.test.ts` |
| Running up API quota or CPU | Per-address and per-account rate limits on sign-up, sign-in, deletion, the lab, CSV import, alerts, Ask InvestEdge and the report PDF, with `Retry-After` | `security.test.ts` |
| Exhausting memory with PDF renders | One render at a time (others get 503 with `Retry-After`), a 20-second limit per render, 6 a minute per account and 3 a minute per address on the demo | `report-pdf.test.ts` |
| The PDF renderer reading someone else's report | Headless Chrome gets only the requester's own session cookie and opens the app's own report page, so the usual ownership checks apply; the `from` date is validated as a real calendar date before it goes into the URL | `report-pdf.test.ts`: date, session, ownership; e2e: the portfolio PDF as the signed-in user |
| Prompt injection through Ask InvestEdge | The model sees only a fact sheet for a portfolio the caller owns and is told to treat the fact sheet and the question as data; it has no tools and no database access, so an injected instruction can at most change the wording of one answer | `ask.test.ts`: one request with this portfolio's facts only |
| An invented number in an answer | Every number in an answer is checked against the fact sheet and flagged if missing | `ask.test.ts`, `npm --prefix backend run eval:ask` |
| An unattended signed-in browser deletes the account | Deletion asks for the password again and is rate limited | `security.test.ts` |
| Taking over an account through password reset | A reset link is 32 random bytes, stored only as a SHA-256, used once, valid for 1 hour; asking again replaces the earlier link. A completed reset signs out every session, so an intruder's session ends too | `email.test.ts`: one use, expiry, replacement, old session gone (and fails with the sign-out removed) |
| A forged `Host` header poisoning the link | Links are built from `APP_URL` (in production `https://DOMAIN`), never from the request; without `APP_URL` mail is off | Code review (`mail.ts`) |
| Finding which emails have accounts through reset | The same 202 answer for any well-formed email, and the email is sent in the background, so the response time doesn't depend on whether it went out | `email.test.ts`: same message, no email for an unknown address |
| Flooding someone's inbox with reset emails | 3 requests an hour per email and 5 per 15 minutes per address; resending a confirmation 3 an hour per account | `email.test.ts`: the fourth request is 429 |
| A mail scanner confirming an email by opening the link | The confirmation page asks for a click; opening the link sends nothing | e2e: the confirm flow |
| Guests reading or changing each other's data | Each guest is a separate account with its own copy of the sample portfolio, so the ownership checks above apply; there is no shared demo login | `guest.test.ts`: another guest gets 404 |
| Guest accounts piling up or multiplying quota | 10 guests an hour per address; a guest lasts 24 hours, is deleted at sign-out, and expired ones are swept when the next is made; per-account limits count all guests from one address together | `guest.test.ts`: limit, expiry, sweep, sign-out |
| Signing in as a guest later | The guest's password field holds no scrypt hash, so no password matches; guests can't ask for a reset or confirm an email | `guest.test.ts` |
| Keys leaking into git | Keys live only in `backend/.env`, which is git-ignored; history was checked clean in Phase 0 | `.gitignore` |

## CSRF

The session is a cookie, so a malicious site could try to make the browser
send a write. Three layers stop it:

1. `SameSite=Lax` keeps the cookie off cross-site `POST`, `PUT` and `DELETE`
   requests in current browsers.
2. A write with a body must be `Content-Type: application/json`. An HTML form
   can't send that cross-site, and a script would need a CORS preflight, which
   the API never grants.
3. When the browser sends an `Origin` header, its host must equal the
   request's `Host`, or the request is a 403.

## Headers and transport (production)

Caddy terminates TLS with a Let's Encrypt certificate, redirects HTTP to
HTTPS and adds these headers (`deploy/Caddyfile`):

- `Strict-Transport-Security: max-age=31536000`
- `Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and no `Server` header

The policy allows no third-party origins at all, which is why the fonts are
self-hosted from `@fontsource-variable` rather than loaded from a font CDN.
The app container runs as the non-root `node` user, and Postgres has no
published port. In development the database is bound to `127.0.0.1` only.

The headers come from Caddy, not from the Node app, so a development server
on `localhost:5055` runs without them.

## Third parties and data sent to them

| Service | What leaves the server | When |
|---|---|---|
| Twelve Data | Ticker symbols and date ranges | Only with `TWELVEDATA_API_KEY` set |
| NewsAPI | The names of a portfolio's holdings | Only with `NEWSAPI_KEY` set |
| Gemini | The fact sheet for one portfolio and the question | Only with `GEMINI_API_KEY` set, one request per question. On the free tier Google may use this data to improve its products, and the Ask page says so |
| The SMTP provider | The user's email address and the confirmation or reset email, link included | Only with `SMTP_URL` set, when someone signs up, asks to resend a confirmation or asks for a reset |

No password or user id is ever sent to a third party. Email addresses go only
to the SMTP provider, to deliver the account's own emails.

## Known gaps

- **Chromium in the image.** It is a large program that only ever opens the
  app's own page on `localhost`. Playwright starts it without Chromium's own
  sandbox by default; the container (non-root user, memory limit) is the
  boundary. Rebuild the image to pick up Chromium security updates.

- **Rate limits reset on restart** and are per process. A determined client
  gets a fresh window after every deploy.
- **Email confirmation gates nothing.** An unconfirmed account works fully and
  sees a banner. A reset still goes to whatever address the account was
  created with, so a mistyped address means that reset can't reach its owner.
- **No second factor.**
- **Backups leave the VM only once the bucket is set up** ([07](07-deployment.md#6-backups-off-the-vm)).
  Until then, losing the VM loses the backups. The bucket steps are written but
  not yet run against a real bucket **[verify]**.
- **The CSP is enforced only behind Caddy.** Running the app container
  directly on the internet would drop it.
