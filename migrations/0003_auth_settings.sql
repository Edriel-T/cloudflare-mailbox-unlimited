CREATE TABLE IF NOT EXISTS auth_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  password_hash TEXT,
  password_salt TEXT,
  recovery_email TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO auth_settings(id) VALUES(1);
CREATE TABLE IF NOT EXISTS recovery_codes (
  id INTEGER PRIMARY KEY CHECK(id=1),
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  requested_at TEXT NOT NULL
);
