-- Persist a single global custom rank order across the entire watchlist
CREATE TABLE watchlist_order (
  watchlist_item_id TEXT PRIMARY KEY REFERENCES watchlist_items(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_watchlist_order_position
  ON watchlist_order (position);

-- Migrate any existing per-group order rows into the single global order.
-- Items keep their lowest saved position; conflicts break by oldest added_at, then item ID.
INSERT INTO watchlist_order (watchlist_item_id, position, updated_at)
SELECT
  ranked.watchlist_item_id,
  ROW_NUMBER() OVER (
    ORDER BY ranked.best_pos ASC, ranked.added_at ASC, ranked.watchlist_item_id ASC
  ) - 1 AS position,
  ranked.latest_updated_at
FROM (
  SELECT
    o.watchlist_item_id,
    MIN(o.position) AS best_pos,
    MAX(o.updated_at) AS latest_updated_at,
    w.added_at
  FROM watchlist_group_order o
  INNER JOIN watchlist_items w ON w.id = o.watchlist_item_id
  GROUP BY o.watchlist_item_id, w.added_at
) AS ranked;

DROP TABLE watchlist_group_order;
