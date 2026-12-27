-- Persist ordered list of preferred streaming providers for auto-selection on add
CREATE TABLE preferred_providers (
  provider_id TEXT PRIMARY KEY REFERENCES providers(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_preferred_providers_position
  ON preferred_providers (position);
