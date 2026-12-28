-- Optimize D1 query read/write volume:
-- 1. Drop low-selectivity region index that caused full availability table scans.
-- 2. Add composite indexes for availability lookups by title/season, inbox mention joins,
--    and watchlist state/rating filtering.

DROP INDEX IF EXISTS idx_availability_region_provider;

CREATE INDEX IF NOT EXISTS idx_availability_title_season_region
  ON availability (title_id, season_id, region);

CREATE INDEX IF NOT EXISTS idx_source_mentions_title_status
  ON source_mentions (title_id, review_status);

CREATE INDEX IF NOT EXISTS idx_watchlist_items_state_added
  ON watchlist_items (state, added_at DESC);

CREATE INDEX IF NOT EXISTS idx_watchlist_items_high_rating
  ON watchlist_items (user_rating, title_id)
  WHERE user_rating >= 4;
