-- Persist the user's last selected watchlist view settings across refreshes and logins
CREATE TABLE watchlist_view_preferences (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  group_by TEXT NOT NULL DEFAULT 'none' CHECK (group_by IN ('none', 'service', 'end_date')),
  sort_by TEXT NOT NULL DEFAULT 'custom' CHECK (sort_by IN ('custom', 'score', 'end_date', 'service')),
  provider_filter TEXT NOT NULL DEFAULT '',
  include_addons INTEGER NOT NULL DEFAULT 0 CHECK (include_addons IN (0, 1)),
  include_inactive INTEGER NOT NULL DEFAULT 0 CHECK (include_inactive IN (0, 1)),
  updated_at TEXT NOT NULL
);
