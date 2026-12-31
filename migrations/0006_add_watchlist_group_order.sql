-- Persist custom drag-and-drop sort order per watchlist grouping
CREATE TABLE watchlist_group_order (
  group_by TEXT NOT NULL CHECK (group_by IN ('service', 'end_date')),
  group_key TEXT NOT NULL,
  watchlist_item_id TEXT NOT NULL REFERENCES watchlist_items(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (group_by, group_key, watchlist_item_id)
);

CREATE INDEX idx_watchlist_group_order_lookup
  ON watchlist_group_order (group_by, group_key, position);
