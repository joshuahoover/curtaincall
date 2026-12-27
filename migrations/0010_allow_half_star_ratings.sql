-- Allow half-star user ratings (0.5 to 5.0 in 0.5 increments) instead of integers 1..5

PRAGMA defer_foreign_keys = ON;

CREATE TABLE watchlist_items_new (
  id TEXT PRIMARY KEY,
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  season_id TEXT REFERENCES seasons(id) ON DELETE SET NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'watching', 'completed', 'dropped', 'dismissed')),
  user_rating REAL CHECK (
    user_rating IS NULL OR (
      user_rating >= 0.5 AND user_rating <= 5 AND (user_rating * 2) = CAST(user_rating * 2 AS INTEGER)
    )
  ),
  provider_override_id TEXT REFERENCES providers(id),
  notes TEXT,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (title_id)
);

INSERT INTO watchlist_items_new (
  id, title_id, season_id, state, user_rating, provider_override_id,
  notes, added_at, updated_at
)
SELECT
  id, title_id, season_id, state, user_rating, provider_override_id,
  notes, added_at, updated_at
FROM watchlist_items;

DROP TABLE watchlist_items;
ALTER TABLE watchlist_items_new RENAME TO watchlist_items;
