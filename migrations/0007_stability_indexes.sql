CREATE INDEX IF NOT EXISTS idx_messages_mailbox_folder_date
ON messages(mailbox, is_deleted, direction, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_mailbox_message_id
ON messages(mailbox, message_id, direction);

CREATE INDEX IF NOT EXISTS idx_mailboxes_active_address
ON mailboxes(active, address);
