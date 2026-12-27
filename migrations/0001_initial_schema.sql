-- CurtainCall Initial Schema (D1 / SQLite)

CREATE TABLE titles (
  id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL CHECK (media_type IN ('series', 'movie')),
  tmdb_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  release_year INTEGER,
  release_date TEXT,
  overview_short TEXT,
  genres_json TEXT NOT NULL DEFAULT '[]',
  vote_average REAL,
  vote_count INTEGER,
  sync_status TEXT NOT NULL DEFAULT 'ok' CHECK (sync_status IN ('ok', 'stale', 'removed')),
  last_checked_at TEXT,
  last_changed_at TEXT,
  next_check_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (media_type, tmdb_id)
);

CREATE TABLE seasons (
  id TEXT PRIMARY KEY,
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  season_number INTEGER NOT NULL CHECK (season_number >= 1),
  episode_count INTEGER,
  premiere_date TEXT,
  finale_date TEXT,
  date_confidence TEXT NOT NULL CHECK (date_confidence IN (
    'confirmed', 'estimated', 'all_at_once_drop', 'hiatus_tbd', 'split_part_pending'
  )),
  part_summary TEXT,
  status TEXT NOT NULL CHECK (status IN ('upcoming', 'airing', 'complete', 'hiatus')),
  sync_status TEXT NOT NULL DEFAULT 'ok' CHECK (sync_status IN ('ok', 'stale', 'removed')),
  last_checked_at TEXT NOT NULL,
  last_changed_at TEXT,
  next_check_at TEXT NOT NULL,
  UNIQUE (title_id, season_number)
);

CREATE TABLE providers (
  id TEXT PRIMARY KEY,
  tmdb_provider_id INTEGER UNIQUE,
  canonical_name TEXT NOT NULL,
  is_addon INTEGER NOT NULL DEFAULT 0 CHECK (is_addon IN (0, 1))
);

CREATE TABLE availability (
  id TEXT PRIMARY KEY,
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  season_id TEXT REFERENCES seasons(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL REFERENCES providers(id),
  region TEXT NOT NULL DEFAULT 'US',
  monetization_type TEXT NOT NULL CHECK (monetization_type IN (
    'subscription_base', 'add_on_channel', 'free_with_ads', 'rent_buy_excluded'
  )),
  availability_scope TEXT NOT NULL CHECK (availability_scope IN ('season', 'series_fallback', 'movie')),
  sync_status TEXT NOT NULL DEFAULT 'ok' CHECK (sync_status IN ('ok', 'stale', 'removed')),
  miss_count INTEGER NOT NULL DEFAULT 0,
  last_verified_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_availability_unique
  ON availability (title_id, COALESCE(season_id, ''), provider_id, region, monetization_type);

CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  feed_url TEXT NOT NULL UNIQUE,
  source_type TEXT NOT NULL CHECK (source_type IN ('podcast', 'newsletter', 'critic_rss')),
  trust_weight INTEGER NOT NULL DEFAULT 10 CHECK (trust_weight BETWEEN 0 AND 20),
  etag TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  last_polled_at TEXT,
  next_check_at TEXT NOT NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE source_mentions (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  season_id TEXT REFERENCES seasons(id) ON DELETE SET NULL,
  item_guid TEXT NOT NULL,
  item_url TEXT NOT NULL,
  item_title TEXT NOT NULL,
  short_attribution TEXT NOT NULL,
  published_at TEXT,
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'dismissed')),
  UNIQUE (source_id, item_guid, title_id)
);

CREATE TABLE watchlist_items (
  id TEXT PRIMARY KEY,
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  season_id TEXT REFERENCES seasons(id) ON DELETE SET NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'watching', 'completed', 'dropped', 'dismissed')),
  user_rating INTEGER CHECK (user_rating IS NULL OR (user_rating BETWEEN 1 AND 5)),
  provider_override_id TEXT REFERENCES providers(id),
  notes TEXT,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (title_id)
);

CREATE TABLE taste_preferences (
  id TEXT PRIMARY KEY,
  pref_type TEXT NOT NULL CHECK (pref_type IN ('seed_title', 'genre_like', 'genre_avoid')),
  value TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (pref_type, value)
);

CREATE INDEX idx_titles_movie_next_check ON titles (media_type, next_check_at);
CREATE INDEX idx_availability_region_provider ON availability (region, provider_id, sync_status);
CREATE INDEX idx_seasons_next_check ON seasons (next_check_at);
CREATE INDEX idx_seasons_finale_date ON seasons (finale_date, date_confidence);
CREATE INDEX idx_mentions_status_pub ON source_mentions (review_status, published_at);
CREATE INDEX idx_sources_next_check ON sources (enabled, next_check_at);

-- Seed common US streaming providers (base SVOD, free/FAST, and add-on channels)
INSERT OR IGNORE INTO providers (id, tmdb_provider_id, canonical_name, is_addon) VALUES
  ('netflix', 8, 'Netflix', 0),
  ('prime_video', 9, 'Prime Video', 0),
  ('hulu', 15, 'Hulu', 0),
  ('disney_plus', 337, 'Disney+', 0),
  ('apple_tv_plus', 350, 'Apple TV+', 0),
  ('peacock', 386, 'Peacock', 0),
  ('paramount_plus', 531, 'Paramount+', 0),
  ('max', 1899, 'Max', 0),
  ('tubi', 73, 'Tubi', 0),
  ('kanopy', 191, 'Kanopy', 0),
  ('pluto_tv', 300, 'Pluto TV', 0),
  ('amc_plus_amazon', 528, 'AMC+ (Prime Channel)', 1),
  ('paramount_plus_amazon', 582, 'Paramount+ (Prime Channel)', 1),
  ('mgm_plus_amazon', 583, 'MGM+ (Prime Channel)', 1),
  ('starz_amazon', 1794, 'Starz (Prime Channel)', 1),
  ('max_amazon', 1825, 'Max (Prime Channel)', 1),
  ('apple_tv_plus_amazon', 2243, 'Apple TV+ (Prime Channel)', 1);
