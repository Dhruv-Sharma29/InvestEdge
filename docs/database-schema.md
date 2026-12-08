# Database schema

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
| created_at | TIMESTAMPTZ | |

## sessions

| Column | Type | Notes |
|---|---|---|
| token_hash | BYTEA | primary key; SHA-256 of the cookie token. The token itself is never stored. |
| user_id | BIGINT → users | `ON DELETE CASCADE` |
| created_at | TIMESTAMPTZ | |
| expires_at | TIMESTAMPTZ | 7 days after login. Expired rows are ignored and deleted at the next login. |

Index: `sessions (user_id)`.

## portfolios

| Column | Type | Notes |
|---|---|---|
| id | BIGINT identity | primary key |
| user_id | BIGINT → users | `ON DELETE CASCADE`; every query filters on it |
| name | TEXT | 1 to 100 characters after trimming; unique per user |
| base_currency | CHAR(3) | ISO-style uppercase code, default `USD`; read-only for now (changing it needs FX, Phase 3) |
| created_at, updated_at | TIMESTAMPTZ | |

Constraint: `UNIQUE (user_id, name)`.

## Coming next

Phase 2 adds `transactions` (with `NUMERIC` quantities and prices, so money
never goes through floating point), cash movements, dividends and fees.
