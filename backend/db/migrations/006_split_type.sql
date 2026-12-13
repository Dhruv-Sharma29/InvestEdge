-- Stock splits. A new enum value cannot be used in the transaction that adds it, and each migration
-- runs in its own transaction, so the shape rule that names it is in 007.
ALTER TYPE transaction_type ADD VALUE 'SPLIT';
