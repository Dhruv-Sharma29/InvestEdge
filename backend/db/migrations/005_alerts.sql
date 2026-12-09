-- Module 7: alert rules checked against a portfolio's analytics, and a log of when each started firing.
CREATE TABLE alert_rules (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  portfolio_id    BIGINT NOT NULL REFERENCES portfolios (id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('price_above', 'price_below', 'drawdown', 'volatility', 'concentration', 'behind_benchmark')),
  symbol          TEXT CHECK ((symbol IS NOT NULL) = (kind IN ('price_above', 'price_below'))),
  threshold       DOUBLE PRECISION NOT NULL CHECK (threshold > 0), -- a price in the base currency, or a fraction
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  firing          BOOLEAN NOT NULL DEFAULT false, -- held at the last check; an event is logged only when this turns true
  last_value      DOUBLE PRECISION,               -- null when the last check couldn't measure it (not held, no benchmark)
  last_checked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX alert_rules_unique_idx ON alert_rules (portfolio_id, kind, coalesce(symbol, ''), threshold);

CREATE TABLE alert_events (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rule_id      BIGINT NOT NULL REFERENCES alert_rules (id) ON DELETE CASCADE,
  portfolio_id BIGINT NOT NULL REFERENCES portfolios (id) ON DELETE CASCADE,
  fired_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  as_of        DATE,                      -- the price date the check used
  value        DOUBLE PRECISION NOT NULL,
  message      TEXT NOT NULL
);
CREATE INDEX alert_events_portfolio_idx ON alert_events (portfolio_id, fired_at DESC);
