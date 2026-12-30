ALTER TABLE buyer_message_items ADD COLUMN retryable INTEGER NOT NULL DEFAULT 0;

CREATE TABLE buyer_message_events (
  id INTEGER PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES buyer_message_tasks(id) ON DELETE CASCADE,
  occurred_at INTEGER NOT NULL,
  row_no INTEGER,
  stage TEXT NOT NULL,
  reason TEXT NOT NULL,
  decision TEXT NOT NULL
);
CREATE INDEX buyer_message_event_history ON buyer_message_events(task_id, id);
