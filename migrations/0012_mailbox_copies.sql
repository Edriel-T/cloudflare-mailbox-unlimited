CREATE TABLE IF NOT EXISTS mailbox_copies (
  mailbox TEXT NOT NULL,
  copy_to TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (mailbox, copy_to)
);
