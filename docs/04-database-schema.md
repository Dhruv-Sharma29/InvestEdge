# 04 — Database schema

PostgreSQL 17. Migrations are plain SQL files in
[backend/db/migrations](../backend/db/migrations), applied in filename order
on server startup. Each file runs in its own transaction and is recorded in
`schema_migrations`. A Postgres advisory lock stops two server processes from
migrating at once. Migrations only move forward: to change a table, add a new
file, and never edit one that has already run.

## users

| Column | Type | Notes |
|---|---|---|
| id | BIGINT identity | primary key |
| email | CITEXT, unique | case-insensitive, so `Ada@x.com` and `ada@x.com` are the same account |
| password_hash | TEXT | `scrypt$N$r$p$salt$hash` (N=16384, r=8, p=1, 64-byte key); the parameters are stored so they can be raised later |
| email_verified_at | TIMESTAMPTZ | null until the email is confirmed, by its link or by a password reset (`008_email_tokens.sql`) |
| guest_expires_at | TIMESTAMPTZ | set only for a guest account, 24 hours after it was made; null for a real one. Partial index on the non-null rows for the sweep (`009_guests.sql`) |
| created_at | TIMESTAMPTZ | |

## sessions

| Column | Type | Notes |
|---|---|---|
| token_hash | BYTEA | primary key; SHA-256 of the cookie token. The token itself is never stored. |
| user_id | BIGINT → users | `ON DELETE CASCADE` |
| created_at | TIMESTAMPTZ | |
| expires_at | TIMESTAMPTZ | 7 days after login. Expired rows are ignored and deleted at the next login. |

Index: `sessions (user_id)`.

## email_tokens

One-time links for email confirmation and password reset (`008_email_tokens.sql`).

| Column | Type | Notes |
|---|---|---|
| token_hash | BYTEA | primary key; SHA-256 of the token, which exists only in the email |
| user_id | BIGINT → users | `ON DELETE CASCADE` |
| purpose | TEXT | `verify` (48 hours) or `reset` (1 hour) |
| created_at, expires_at | TIMESTAMPTZ | |

Using a link deletes its row in the same statement that checks it, so it works
once even under concurrent requests. Issuing a link deletes the user's earlier
link for the same purpose, and expired rows of anyone.

## portfolios

| Column | Type | Notes |
|---|---|---|
| id | BIGINT identity | primary key |
| user_id | BIGINT → users | `ON DELETE CASCADE`; every query filters on it |
| name | TEXT | 1 to 100 characters after trimming; unique per user |
| base_currency | CHAR(3) | ISO-style uppercase code, default `USD`; read-only for now (changing it needs FX, Phase 3) |
| created_at, updated_at | TIMESTAMPTZ | |

Constraint: `UNIQUE (user_id, name)`.

## transactions

One ledger for everything that happens in a portfolio.

| Column | Type | Notes |
|---|---|---|
| id | BIGINT identity | primary key; also breaks ties within a day |
| portfolio_id | BIGINT → portfolios | `ON DELETE CASCADE` |
| type | `transaction_type` enum | `BUY`, `SELL`, `DEPOSIT`, `WITHDRAWAL`, `DIVIDEND`, `FEE`, `SPLIT` (added in `006_split_type.sql`) |
| trade_date | DATE | |
| symbol | TEXT | ticker pattern `^[A-Z][A-Z0-9.-]{0,11}$`; trades, dividends and splits only |
| quantity, price | NUMERIC(20, 8) | positive; trades only, except that a split keeps its ratio (new shares per old share) in `quantity` |
| amount | NUMERIC(20, 4) | positive; cash types and dividends only |
| fee | NUMERIC(20, 4) | default 0, not negative; nonzero only on trades |
| note | TEXT | up to 500 characters |
| created_at | TIMESTAMPTZ | |

The `transaction_shape` check constraint enforces which columns each type
uses, so a malformed row can't be stored even if the API had a bug. Money is
`NUMERIC`, never floating point. `007_split_shape.sql` replaced the constraint
to allow `SPLIT` rows. It is a separate file because Postgres can't use a new
enum value in the transaction that added it.

Index: `transactions (portfolio_id, trade_date, id)`, which matches how the
ledger is read and replayed.

