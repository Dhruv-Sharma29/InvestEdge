-- A SPLIT stores its ratio (new shares per old share) in quantity: 2 is 2-for-1, 0.1 is 1-for-10.
ALTER TABLE transactions DROP CONSTRAINT transaction_shape;
ALTER TABLE transactions ADD CONSTRAINT transaction_shape CHECK (CASE
  WHEN type IN ('BUY', 'SELL') THEN
    symbol IS NOT NULL AND quantity IS NOT NULL AND price IS NOT NULL AND amount IS NULL
  WHEN type = 'SPLIT' THEN
    symbol IS NOT NULL AND quantity IS NOT NULL AND price IS NULL AND amount IS NULL AND fee = 0
  WHEN type = 'DIVIDEND' THEN
    symbol IS NOT NULL AND amount IS NOT NULL AND quantity IS NULL AND price IS NULL AND fee = 0
  ELSE
    symbol IS NULL AND amount IS NOT NULL AND quantity IS NULL AND price IS NULL AND fee = 0
END);

-- Exact product of NUMERICs (no float round trip), used to restate trades across splits.
CREATE AGGREGATE numeric_product (numeric) (SFUNC = numeric_mul, STYPE = numeric, INITCOND = '1');
