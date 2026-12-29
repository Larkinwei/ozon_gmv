ALTER TABLE buyer_message_tasks ADD COLUMN started_at INTEGER;
ALTER TABLE buyer_message_tasks ADD COLUMN check_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE buyer_message_tasks ADD COLUMN send_ms INTEGER NOT NULL DEFAULT 0;
