CREATE TABLE buyer_message_tasks (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  store_name TEXT NOT NULL,
  name TEXT NOT NULL,
  message TEXT NOT NULL,
  message_hash TEXT NOT NULL,
  duplicates INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','running','pausing','paused','completed')),
  mode TEXT NOT NULL CHECK (mode IN ('check','send')),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX buyer_messages_active ON buyer_message_tasks ((1)) WHERE status IN ('running','pausing');

CREATE TABLE buyer_message_items (
  task_id TEXT NOT NULL REFERENCES buyer_message_tasks(id) ON DELETE CASCADE,
  row_no INTEGER NOT NULL,
  posting TEXT NOT NULL,
  buyer TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','checked','sending','sent','skipped','unknown')),
  note TEXT NOT NULL DEFAULT '',
  updated_at INTEGER,
  PRIMARY KEY(task_id, row_no),
  UNIQUE(task_id, buyer)
);
CREATE INDEX buyer_message_queue ON buyer_message_items(task_id, status, row_no);
CREATE INDEX buyer_message_history ON buyer_message_items(buyer, status);
