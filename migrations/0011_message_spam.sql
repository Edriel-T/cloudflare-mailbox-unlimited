ALTER TABLE messages ADD COLUMN is_spam INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_messages_mailbox_spam_date
  ON messages(mailbox, is_spam, is_deleted, received_at DESC);
