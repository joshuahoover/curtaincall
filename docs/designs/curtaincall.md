# CurtainCall — Personal TV & Movie Watchlist with Service & Finale-Date Grouping

*   **Author:** Joshua Hoover
*   **Status:** Proposed (Post-Review Revision)
*   **Date:** 2026-12-26

--------------------------------------------------------------------------------

## Overview

CurtainCall is a private, single-user web application for a viewer in the United States. It replaces a manually maintained watchlist of TV series (and movies) heard about through podcasts, articles, and word of mouth. CurtainCall looks up US streaming availability and latest-season full-availability (end) dates automatically, surfaces candidate titles from user-configured RSS/Atom feeds in a review inbox, scores each title deterministically with a plain-English breakdown, and lets the user group and sort their list by US streaming service, season end date, and recommendation score.

This is a **personal project first**. Commercial release is not a V1 goal.

## The Problem

Maintaining a long watchlist across fragmented US streaming services is currently a manual chore:

*   A viewer hears about shows through podcasts, reviews, articles, and word of mouth and records them in a private list.
*   To avoid paying for an active service before a season is finished—or losing track of what is on which service—the viewer manually looks up and updates each series' **US streaming service** and **latest-season finale / full-availability date**.
*   Existing TV and movie apps do not fit this workflow:
    *   **Social-first trackers (e.g., Letterboxd):** Optimize for feeds, followers, and public reviews rather than private season-completion planning.
    *   **History-first trackers (e.g., Trakt):** Optimize for logging watched episodes rather than source-backed discovery and binge-ready grouping.
    *   **Availability aggregators (e.g., JustWatch, Reelgood):** Answer "where does this stream today?" but do not organize a personal queue around latest-season completion dates, podcast/critic attribution, or transparent fit scores.
*   Manual dates drift whenever a show splits a season into two parts, takes a hiatus, adds episodes, or changes streaming services.

## Goals

*   **Eliminate manual lookup for saved titles:** Given a series or movie added to the watchlist, automatically resolve its current US streaming service (`region='US'`), tier classification (base subscription, add-on channel, or free with ads), and latest-season run dates / full-availability date.
*   **Make finale-date uncertainty explicit:** Label every season end date with its canonical `date_confidence` state (`confirmed`, `estimated`, `all_at_once_drop`, `hiatus_tbd`, or `split_part_pending`) and a `last_checked_at` timestamp.
*   **Support binge-ready grouping and sorting:** Let the user **group** their watchlist by US streaming service or by season end-date horizon, and **sort** by service, season end date, or recommendation score.
*   **Source-backed discovery via review inbox:** Poll user-configured RSS/Atom feeds (podcasts, critic reviews, newsletters) into a review inbox (`pending`) with attribution snippets and outbound links—never copying full articles or transcripts.
*   **Transparent deterministic fit scoring:** Compute a reproducible 0–100 recommendation score from explicit weights and show the plain-English reasons behind the score.
*   **Private, low-overhead use:** No social feeds and no required episode-by-episode logging.
*   **Replaceable data-provider seam:** Keep metadata, US availability, and RSS feed ingestion behind TypeScript adapter interfaces so personal-tier APIs can be replaced by commercially licensed feeds later without rewriting domain logic.

## Non-Goals

*   **Automated subscription rotation schedules:** CurtainCall will not generate "subscribe to Service A in January, Service B in February" plans.
*   **Weekly viewing-hour capacity math:** No hour-budget estimation or bin-packing optimization.
*   **Direct subscription billing or cancellation management:** CurtainCall will not store payment credentials, track invoices, or cancel services on the user's behalf.
*   **Social networking features:** No followers, public profiles, friend feeds, or community comment threads.
*   **Household or multi-profile optimization:** Built for one individual viewer's taste and list.
*   **Non-US streaming catalogs:** `region='US'` availability only. (TMDB does not distinguish contiguous US from Alaska/Hawaii/territories.)
*   **Live sports and live news scheduling.**
*   **Full-text redistribution of reviews or transcripts:** Link out to original reviews/episodes with brief attribution only.
*   **LLM scoring or disambiguation in V1:** Deferred (see Alternative G) because deterministic matching plus a human-reviewed inbox avoids token cost, prompt-injection surface, and schema drift in V1.

## Decisions Made (Resolved During Drafting & Review)

*   **Intake scope (Hybrid V1):** Manual quick-add plus curated RSS/Atom polling into a human-reviewed inbox (`pending` → `approved` / `dismissed`).
*   **Scoring model (Deterministic V1):** Weighted 0–100 formula using seed-title genre overlap, watchlist/rating signals, configured source `trust_weight`, and TMDB baseline rating. No LLM dependency in V1.
*   **Split-season & `TBD` bucketing:** Child `season_parts` rows model multi-part seasons; rolling date buckets eliminate calendar/rolling gaps.
*   **V1 hosting target:** Single concrete stack — **Cloudflare Workers + D1 (SQLite) + Cron Triggers + Static Assets**, using **Hono** for routing, **React + Vite (TypeScript)** for the UI, **`fast-xml-parser`** for RSS/Atom parsing (no `DOMParser` in Workers), and **Vitest** for tests.
*   **Auth:** Cloudflare Access (verifying `Cf-Access-Jwt-Assertion`) in production, with a local-only dev bypass flag (`ALLOW_LOCAL_DEV_AUTH=true` in `.dev.vars`, never enabled in production) and an explicit `CRON_SECRET` / Workers `scheduled` handler separation for refresh jobs.

