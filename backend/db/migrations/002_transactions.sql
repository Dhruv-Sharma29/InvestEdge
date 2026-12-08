-- Phase 2: one ledger of everything that happens in a portfolio.
-- Money and quantities are NUMERIC, so nothing passes through floating point on the way in or out.

CREATE TYPE transaction_type AS ENUM ('BUY', 'SELL', 'DEPOSIT', 'WITHDRAWAL', 'DIVIDEND', 'FEE');

CREATE TABLE transactions (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  portfolio_id BIGINT NOT NULL REFERENCES portfolios (id) ON DELETE CASCADE,
  type         transaction_type NOT NULL,
  trade_date   DATE NOT NULL,
  symbol       TEXT CHECK (symbol ~ '^[A-Z][A-Z0-9.-]{0,11}$'),
  quantity     NUMERIC(20, 8) CHECK (quantity > 0),
  price        NUMERIC(20, 8) CHECK (price > 0),
  amount       NUMERIC(20, 4) CHECK (amount > 0),
  fee          NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (fee >= 0),
  note         TEXT CHECK (length(note) <= 500),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Each type has exactly the fields it needs; the API validates the same rules with friendlier messages.
  CONSTRAINT transaction_shape CHECK (CASE
    WHEN type IN ('BUY', 'SELL') THEN
      symbol IS NOT NULL AND quantity IS NOT NULL AND price IS NOT NULL AND amount IS NULL
    WHEN type = 'DIVIDEND' THEN
      symbol IS NOT NULL AND amount IS NOT NULL AND quantity IS NULL AND price IS NULL AND fee = 0
    ELSE
      symbol IS NULL AND amount IS NOT NULL AND quantity IS NULL AND price IS NULL AND fee = 0
  END)
);

CREATE INDEX transactions_portfolio_date_idx ON transactions (portfolio_id, trade_date, id);
