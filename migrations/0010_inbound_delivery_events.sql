CREATE TABLE IF NOT EXISTS inbound_delivery_events (
  id TEXT PRIMARY KEY,
  recipient TEXT NOT NULL,
  mailbox TEXT NOT NULL DEFAULT '',
  envelope_from TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  message_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('stored','duplicate','rejected','parse_fallback','error')),
  detail TEXT NOT NULL DEFAULT '',
  raw_size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_inbound_events_recipient_date
  ON inbound_delivery_events(recipient, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_inbound_events_status_date
  ON inbound_delivery_events(status, created_at DESC);