## Open Questions

*   **Q2 — Initial configured source list:** Which specific podcasts, critic review sites, and newsletters will seed the `sources` table? Kept intentionally empty in the schema so the user can add real feeds via `SettingsView` after deployment.

## Critical User Journeys (CUJs)

### CUJ 1: Add a Title Heard About Elsewhere and See When It's Ready

*   **Given:** The user hears about a new TV series on a podcast and opens CurtainCall.
*   **When:** The user searches for and adds the series via `QuickAddModal`.
*   **Then:** CurtainCall resolves and saves the US streaming service (`region='US'`, distinguishing `subscription_base`, `add_on_channel`, `free_with_ads`, or `rent_buy_excluded`), the latest non-special season's run dates and full-availability date with a `date_confidence` enum label and `last_checked_at` timestamp, plus an initial 0–100 score and `reasons[]`.

### CUJ 2: Group and Sort the Watchlist to Decide What to Watch or Subscribe To

*   **Given:** The user has a watchlist of 20+ saved series and movies spanning multiple US streaming services, some complete and some airing weekly or split into parts.
*   **When:** The user switches between grouping by **US streaming service** and grouping by **season end date**, and sorts by **recommendation score**, **season end date**, or **service**.
*   **Then:** Titles regroup in the UI showing service tier (`subscription_base`, `add_on_channel`, `free_with_ads`), season completion status, and fit score. Split seasons whose Part 1 is complete while Part 2 is undated remain labeled `Part 1 ready / Part 2 TBD` inside `Hiatus / Split / TBD` rather than appearing fully complete.

### CUJ 3: Review Candidates from Configured Sources (Inbox)

*   **Given:** The user has configured seed titles/genres and one or more RSS/Atom sources in `SettingsView`.
*   **When:** The scheduled RSS poller runs and finds candidate title mentions in feed items, and the user opens `InboxView`.
*   **Then:** `InboxView` displays each `pending` mention with its US streaming service, expected/confirmed full-availability date, recommendation score, short attribution snippet, outbound link to the original item, and `Approve` (adds to watchlist) / `Dismiss` (records negative preference) actions.

### CUJ 4: Handle Mid-Season Date Shifts and Service Changes

*   **Given:** A saved series is on the watchlist with `date_confidence = 'estimated'` and a finale date on Service A, and upstream metadata later moves the finale date or switches availability to Service B.
*   **When:** The scheduled metadata refresh runs.
*   **Then:** CurtainCall updates the season record, updates `last_changed_at` and `last_checked_at`, and moves the title into the updated group without deleting the user's watchlist state, rating, or notes.

## Technical Plan (Architecture)

### System Architecture

```text
+-------------------------------------------------------------------+
|               React + Vite SPA (Cloudflare Static Assets)         |
|  - WatchlistView (Group: service | end_date; Sort: + score)       |
|  - InboxView ("Suggested from sources": Approve / Dismiss)        |
|  - QuickAddModal (search -> preview US service & finale date)     |
|  - SettingsView (seed titles, genres, configured RSS sources)     |
+-------------------------------+-----------------------------------+
                                | HTTPS (Cloudflare Access JWT)
                                v
+-------------------------------------------------------------------+
|              Cloudflare Worker (src/index.ts, Hono)               |
|  fetch(): API Routes + Static Assets  |  scheduled(): Cron Jobs   |
+-------+-------------------------+-------------------------+-------+
        |                         |                         |
        v                         v                         v
+---------------+   +---------------------------+   +---------------+
| D1 Database   |   | Deterministic Scorer      |   | Bounded Batch |
| (SQLite DDL)  |   | & Grouping Engine         |   | Refresh Jobs  |
| - titles      |   | - 0..100 weighted score   |   | - RSS poller  |
| - seasons     |   | - rolling date buckets    |   | - TMDB/TVmaze |
| - season_parts|   | - provider tier filtering |   |   sync w/     |
| - availability|   +-------------+-------------+   |   circuit     |
| - sources     |                 |                 |   breaker     |
| - mentions    |                 v                 +-------+-------+
| - watchlist   |   +---------------------------------------+-------+
| - preferences |   |            External Adapter Layer             |
+---------------+   |  tmdb.ts (metadata + US watch providers)      |
                    |  tvmaze.ts (TV episode air-date supplement)   |
                    |  rss.ts (RSS/Atom parser w/ SSRF guards)      |
                    +-----------------------------------------------+
```

### Upstream API Realities & Explicit Fallbacks

*   **TMDB `v3` Bearer Auth (`Authorization: Bearer <TMDB_READ_TOKEN>`):**
    *   Search: `GET /3/search/multi` (filtered to `tv` and `movie`).
    *   TV details & external IDs: `GET /3/tv/{id}?append_to_response=external_ids,watch/providers`.
    *   Season episodes: `GET /3/tv/{id}/season/{season_number}`. Always skip `season_number = 0` (Specials).
    *   Movie details: `GET /3/movie/{id}?append_to_response=watch/providers`.
    *   **Attribution:** Required TMDB and **JustWatch** attribution displayed in app footer and `README.md` (TMDB watch providers are powered by JustWatch).