Not a constraint: "a sell never exceeds the shares held". It depends on the
order of rows, so the API checks it with a window function, inside the same
transaction as the change and with the portfolio row locked (`FOR UPDATE`) so
two concurrent edits can't both pass. Each trade's quantity is first multiplied
by the ratios of its symbol's later splits, so all of them count in today's
shares. `numeric_product`, an aggregate defined in `007_split_shape.sql`,
multiplies the ratios exactly in `NUMERIC`.

## Market data cache

Live prices and instrument metadata from Twelve Data, so the free plan's 8
requests a minute and 800 a day go a long way. Demo prices are computed on the
fly and never stored.

| Table | Key | Holds |
|---|---|---|
| `instruments` | `symbol` | name, exchange, currency, type and country from the provider's search; refreshed after 30 days |
| `price_series` | `symbol` (a ticker, or a pair like `USD/INR`) | `covered_from`, the earliest date asked for, and `fetched_at` |
| `price_bars` | `(symbol, date)` | `close` as `NUMERIC`, positive; cascades from `price_series` |

A series older than 15 minutes is topped up from its second-to-last stored bar,
which costs one request whatever the length. The last bar may have been an
intraday close, but the one before is settled, so it should come back
unchanged. If it differs by more than 0.1%, the provider has rescaled the
history (its closes are split-adjusted, so a split does that), and the whole
series is fetched again and replaced, which costs a second request. A request for an earlier date than
`covered_from` fetches the older history once. If a refresh fails, the stored
bars are still served, with a warning.

## analytics_snapshots

Saved analytics, reproducible later (`004_analytics_snapshots.sql`).

| Column | Type | Notes |
|---|---|---|
| id | BIGINT identity | primary key |
| portfolio_id | BIGINT → portfolios | `ON DELETE CASCADE` |
| created_at | TIMESTAMPTZ | |
| note | TEXT | up to 200 characters |
| contract, engine_version | TEXT | from the engine's output |
| input_sha256 | TEXT | of the uncompressed input; equal hashes mean identical inputs |
| input | BYTEA | gzip of the exact engine input, prices included |
| report | JSONB | the engine's output |
| context | JSONB | what the API adds: source, base currency, FX rates, labels, warning |

Index: `(portfolio_id, created_at DESC)`.

## alert_rules

Conditions to watch on a portfolio (`005_alerts.sql`). At most 20 per
portfolio, enforced by the API.

| Column | Type | Notes |
|---|---|---|
| id | BIGINT identity | primary key |
| portfolio_id | BIGINT → portfolios | `ON DELETE CASCADE` |
| kind | TEXT | `price_above`, `price_below`, `drawdown`, `volatility`, `concentration` or `behind_benchmark` (check constraint) |
| symbol | TEXT | set for the two price kinds and only for them (check constraint) |
| threshold | DOUBLE PRECISION | positive; a price in the base currency, or a fraction for the other kinds |
| created_at | TIMESTAMPTZ | |
| firing | BOOLEAN | whether the condition held at the last check; an event is logged only when this turns true |
| last_value | DOUBLE PRECISION | the measured value at the last check; null when it couldn't be measured (holding sold, no benchmark) |
| last_checked_at | TIMESTAMPTZ | |

Unique index: `(portfolio_id, kind, coalesce(symbol, ''), threshold)`, so
the same rule can't be added twice (the API answers 409).

A check locks each rule row (`SELECT … FOR UPDATE`) before comparing and
updating `firing`, so two checks running at once log a new firing once.

## alert_events

The history of firings.

| Column | Type | Notes |
|---|---|---|
| id | BIGINT identity | primary key |
| rule_id | BIGINT → alert_rules | `ON DELETE CASCADE` |
| portfolio_id | BIGINT → portfolios | `ON DELETE CASCADE` |
| fired_at | TIMESTAMPTZ | |
| as_of | DATE | the price date the check used |
| value | DOUBLE PRECISION | the measured value |
| message | TEXT | the sentence shown in the UI |

Index: `(portfolio_id, fired_at DESC)`.

Thresholds and measured values are `DOUBLE PRECISION`, not `NUMERIC`: they are
compared with engine output, which is already floating point, and they are
never added up as money.
