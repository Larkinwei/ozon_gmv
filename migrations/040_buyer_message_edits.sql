ALTER TABLE buyer_message_tasks ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;

ALTER TABLE buyer_message_items ADD COLUMN unmatched INTEGER NOT NULL DEFAULT 0;

CREATE TABLE buyer_message_deleted_receipts (
  store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  buyer TEXT NOT NULL,
  message_hash TEXT NOT NULL,
  PRIMARY KEY (store_id, buyer, message_hash)
) WITHOUT ROWID;
