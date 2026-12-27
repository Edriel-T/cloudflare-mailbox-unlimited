ALTER TABLE auth_settings ADD COLUMN recovery_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE auth_settings ADD COLUMN pending_recovery_email TEXT;
CREATE TABLE IF NOT EXISTS recovery_verifications (
  id INTEGER PRIMARY KEY CHECK(id=1),
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  requested_at TEXT NOT NULL
);
