-- Persist the unique unguessable share token for the read-only public watchlist view
CREATE TABLE watchlist_shares (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  share_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