*   **TMDB Watch Providers Limitation (`results.US`):**
    *   TMDB returns only `flatrate`, `free`, `ads`, `rent`, and `buy`. It has **no** `add_on_channel` flag and **no** `valid_from`/`valid_until` dates.
    *   TMDB watch providers are primarily **series-level**; when season-level data is absent, fall back to series-level availability and flag `availability_scope = 'series_fallback'` vs. `'season'`.
    *   Map `flatrate` → `subscription_base`, **except** provider IDs listed in a static `ADD_ON_PROVIDER_IDS` map (e.g., Prime Video Channels variants, Apple TV Channel variants) → `add_on_channel`. Map `free` and `ads` → `free_with_ads`. Map `rent` and `buy` → `rent_buy_excluded`. Users can also set a manual `provider_override` on a watchlist item if an upstream mapping is wrong.
*   **TVmaze (Air-Date Supplement Only — No US Streaming Catalog):**
    *   Cross-reference using TMDB `external_ids`: try `GET https://api.tvmaze.com/lookup/shows?imdb={imdb_id}`, then `?thetvdb={tvdb_id}`. If neither exists, skip TVmaze (do not fuzzy-match by title alone).
    *   Fetch `GET https://api.tvmaze.com/shows/{tvmaze_id}/episodes` and use `airdate` (YYYY-MM-DD local broadcast date) as the canonical date for comparing weekly finales; fall back to UTC `airstamp` converted to `America/New_York` if `airdate` is null.

### Latest-Season Selection, Split Seasons & `date_confidence` Rules

*   **"Latest season" selection:** Exclude `season_number = 0`. Pick the highest `season_number` that has at least one episode with an `air_date` or `premiere_date` on or before `today + 180 days` (otherwise the highest announced season). When a newer season is announced for a show already on the watchlist, keep the existing `watchlist_items` row intact and insert a new season row; surface an optional "Season N+1 announced" indicator.
*   **Movies:** Stored in `titles` with `media_type = 'movie'`. In `availability`, `watchlist_items`, and `source_mentions`, `season_id` is nullable and `title_id` is always `NOT NULL`. Movies with a past US streaming availability date land in `Ready Now (Complete)`.
*   **Split seasons (`season_parts`):** Each `seasons` row has 1 or more `season_parts` rows (e.g., `part_number = 1`, `part_number = 2`). A multi-part season is `complete` only when **every** known part is complete and no subsequent part is marked `pending`.
*   **Deterministic `date_confidence` derivation:**
    1.  If all episodes share the same `air_date` (or `<= 1` day span) and `air_date <= today` → `all_at_once_drop` (`status = 'complete'`).
    2.  Else if `season_parts` has `>= 2` parts and an earlier part is complete while a later part has `finale_date IS NULL` or is in the future → `split_part_pending` (`status = 'airing'` or `'hiatus'`).
    3.  Else if `episode_count > 0` and all `episode_count` episodes have valid `air_date` values (using max `air_date` as `finale_date`) → `confirmed` (`status = 'complete'` if `finale_date <= today`, else `'airing'` if `premiere_date <= today`, else `'upcoming'`).
    4.  Else if at least 1 upcoming episode exists with a known cadence (e.g., weekly) and `episode_count` is known, extrapolate `finale_date` → `estimated` (`status = 'airing'` or `'upcoming'`).
    5.  Else → `hiatus_tbd` (`finale_date = NULL`, `status = 'hiatus'` if premiered, else `'upcoming'`).

### Refresh, Error Separation & Circuit Breaker

*   **Adapter Result Envelope:** `AvailabilityAdapter` returns `{ status: 'ok', providers } | { status: 'ok_empty' } | { status: 'transient_error' | 'rate_limited' | 'schema_error', error }`.
*   **Debouncing Rule:** `miss_count` increments **only** on structurally valid `ok_empty` responses. Network failures, HTTP 429/5xx, or schema errors set `sync_status = 'stale'` without incrementing `miss_count`. An active availability row is marked removed (`sync_status = 'removed'`) after `MISS_REMOVAL_THRESHOLD = 3` consecutive `ok_empty` runs.
*   **Batch Anomaly Circuit Breaker:** If `>= 50%` of seasons in a refresh batch (minimum 5 seasons checked) return `ok_empty`, abort removals for that batch and log a warning.
*   **Volatility-Based Scheduling (`next_check_at`):**
    *   `airing` or `finale_date` within 14 days: re-check every **24 hours**.
    *   `hiatus_tbd` / `split_part_pending` / `upcoming`: re-check every **72 hours**.
    *   `complete` (already ready): re-check every **7 days** (for service changes).
    *   Failing RSS feeds: exponential backoff (6h → 24h → 72h).
