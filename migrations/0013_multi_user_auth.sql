-- Multi-user public sign-up schema migration:
-- 1. Add users and sessions tables and seed the migrated legacy owner account.
-- 2. Scope user-owned tables (watchlist_items, watchlist_order, watchlist_view_preferences,
--    watchlist_shares, preferred_providers, taste_preferences) by user_id and backfill
--    existing single-user data to the migrated owner account.
-- 3. Keep sources and source_mentions as shared ingestion tables, adding per-user
--    user_sources (subscriptions, custom names, trust weights, enabled flags) and
--    user_mention_decisions (per-user approved/dismissed inbox decisions).
--
-- Note: SQLite's PRAGMA defer_foreign_keys = ON does NOT suppress ON DELETE CASCADE during
-- DROP TABLE, so watchlist_order is explicitly backed up and restored around rebuilding
-- watchlist_items.

PRAGMA defer_foreign_keys = ON;

-- 1. Users & Sessions

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO users (id, email, display_name, password_hash, role, created_at, updated_at)
VALUES (
  'owner-legacy',
  'j@joshuahoover.com',
  'Joshua',
  NULL,
  'admin',
  strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE INDEX idx_sessions_user_id ON sessions (user_id);
CREATE INDEX idx_sessions_expires_at ON sessions (expires_at);

-- 2. Rebuild watchlist_items & watchlist_order with user_id (preserving order rows)

CREATE TABLE watchlist_order_backup (
  watchlist_item_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO watchlist_order_backup (watchlist_item_id, position, updated_at)
SELECT watchlist_item_id, position, updated_at
FROM watchlist_order;

CREATE TABLE watchlist_items_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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
  UNIQUE (user_id, title_id)
);

INSERT INTO watchlist_items_new (
  id, user_id, title_id, season_id, state, user_rating,
  provider_override_id, notes, added_at, updated_at
)
SELECT
  id, 'owner-legacy', title_id, season_id, state, user_rating,
  provider_override_id, notes, added_at, updated_at
FROM watchlist_items;

DROP TABLE watchlist_items;
ALTER TABLE watchlist_items_new RENAME TO watchlist_items;

CREATE INDEX idx_watchlist_items_user_state_added
  ON watchlist_items (user_id, state, added_at DESC);

CREATE INDEX idx_watchlist_items_user_high_rating
  ON watchlist_items (user_id, user_rating, title_id)
  WHERE user_rating >= 4;

CREATE INDEX idx_watchlist_items_title_state
  ON watchlist_items (title_id, state);

CREATE TABLE watchlist_order_new (
  watchlist_item_id TEXT PRIMARY KEY REFERENCES watchlist_items(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO watchlist_order_new (watchlist_item_id, user_id, position, updated_at)
SELECT b.watchlist_item_id, w.user_id, b.position, b.updated_at
FROM watchlist_order_backup b
INNER JOIN watchlist_items w ON w.id = b.watchlist_item_id;

DROP TABLE watchlist_order;
ALTER TABLE watchlist_order_new RENAME TO watchlist_order;
DROP TABLE watchlist_order_backup;

CREATE INDEX idx_watchlist_order_user_position
  ON watchlist_order (user_id, position);

-- 3. Rebuild watchlist_view_preferences keyed by user_id

CREATE TABLE watchlist_view_preferences_new (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  group_by TEXT NOT NULL DEFAULT 'none' CHECK (group_by IN ('none', 'service', 'end_date')),
  sort_by TEXT NOT NULL DEFAULT 'custom' CHECK (sort_by IN ('custom', 'score', 'end_date', 'service')),
  provider_filter TEXT NOT NULL DEFAULT '',
  include_addons INTEGER NOT NULL DEFAULT 0 CHECK (include_addons IN (0, 1)),
  include_inactive INTEGER NOT NULL DEFAULT 0 CHECK (include_inactive IN (0, 1)),
  updated_at TEXT NOT NULL
);

INSERT INTO watchlist_view_preferences_new (
  user_id, group_by, sort_by, provider_filter, include_addons, include_inactive, updated_at
)
SELECT
  'owner-legacy', group_by, sort_by, provider_filter, include_addons, include_inactive, updated_at
FROM watchlist_view_preferences
WHERE id = 1;

DROP TABLE watchlist_view_preferences;
ALTER TABLE watchlist_view_preferences_new RENAME TO watchlist_view_preferences;

-- 4. Rebuild watchlist_shares keyed by user_id

CREATE TABLE watchlist_shares_new (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  share_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

INSERT INTO watchlist_shares_new (user_id, share_token, created_at)
SELECT 'owner-legacy', share_token, created_at
FROM watchlist_shares
WHERE id = 1;

DROP TABLE watchlist_shares;
ALTER TABLE watchlist_shares_new RENAME TO watchlist_shares;

-- 5. Rebuild preferred_providers keyed by (user_id, provider_id)

CREATE TABLE preferred_providers_new (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, provider_id)
);

INSERT INTO preferred_providers_new (user_id, provider_id, position, updated_at)
SELECT 'owner-legacy', provider_id, position, updated_at
FROM preferred_providers;

DROP TABLE preferred_providers;
ALTER TABLE preferred_providers_new RENAME TO preferred_providers;

CREATE INDEX idx_preferred_providers_user_position
  ON preferred_providers (user_id, position);

-- 6. Rebuild taste_preferences scoped by user_id

CREATE TABLE taste_preferences_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pref_type TEXT NOT NULL CHECK (pref_type IN ('seed_title', 'genre_like', 'genre_avoid')),
  value TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, pref_type, value)
);

INSERT INTO taste_preferences_new (id, user_id, pref_type, value, created_at)
SELECT id, 'owner-legacy', pref_type, value, created_at
FROM taste_preferences;

DROP TABLE taste_preferences;
ALTER TABLE taste_preferences_new RENAME TO taste_preferences;

CREATE INDEX idx_taste_preferences_user_type
  ON taste_preferences (user_id, pref_type, created_at DESC);

-- 7. Shared sources & source_mentions + per-user subscriptions and inbox decisions

CREATE TABLE user_sources (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  trust_weight INTEGER NOT NULL DEFAULT 10 CHECK (trust_weight BETWEEN 0 AND 20),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  subscribed_at TEXT NOT NULL,
  PRIMARY KEY (user_id, source_id)
);

INSERT INTO user_sources (user_id, source_id, name, trust_weight, enabled, subscribed_at)
SELECT
  'owner-legacy',
  id,
  name,
  trust_weight,
  enabled,
  strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
FROM sources;

CREATE INDEX idx_user_sources_user_enabled
  ON user_sources (user_id, enabled, source_id);

CREATE INDEX idx_user_sources_source_enabled
  ON user_sources (source_id, enabled);

CREATE TABLE user_mention_decisions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mention_id TEXT NOT NULL REFERENCES source_mentions(id) ON DELETE CASCADE,
  review_status TEXT NOT NULL CHECK (review_status IN ('approved', 'dismissed')),
  decided_at TEXT NOT NULL,
  PRIMARY KEY (user_id, mention_id)
);

INSERT INTO user_mention_decisions (user_id, mention_id, review_status, decided_at)
SELECT
  'owner-legacy',
  id,
  review_status,
  strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
FROM source_mentions
WHERE review_status IN ('approved', 'dismissed');

CREATE INDEX idx_user_mention_decisions_user_status
  ON user_mention_decisions (user_id, review_status, mention_id);

-- Add shared-ingestion indexes on source_mentions and drop obsolete single-user review_status indexes
DROP INDEX IF EXISTS idx_mentions_status_pub;
DROP INDEX IF EXISTS idx_source_mentions_title_status;

CREATE INDEX idx_source_mentions_source_pub
  ON source_mentions (source_id, published_at DESC, id DESC);

CREATE INDEX idx_source_mentions_title
  ON source_mentions (title_id, source_id);
