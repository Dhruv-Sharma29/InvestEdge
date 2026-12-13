-- Guest accounts: one per "Continue as guest", seeded with the sample portfolio, deleted after a day.
-- A guest has a random .invalid email and no usable password, so it can't sign in again or get email.
ALTER TABLE users ADD COLUMN guest_expires_at TIMESTAMPTZ;
CREATE INDEX users_guest_expires_at_idx ON users (guest_expires_at) WHERE guest_expires_at IS NOT NULL;
