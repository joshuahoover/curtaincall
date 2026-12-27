-- Allow 'web_page' as a source_type for checking web URLs in addition to RSS/Atom feeds

PRAGMA defer_foreign_keys = ON;

CREATE TABLE sources_new (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  feed_url TEXT NOT NULL UNIQUE,
  source_type TEXT NOT NULL CHECK (source_type IN ('podcast', 'newsletter', 'critic_rss', 'web_page')),
  trust_weight INTEGER NOT NULL DEFAULT 10 CHECK (trust_weight BETWEEN 0 AND 20),
  etag TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  last_polled_at TEXT,
  next_check_at TEXT NOT NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);

INSERT INTO sources_new (
  id, name, feed_url, source_type, trust_weight, etag,
  enabled, last_polled_at, next_check_at, consecutive_failures
)
SELECT
  id, name, feed_url, source_type, trust_weight, etag,
  enabled, last_polled_at, next_check_at, consecutive_failures
FROM sources;

DROP TABLE sources;
ALTER TABLE sources_new RENAME TO sources;

CREATE INDEX idx_sources_next_check ON sources (enabled, next_check_at);
