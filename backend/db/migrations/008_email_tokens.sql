-- Email verification and password reset.
ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMPTZ;

-- One-time links. As with sessions, only a SHA-256 of the token is stored, so a database leak
-- exposes no working link. Using one deletes it; issuing one replaces the user's earlier link.
CREATE TABLE email_tokens (
  token_hash BYTEA PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX email_tokens_user_id_idx ON email_tokens (user_id);