*   **Workers Free-Tier Budget:** Default `refreshSeasonsBatch(limit = 8)` and `pollSourcesBatch(limit = 3)` with max 2 TMDB/TVmaze calls per season (`<= 25` subrequests per Cron invocation, well under Cloudflare Free tier's 50-subrequest limit). Cron schedule: `0 */6 * * *` (4 runs/day = up to 32 season refreshes and 12 feed polls/day). Target capacity: ~150 watchlist items and ~15 RSS feeds at \$0/month within Cloudflare Workers Free + D1 Free + TMDB/TVmaze free tiers.

### Grouping, Visibility & Sorting Rules

*   **Group by US Streaming Service:** Groups by `providers.canonical_name` (seeded with known brands and aliases; rebrands resolved at read time via `providers.canonical_brand_id`).
    *   `subscription_base` and `free_with_ads` are included by default.
    *   `add_on_channel` is excluded by default unless `includeAddons=true` (when shown, badged as e.g. `Prime Video + Starz`).
    *   `rent_buy_excluded` is excluded unless `includeRentBuy=true` (optional query param, default `false`).
*   **Group by Season End Date (Rolling Horizons, UTC date compared to today):**
    1.  `Ready Now (Complete)` — `status = 'complete'` (or movie already streaming).
    2.  `Finishes Within 30 Days` — `today < finale_date <= today + 30 days`.
    3.  `Finishes in 31–90 Days` — `today + 30 days < finale_date <= today + 90 days`.
    4.  `Later (90+ Days)` — `finale_date > today + 90 days`.
    5.  `Hiatus / Split / TBD` — `finale_date IS NULL` or `date_confidence IN ('hiatus_tbd', 'split_part_pending')`.
*   **Sort Keys (within or across groups):** `score` (`DESC`), `end_date` (`ASC`, `NULL` last), `service` (`ASC`).

### Deterministic Scoring Formula (`src/scoring/engine.ts`, `model_version = 'v1-det'`)

Every title receives a clamped integer score in `[0, 100]`:

*   **Base neutral score:** `50`
*   **Genre overlap with seed titles / positively rated watchlist items (max `+25`):** `round(25 * (matched_genres / max(1, title_genres_count)))`
*   **Dismissed genre penalty (max `-20`):** `-5` per genre present in `>= 2` dismissed items/genres with `preference = 'avoid'` (capped at `-20`).
*   **TMDB baseline rating (max `+15`, min `-10`):** Applied only when `vote_count >= 50`: `round(((vote_average - 6.0) / 3.0) * 15)`, clamped to `[-10, +15]`. (`0` if `vote_count < 50` or missing.)
*   **Configured source `trust_weight` bonus (max `+20`):** Highest `trust_weight` among approving/citing `sources` rows (scale `0..20`, default `10`).
*   **`reasons[]`:** Array of `{ factor: string, delta: number, detail: string }` rendered verbatim in the UI so the user sees exact score provenance.

### RSS / Atom Extraction & Security Guards (`src/adapters/rss.ts`)

*   **SSRF protection:** `POST /api/sources` validates `feed_url` is `https:` only, resolves host checks rejecting `localhost`, `.local`, private IPv4/IPv6 ranges (`10.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, `fc00::/7`), disables auto-following redirects to blocked schemes/hosts, enforces `5s` timeout, and enforces `1 MB` max response body.
*   **Parsing:** Uses `fast-xml-parser` with entity expansion disabled (no XXE). Reads RSS (`<item>`, `<guid>`, `<link>`, `<title>`, `<description>`, `<content:encoded>`, `<itunes:summary>`, `<pubDate>`) and Atom (`<entry>`, `<id>`, `<link href>`, `<title>`, `<summary>`, `<content>`, `<updated>`). Supports conditional requests via `If-None-Match` (`ETag`) / `304 Not Modified`.
*   **Sanitization:** Strips all HTML tags from extracted text, truncates `short_attribution` to `240` characters, and accepts only `http:` / `https:` for `item_url`.
*   **Candidate title matching (deterministic V1):** Extracts quoted phrases (single/double/smart quotes) and capitalized multi-word spans from the feed item title + snippet; matches against (1) normalized existing `titles.name` in D1 first, then (2) at most `3` live TMDB search calls per feed item if unmatched, accepting only exact normalized name matches (or `>= 0.90` trigram similarity when release year matches). Unmatched/ambiguous mentions are skipped cleanly (no inbox spam). Deduplicates on `UNIQUE(source_id, item_guid)`.

### Logical & Physical Schema (`migrations/0001_initial_schema.sql`, D1/SQLite)

```sql
CREATE TABLE titles (
  id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL CHECK (media_type IN ('series', 'movie')),
  tmdb_id INTEGER NOT NULL,
  imdb_id TEXT,
  tvdb_id INTEGER,
  tvmaze_id INTEGER,
  name TEXT NOT NULL,
  release_year INTEGER,
  overview_short TEXT,
  genres_json TEXT NOT NULL DEFAULT '[]',
  vote_average REAL,
  vote_count INTEGER,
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
  status TEXT NOT NULL CHECK (status IN ('upcoming', 'airing', 'complete', 'hiatus')),
  sync_status TEXT NOT NULL DEFAULT 'ok' CHECK (sync_status IN ('ok', 'stale', 'removed')),
  last_checked_at TEXT NOT NULL,
  last_changed_at TEXT,
  next_check_at TEXT NOT NULL,
  UNIQUE (title_id, season_number)
);

CREATE TABLE season_parts (
  id TEXT PRIMARY KEY,
  season_id TEXT NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL CHECK (part_number >= 1),
  premiere_date TEXT,
  finale_date TEXT,
  status TEXT NOT NULL CHECK (status IN ('upcoming', 'airing', 'complete', 'hiatus')),
  UNIQUE (season_id, part_number)
);

CREATE TABLE providers (
  id TEXT PRIMARY KEY,
  tmdb_provider_id INTEGER UNIQUE,
  canonical_name TEXT NOT NULL,
  canonical_brand_id TEXT,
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
  last_verified_at TEXT NOT NULL,
  UNIQUE (title_id, COALESCE(season_id, ''), provider_id, region, monetization_type)
);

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

CREATE INDEX idx_availability_region_provider ON availability (region, provider_id, sync_status);
CREATE INDEX idx_seasons_next_check ON seasons (next_check_at);
CREATE INDEX idx_seasons_finale_date ON seasons (finale_date, date_confidence);
CREATE INDEX idx_mentions_status_pub ON source_mentions (review_status, published_at);
CREATE INDEX idx_sources_next_check ON sources (enabled, next_check_at);
```

*(Note: Scores are computed deterministically on read from current DB rows so no stale `score_snapshots` or append-only `taste_signals` table is needed in V1. Note also that SQLite `UNIQUE` expressions using `COALESCE` require index syntax `CREATE UNIQUE INDEX idx_availability_unique ON availability (title_id, COALESCE(season_id, ''), provider_id, region, monetization_type);` in D1 migrations.)*

### API Surface (All Require Auth Except `/health`)

*   `GET /health` — returns `{ ok: true }`.
*   `GET /api/watchlist?groupBy=service|end_date&sort=score|end_date|service&includeAddons=false&includeRentBuy=false` — returns grouped watchlist items with computed `score`, `reasons[]`, `availability`, and season/part metadata. Pure DB read (zero external calls).
*   `GET /api/titles/search?q=<query>` — searches TMDB (`400` if `q.length < 2`).
*   `POST /api/watchlist` — body `{ tmdb_id, media_type, notes? }`; fetches TMDB + TVmaze details (`502` on upstream failure, `409` if already saved), inserts/updates rows, returns `201`.
*   `PATCH /api/watchlist/:id` — updates `{ state?, user_rating?, notes?, provider_override_id? }`; `404` if missing.
*   `DELETE /api/watchlist/:id` — deletes item (`204`).
*   `GET /api/inbox?status=pending` — lists `source_mentions` joined with title/season/availability and score.
*   `POST /api/inbox/:id/decision` — body `{ decision: 'approved' | 'dismissed' }`. If `approved` and title not on watchlist, creates `watchlist_items` row (`state='queued'`).
*   `GET /api/sources` — lists configured RSS/Atom sources.
*   `POST /api/sources` — body `{ name, feed_url, source_type, trust_weight? }`; validates SSRF rules (`400` on invalid URL).
*   `PATCH /api/sources/:id` — updates `{ name?, trust_weight?, enabled? }`.
*   `DELETE /api/sources/:id` — deletes source and cascades mentions (`204`).
*   `GET /api/preferences` / `POST /api/preferences` / `DELETE /api/preferences/:id` — manage `seed_title`, `genre_like`, and `genre_avoid`.
*   `POST /api/admin/refresh` — authenticated via `X-Cron-Secret` header (matching `CRON_SECRET`) OR authenticated user session; runs bounded `pollSourcesBatch(3)` + `refreshSeasonsBatch(8)`.

## Alternatives Considered

### Alternative A: Monthly 1–2 Service Subscription Optimizer with Weekly Hour Budgets

*   **Pros:** Directly targets monthly dollar savings by clustering shows into a 1–2 service monthly rotation plan.
*   **Cons:** Turns leisure viewing into recurring administrative work (taste quiz, hour-budget estimation, ongoing watch logging, staggered subscribe/cancel cycles); ignores bundles, grandfathered plans, and weekly episode drops; hard to justify a recurring app fee when the goal is reducing subscription spend.
*   **Reason for Rejection:** Rejected by author after design review: it replaced passive overpayment with ongoing planning/logging chores and brittle hour-capacity math. CurtainCall instead gives the user accurate service and finale-date grouping so the user decides when to subscribe or cancel.

### Alternative B: Generic Service-Grouped Watchlist (No Finale Dates or Source Attribution)

*   **Pros:** Smaller schema and simpler UI; avoids episode schedule tracking and RSS feed parsing.
*   **Cons:** Duplicates JustWatch and Reelgood without addressing the user's actual manual tracking chore (latest-season full-availability dates and podcast/review sources).
*   **Reason for Rejection:** Rejected by author: lacked the concrete workflow of tracking season completion dates and curated podcast/review attribution.

### Alternative C: Direct Billing and Automated Cancellation Management

*   **Pros:** Would eliminate the risk of forgetting to cancel unused subscriptions.
*   **Cons:** Requires storing payment credentials or automating vendor account flows across web, Apple, Google, and Roku billing, creating security, maintenance, and liability risk.
*   **Reason for Rejection:** Rejected by author: keeps credentials and billing liability out of scope.

### Alternative D: Household / Multi-Profile Optimization

*   **Pros:** Addresses the segment that often holds the highest number of concurrent paid services.
*   **Cons:** Introduces conflicting taste profiles, shared-account rules, and multi-user permissions before validating the core single-user workflow.
*   **Reason for Rejection:** Rejected by author: keeps initial scope focused on an individual US viewer.

### Alternative E: Manual-Only Title Add (No RSS / Newsletter Polling in V1)

*   **Pros:** Lowest build complexity and zero false-positive title extraction from feeds.
*   **Cons:** Leaves discovery dependent on the user remembering to search and add every show they hear about.
*   **Reason for Rejection:** Rejected by author in favor of Hybrid V1 (manual quick-add plus curated RSS/Atom polling into a review inbox that protects the main watchlist from bad matches).

### Alternative F: Automated Full Transcript / Article Scraping & Copying

*   **Pros:** Captures audio-only podcast mentions that never appear in show notes.
*   **Cons:** High extraction error rate (remakes, homonyms, passing mentions), high storage/token cost, and copyright/ToS exposure from storing full articles or transcripts.
*   **Reason for Rejection:** Rejected by author in favor of show-note/RSS polling with short attributions (`<= 240` chars) and outbound links to original reviews and episodes.

### Alternative G: Optional LLM / Decision-Model Adapter in V1

*   **Pros:** Could help disambiguate tricky RSS title mentions and generate natural-language rationales.
*   **Cons:** Adds another API secret, token/timeout caps, caching table, prompt-injection surface on untrusted RSS text, and fallback tests for a single-user tool that already has a human-reviewed inbox.
*   **Reason for Rejection:** Rejected by author for V1 (deferred until real RSS feeds prove deterministic matching insufficient).

### Alternative H: Existing Tools (JustWatch, Reelgood, Letterboxd, Trakt)

*   **Pros:** Already maintained with large catalogs and zero build effort.
*   **Cons:** Optimized for social networking, watched-history logging, or "where does this stream today" rather than personal discovery paired with latest-season full-availability dates and podcast/review attribution.
*   **Reason for Rejection:** Rejected by author: does not match the target workflow.

### Alternative I: Manual Spreadsheet / List (Current Baseline)

*   **Pros:** Zero engineering cost and total flexibility.
*   **Cons:** Tedious to keep accurate as seasons announce air dates, split into parts, go on hiatus, or move between streaming services.
*   **Reason for Rejection:** Rejected by author: baseline pain point CurtainCall exists to replace.

--------------------------------------------------------------------------------

## Risks & Limits / Risks & Mitigations

*   **TMDB `watch/providers` lacks add-on flags and season-level precision:** Mitigated via static `ADD_ON_PROVIDER_IDS` map, `availability_scope = 'series_fallback'` badge, and per-item `provider_override_id` for manual correction.
*   **API terms / ToS change (TMDB / JustWatch non-commercial limits):** Mitigated by keeping all calls behind `src/adapters/tmdb.ts` and `src/adapters/tvmaze.ts` so commercially licensed feeds can be substituted if the project ever goes commercial. Required TMDB + JustWatch attribution is rendered in the UI and `README.md`.
*   **Season finale dates shift mid-season or stay unannounced:** Mitigated with explicit `date_confidence` labels, `last_checked_at` / `last_changed_at` timestamps, and `season_parts` for split seasons.
*   **Upstream outages erasing active availability:** Mitigated by separating error outcomes from `ok_empty`, `MISS_REMOVAL_THRESHOLD = 3`, and the 50% batch anomaly circuit breaker.
*   **SSRF / XSS / XXE via user-supplied RSS URLs:** Mitigated by HTTPS-only URL validation, private-IP blocking, `fast-xml-parser` with entity expansion disabled, `5s` timeout, `1 MB` body limit, HTML stripping, and `http:`/`https:` link validation.
*   **Cloudflare Free-tier subrequest (50/invocation) and CPU limits:** Mitigated via bounded batch sizes (`refreshSeasonsBatch(8)`, `pollSourcesBatch(3)`), `next_check_at` volatility scheduling, and `ETag`/`304` support.
*   **Scale limits:** Designed for ~150 watchlist titles and ~15 RSS feeds for a single user (`$0/month` target on Cloudflare Free + D1 Free + TMDB/TVmaze free tiers). Larger multi-user deployments would require paid API licensing, per-user tenant isolation, and background queues.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy:** Private single-user deployment behind Cloudflare Access (`Cf-Access-Jwt-Assertion` verified against team domain/AUD). Server-side secrets (`TMDB_READ_TOKEN`, `CRON_SECRET`, `CF_ACCESS_AUD`, `CF_ACCESS_TEAM_DOMAIN`) never reach the browser. `POST /api/admin/refresh` accepts either Cloudflare Access auth or `X-Cron-Secret`.
*   **Performance & Cost:** `GET /api/watchlist` reads strictly from D1 with zero external network calls. Scheduled refreshes stay within `<= 25` subrequests per invocation.
*   **Data Integrity & Rollback:** Additive SQL migrations in `migrations/`. Upstream errors never delete user watchlist rows, notes, or ratings.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

All V1 work targets **Cloudflare Workers + D1 + Cron Triggers + Static Assets**, **Hono**, **React + Vite (TypeScript)**, **`fast-xml-parser`**, and **Vitest**. Execute in four ordered phases; each phase must pass its checkpoint before starting the next.

### Phase 1: Project Scaffold, Schema & Repository

#### 1. `package.json`, `tsconfig.json`, `vite.config.ts`, `wrangler.toml`, `eslint.config.js` (Create)

*   **Type / Scope:** Configuration & tooling.
*   **Proposed Changes:** Pin dependencies (`hono`, `fast-xml-parser`, `react`, `react-dom`, `@cloudflare/workers-types`, `vite`, `@vitejs/plugin-react`, `vitest`, `wrangler`, `eslint`, `typescript`). Define scripts: `dev`, `build`, `test`, `lint`, `db:migrate:local`, `db:migrate:remote`. Configure `wrangler.toml` with `main = "src/index.ts"`, `compatibility_date = "2026-01-01"`, D1 binding `DB` (`database_name = "curtaincall"`, `migrations_dir = "migrations"`), `[assets]` serving `dist/`, and Cron Trigger `0 */6 * * *`.

#### 2. `migrations/0001_initial_schema.sql` (Create)

*   **Type / Scope:** D1 SQLite migration.
*   **Proposed Changes:** Implement the exact DDL from `Logical & Physical Schema`, including the `CREATE UNIQUE INDEX idx_availability_unique` using `COALESCE(season_id, '')` and seed rows for common US `providers` (Netflix, Max, Hulu, Disney+, Apple TV+, Prime Video, Peacock, Paramount+, Tubi, Pluto TV, Kanopy) with `is_addon` flags.

#### 3. `src/domain/types.ts` (Create)

*   **Type / Scope:** Domain enums, DTOs, and adapter contracts.
*   **Proposed Changes:** Export canonical string literal unions (`MediaType`, `DateConfidence`, `SeasonStatus`, `SyncStatus`, `MonetizationType`, `AvailabilityScope`, `ReviewStatus`, `WatchlistState`, `PrefType`), `AdapterResult<T>`, `ScoreResult`, `MetadataAdapter`, `AvailabilityAdapter`, `SourceAdapter`, and `SqlExecutor` (`query`/`run`/`batch`).

#### 4. `src/db/repository.ts` (Create)

*   **Type / Scope:** D1 repository layer.
*   **Proposed Changes:** All SQL queries live here, accepting a `SqlExecutor` wrapper around `D1Database` (for easy unit testing with local SQLite/Miniflare). Implement CRUD and idempotent upserts for `titles`, `seasons`, `season_parts`, `providers`, `availability` (with `miss_count` and circuit-breaker batch update), `sources`, `source_mentions`, `watchlist_items`, and `taste_preferences`.

*   **Phase 1 Checkpoint:** `npm run db:migrate:local && npm run build && npm run lint` passes with zero errors.

### Phase 2: Adapters, Scoring, Grouping & Core Unit Tests

#### 5. `src/adapters/tmdb.ts` (Create)

*   **Type / Scope:** `MetadataAdapter` + `AvailabilityAdapter` (`TMDB_READ_TOKEN` Bearer auth).
*   **Proposed Changes:** Implement `searchTitles`, `fetchSeriesWithSeasons` (skipping `season_number = 0`), `fetchMovie`, and `fetchUsAvailability` (mapping `flatrate` via `ADD_ON_PROVIDER_IDS` → `subscription_base` / `add_on_channel`, `free`/`ads` → `free_with_ads`, `rent`/`buy` → `rent_buy_excluded`, with `series_fallback` when season-level providers are missing). Return `AdapterResult<T>` distinguishing `ok`, `ok_empty`, `rate_limited`, `transient_error`, and `schema_error`.

#### 6. `src/adapters/tvmaze.ts` (Create)

*   **Type / Scope:** TV air-date supplement (`fetchEpisodeSchedule(imdbId, tvdbId)`).
*   **Proposed Changes:** Lookup via `/lookup/shows?imdb=` then `?thetvdb=`; fetch `/shows/{id}/episodes`; normalize `airdate` (or UTC `airstamp` converted to `America/New_York`). Return `AdapterResult<EpisodeSchedule[]>`.

#### 7. `src/adapters/rss.ts` (Create)

*   **Type / Scope:** `SourceAdapter` with SSRF/XXE/HTML guards.
*   **Proposed Changes:** Implement `validateFeedUrl`, `fetchAndParseFeed` (`fast-xml-parser`, entity expansion off, `5s` timeout, `1 MB` cap, `ETag`/`304`), HTML stripping, `240`-char truncation, `http:`/`https:` link check, and quoted/capitalized candidate title extractor.

#### 8. `src/scoring/engine.ts` (Create)

*   **Type / Scope:** Deterministic 0–100 recommendation scorer.
*   **Proposed Changes:** Implement the exact formula in `Deterministic Scoring Formula` (`model_version = 'v1-det'`), returning `{ score, reasons[], modelVersion }`.

#### 9. `src/domain/grouping.ts` (Create)

*   **Type / Scope:** Pure grouping, filtering, and sorting logic.
*   **Proposed Changes:** Implement `groupByService` (resolving `canonical_brand_id`, filtering `includeAddons` / `includeRentBuy`), `groupByEndDate` (5 rolling buckets, split-season labels), and `sortItems` (`score`, `end_date` with `NULL` last, `service`).

#### 10. `src/domain/dates.ts` (Create)

*   **Type / Scope:** Pure season selection & `date_confidence` state machine.
*   **Proposed Changes:** Implement `selectLatestSeason` (excluding season `0`), `deriveSeasonConfidence` (5 deterministic rules), and `computeNextCheckAt` (volatility-based intervals).

#### 11. `tests/scoring.test.ts`, `tests/grouping.test.ts`, `tests/dates.test.ts`, `tests/adapters.test.ts`, `tests/fixtures/` (Create)

*   **Type / Scope:** Unit tests with JSON/XML fixtures (zero live network calls).
*   **Proposed Changes:** Cover deterministic score clamping & reasons, rolling date buckets & split-season `Part 1 ready / Part 2 TBD`, `add_on_channel` & `rent_buy_excluded` filtering, TMDB `results.US` mapping & season `0` skip, TVmaze null-ID/null-`airdate` handling, RSS Atom vs. RSS parsing, XXE/malformed XML, HTML stripping, and SSRF URL rejection.

*   **Phase 2 Checkpoint:** `npm test && npm run build` passes with zero errors.

### Phase 3: Refresh Jobs, Auth Middleware, API Routes & Worker Entrypoint

#### 12. `src/jobs/refresh.ts` (Create)

*   **Type / Scope:** Bounded scheduled batch jobs.
*   **Proposed Changes:** Implement `pollSourcesBatch(limit = 3)` (respecting `next_check_at`, `ETag`, exponential backoff, max 3 TMDB lookups per feed item, writing `pending` rows into `source_mentions`) and `refreshSeasonsBatch(limit = 8)` (updating `last_checked_at`/`last_changed_at`, incrementing `miss_count` only on `ok_empty`, removing at `3`, enforcing 50% batch anomaly circuit breaker).

#### 13. `src/api/auth.ts` (Create)

*   **Type / Scope:** Single-user authentication middleware.
*   **Proposed Changes:** Verify `Cf-Access-Jwt-Assertion` JWT against `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD` (or allow local dev bypass only when `ALLOW_LOCAL_DEV_AUTH === 'true'`). Export `requireCronOrUser` for `POST /api/admin/refresh` checking `X-Cron-Secret`.

#### 14. `src/api/routes.ts` (Create)

*   **Type / Scope:** Hono API router.
*   **Proposed Changes:** Implement all endpoints in `API Surface` with request validation and consistent JSON error envelopes (`{ error, code }`).

#### 15. `src/index.ts` (Create)

*   **Type / Scope:** Cloudflare Worker entrypoint.
*   **Proposed Changes:** Export `{ fetch, scheduled }`, mounting `src/api/routes.ts` under `/api/*` and `/health`, delegating other GETs to Cloudflare static assets, and invoking `pollSourcesBatch(3)` + `refreshSeasonsBatch(8)` in `scheduled`.

#### 16. `tests/refresh.test.ts`, `tests/api.test.ts`, `tests/repository.test.ts` (Create)

*   **Type / Scope:** Integration tests against in-memory SQLite (`better-sqlite3` or D1 local test helper).
*   **Proposed Changes:** Verify migration DDL, `COALESCE` availability uniqueness, `miss_count` debouncing vs. `transient_error`, 50% circuit breaker, mid-season finale shift preserving user notes/ratings, RSS deduplication, `401` on unauthenticated `/api/*` calls, and `POST /api/inbox/:id/decision` creating a queued watchlist item.

*   **Phase 3 Checkpoint:** `npm test && npm run lint && npm run build` passes.

### Phase 4: Web UI & Documentation

#### 17. `index.html`, `src/ui/main.tsx`, `src/ui/App.tsx`, `src/ui/styles.css` (Create)

*   **Type / Scope:** React + Vite app shell.
*   **Proposed Changes:** Minimal navigation across Watchlist, Inbox, and Settings, plus Quick Add button and required TMDB + JustWatch attribution footer.

#### 18. `src/ui/WatchlistView.tsx`, `src/ui/InboxView.tsx`, `src/ui/QuickAddModal.tsx`, `src/ui/SettingsView.tsx` (Create)

*   **Type / Scope:** Core UI screens.
*   **Proposed Changes:**
    *   `WatchlistView.tsx`: group toggle (`service` / `end_date`), sort selector (`score` / `end_date` / `service`), `includeAddons` toggle, `date_confidence` / `series_fallback` / `last_checked_at` badges, inline state/rating/override editing.
    *   `InboxView.tsx`: `pending` source mentions with short attribution snippet, outbound link, score breakdown, `Approve` / `Dismiss`.
    *   `QuickAddModal.tsx`: search TMDB, preview resolved US service + finale date, save.
    *   `SettingsView.tsx`: manage `seed_title` (reusing `/api/titles/search`), `genre_like` / `genre_avoid`, and `sources` (shows clear empty state until user seeds feeds).

#### 19. `README.md` (Modify)

*   **Type / Scope:** Project documentation.
*   **Proposed Changes:** Document local setup, `db:migrate:local` / `db:migrate:remote`, required secrets (`TMDB_READ_TOKEN`, `CRON_SECRET`, `CF_ACCESS_AUD`, `CF_ACCESS_TEAM_DOMAIN`), TMDB + JustWatch attribution, how to add initial RSS feeds in Settings, and link to `./docs/designs/curtaincall.md`.

### Verification Plan

*   **Compilation / Build:** `npm run build` (strict TypeScript typecheck + Vite UI bundle + Wrangler dry-run Worker bundle).
*   **Unit & Integration Tests:** `npm test` (Vitest; zero live network calls in CI).
*   **Static Analysis & Linting:** `npm run lint` (ESLint).
*   **Manual Smoke Check (Post-Deploy):**
    1. Verify unauthenticated `GET /api/watchlist` returns `401` and `GET /health` returns `200`.
    2. Quick-add one ongoing weekly series, one complete series, one split-season series, and one movie; verify US service tier badge, `availability_scope`, `date_confidence`, and `last_checked_at`.
    3. Seed one real RSS feed in `SettingsView`, invoke `POST /api/admin/refresh` with `X-Cron-Secret`, and confirm candidate appears in `InboxView` with sanitized snippet and outbound link; approve and dismiss cleanly.
    4. Toggle `groupBy=service`, `groupBy=end_date`, `includeAddons`, and sort across `score`, `end_date`, and `service`.

--------------------------------------------------------------------------------

*Drafted with EGM*
