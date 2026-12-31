# CurtainCall — TV & Movie Watchlist with Service & Finale-Date Grouping

*   **Author:** Joshua Hoover
*   **Status:** Implemented (updated 2026-12-30)
*   **Date:** 2026-12-26

--------------------------------------------------------------------------------

## Overview

CurtainCall is a multi-user web application for viewers in the United States. It replaces a manually maintained watchlist of TV series and movies heard about through podcasts, articles, and word of mouth. CurtainCall automatically resolves US streaming availability and latest-season completion dates (the date all episodes are available to stream, stored as `finale_date`), and polls shared RSS/Atom/web-page sources into each user's review inbox. Each title receives a deterministic 0–100 score with plain-English reasons, and the watchlist can be grouped and sorted by custom drag-and-drop order, US streaming service, season completion date, or score.

The app also supports separate **Watchlist** (`queued`, `watching`) and **Watched** (`completed`) views, half-star ratings (`0.5`–`5.0`), preferred streaming providers, persisted view preferences, unguessable read-only public share links (`/share/:token`), and Tier 1 PWA installation with offline awareness.

V1 targets personal/non-commercial use under TMDB's free API terms; commercial release is out of scope.

## The Problem

Maintaining a long watchlist across fragmented US streaming services requires manual upkeep:

*   A viewer hears about shows through podcasts, reviews, articles, and word of mouth and records them in a private list.
*   To avoid paying for an active service before a season is finished—or losing track of what is on which service—the viewer manually looks up and updates each series' **US streaming service** and **season completion date**.
*   Existing TV and movie apps do not fit this workflow:
    *   **Social-first trackers (e.g., Letterboxd):** Optimize for feeds, followers, and public reviews rather than private season-completion planning.
    *   **History-first trackers (e.g., Trakt):** Optimize for logging watched episodes rather than source-backed discovery and binge-ready grouping.
    *   **Availability aggregators (e.g., JustWatch, Reelgood):** Answer "where does this stream today?" but do not organize a personal queue around season completion dates, podcast/critic attribution, or transparent fit scores.
*   Manual dates drift whenever a show splits a season into two parts, takes a hiatus, adds episodes, or changes streaming services.

## Goals

*   **Automate routine metadata lookups for saved titles:** Given a series or movie added to the watchlist, resolve its current US streaming service (`region='US'`), tier classification (base subscription, add-on channel, or free with ads), and season completion date (`finale_date`), with manual provider override support when upstream feeds misclassify a tier.
*   **Make date uncertainty explicit:** Label every season completion date with its canonical `date_confidence` state (`confirmed`, `estimated`, `all_at_once_drop`, `hiatus_tbd`, or `split_part_pending`) and a `last_checked_at` timestamp.
*   **Support binge-ready grouping and sorting:** Let the user **group** their watchlist by US streaming service, rolling season completion-date bucket, or ungrouped list (`none`), and **sort** by custom drag-and-drop order, recommendation score, season completion date, or service, with preferences persisted per user.
*   **Source-backed discovery via shared ingestion + per-user inbox:** Poll shared RSS/Atom/web-page sources (podcasts, critic reviews, newsletters, web pages) once into `source_mentions`, surfaced in each subscribed user's review inbox (`pending`) with short attribution snippets (`<= 240` chars) and outbound links—never copying full articles or transcripts.
*   **Transparent deterministic fit scoring:** Compute a reproducible 0–100 recommendation score from explicit weights and display how each factor affected the score.
*   **Multi-user isolation with low overhead:** Per-user watchlists, ratings, preferences, share links, source subscriptions, and inbox decisions, with optional read-only sharing and no social feeds or required episode-by-episode logging.
*   **Replaceable data-provider boundary:** Keep metadata, US availability, and RSS/source ingestion behind TypeScript adapter interfaces so personal-tier APIs can be replaced by commercially licensed feeds if commercial licensing is later required.

## Non-Goals

*   **Automated subscription rotation schedules:** CurtainCall will not generate "subscribe to Service A in January, Service B in February" plans.
*   **Weekly viewing-hour capacity math:** No hour-budget estimation or bin-packing optimization.
*   **Direct subscription billing or cancellation management:** CurtainCall will not store payment credentials, track invoices, or cancel services on the user's behalf.
*   **Social networking features:** No followers, public profiles, friend feeds, or community comment threads. (Read-only `/share/:token` links are supported.)
*   **Household or multi-profile optimization:** Each user account has its own independent watchlist and taste profile.
*   **Non-US streaming catalogs:** `region='US'` availability only (TMDB does not distinguish contiguous US from Alaska, Hawaii, or US territories).
*   **Live sports and live news scheduling.**
*   **Full-text redistribution of reviews or transcripts:** Link out to original reviews/episodes with brief attribution only.
*   **LLM scoring or disambiguation in V1:** Deferred (see Alternative G) because deterministic matching plus a human-reviewed inbox avoids token cost, prompt-injection surface, and schema drift.
*   **Second metadata provider (TVmaze) in V1:** Deferred (see Alternative J); TMDB's season endpoint already supplies per-episode `air_date` values, and `MetadataAdapter` keeps a second provider easy to add if gaps appear in practice.

## Decisions Made

*   **Intake scope (Hybrid V1):** Manual quick-add plus curated RSS/Atom/web-page polling into a human-reviewed per-user inbox (`pending` → `approved` / `dismissed`).
*   **Shared ingestion & default sources:** `migrations/0003_seed_default_sources.sql` seeds 9 default sources (podcasts, newsletter, critic RSS, and `web_page` entries). `sources` and `source_mentions` are shared across users; per-user customizations live in `user_sources` (name, `trust_weight`, `enabled`) and `user_mention_decisions` (`approved` / `dismissed`).
*   **Scoring model (Deterministic V1):** Weighted 0–100 formula using canonical TMDB genre overlap, watchlist ratings (`>= 4`), explicit genre likes/avoids, dismissals, configured source `trust_weight`, and TMDB baseline rating. Computed on read with zero external calls.
*   **Split-season & `TBD` bucketing:** Split seasons are derived directly from TMDB episode air-date patterns and stored on `seasons` (`date_confidence = 'split_part_pending'`, `part_summary`); rolling completion-date buckets (`<= 30d`, `31–90d`, `90+d`) prevent boundary gaps between fixed calendar periods.
*   **Hosting & test stack:** **Cloudflare Workers + D1 (SQLite) + Cron Triggers (`0 */2 * * *`) + Static Assets + Email Sending (`SendEmail`)**, using **Hono** for HTTP routing, **React 19 + Vite (TypeScript)** for the UI, **`fast-xml-parser`** for RSS/Atom parsing, **`jose`** for RS256 Cloudflare Access JWT verification, **Pulumi TypeScript** (`infra/`) for Cloudflare IaC, **Vitest + `@cloudflare/vitest-pool-workers`** for Miniflare D1 integration and performance tests, and **Playwright** for desktop/mobile E2E tests.
*   **Auth:** Multi-user app-level authentication backed by **HttpOnly session cookies** (`curtaincall_session`, SHA-256 hashed tokens in D1 `sessions`, 30-day TTL). Primary sign-in/sign-up uses **passwordless 6-digit email OTP codes** delivered via Cloudflare Email Sending (`POST /api/auth/otp/request` and `POST /api/auth/otp/verify`, hashed in `email_otp_codes`). Optional **password sign-in** (`PBKDF2-SHA256`, 100k iterations) is supported for existing accounts that set a password via `POST /api/auth/password`; `POST /api/auth/signup` is retired (`410`). **Cloudflare Access** (`Cf-Access-Jwt-Assertion` verified via `jose` against Access JWKS) is scoped to `/api/auth/access-login` so site admins/owner (`OWNER_EMAIL`) can sign in via One-time PIN to claim or recover their account. Local dev bypass (`ALLOW_LOCAL_DEV_AUTH=true` in `.dev.vars`, optional `X-Dev-User-Email` header) is restricted strictly to `localhost` / `127.0.0.1`. Cloudflare Cron invokes `scheduled()` directly with no HTTP secret needed.

## Open Questions

None.

## Critical User Journeys (CUJs)

### CUJ 1: Add a Title Heard About Elsewhere and See When It's Ready

*   **Given:** The user hears about a new TV series or movie on a podcast and opens CurtainCall.
*   **When:** The user searches in `QuickAddModal`, previews the resolved US service and season completion date via `GET /api/titles/:mediaType/:tmdbId/preview`, and saves it to the watchlist.
*   **Then:** CurtainCall persists the title, its US streaming availability (`region='US'`, distinguishing `subscription_base`, `add_on_channel`, `free_with_ads`, or `rent_buy_excluded`), the latest non-special season's run dates and season completion date (`finale_date`) with its `date_confidence` label and `last_checked_at` timestamp, plus its initial 0–100 score and `reasons[]`.

### CUJ 2: Group and Sort the Watchlist to Decide What to Watch or Subscribe To

*   **Given:** The user has a watchlist of 20+ saved series and movies spanning multiple US streaming services, some complete and some airing weekly or split into parts.
*   **When:** The user switches between grouping by **US streaming service** and grouping by **season completion date**, and sorts by **recommendation score**, **season completion date**, or **service**.
*   **Then:** Titles regroup in the UI showing service tier (`subscription_base`, `add_on_channel`, `free_with_ads`), season completion status, and fit score. Split seasons whose first block is complete while later episodes are undated or separated by a hiatus stay in `Hiatus / Split / TBD` with a `part_summary` label (e.g., `Part 1 ready / Part 2 TBD`).

### CUJ 3: Review Candidates from Configured Sources (Inbox)

*   **Given:** The user has configured seed titles/genres and one or more RSS/Atom sources in `SettingsView`.
*   **When:** The scheduled RSS poller finds candidate title mentions in feed items and the user opens `InboxView`.
*   **Then:** `InboxView` displays each `pending` mention with its US streaming service, season completion date, recommendation score, short attribution snippet, outbound link to the original item, and `Approve` (adds to watchlist) / `Dismiss` (records negative preference) actions.

### CUJ 4: Handle Mid-Season Date Shifts and Service Changes

*   **Given:** A saved series (or movie) is on the watchlist on Service A, and upstream metadata later moves its season completion date or switches availability to Service B.
*   **When:** The scheduled media refresh runs.
*   **Then:** CurtainCall updates the season/title record, updates `last_changed_at` and `last_checked_at`, marks Service B active (`miss_count = 0`), increments `miss_count` on Service A (removing it after 3 consecutive misses), and moves the title into the updated group without deleting user state, rating, or notes.

## Technical Plan (Architecture)

### System Architecture

```text
+-------------------------------------------------------------------+
|         React 19 + Vite SPA + PWA (Cloudflare Static Assets)      |
|  - AuthView (Email OTP, optional password, owner Access login)    |
|  - WatchlistView & WatchedView (Group: none|service|end_date;     |
|    Sort: custom|score|end_date|service; drag-and-drop order)      |
|  - InboxView (Per-user source suggestions: Approve / Dismiss)     |
|  - QuickAddModal (search -> preview US service & date -> save)    |
|  - SettingsView (profile, password, seeds, providers, sources,    |
|    public share link)                                             |
|  - SharedWatchlistView (/share/:token, read-only)                 |
+-------------------------------+-----------------------------------+
                                | HTTPS (HttpOnly session cookie;
                                |        Access JWT on access-login)
                                v
+-------------------------------------------------------------------+
|              Cloudflare Worker (src/index.ts, Hono)               |
|  fetch(): API Routes + Static Assets  |  scheduled(): Cron Jobs   |
|  - Request-scoped D1 telemetry (instrumented-db.ts)               |
|  - Cloudflare Email Sending (EMAIL binding for 6-digit OTPs)      |
+-------+-------------------------+-------------------------+-------+
        |                         |                         |
        v                         v                         v
+---------------+   +---------------------------+   +---------------+
| D1 Database   |   | Deterministic Scorer      |   | Bounded Batch |
| (SQLite DDL)  |   | & Grouping Engine         |   | Refresh Jobs  |
| - users       |   | - 0..100 weighted score   |   | - cron */2h   |
| - sessions    |   | - rolling date buckets    |   | - prune OTPs  |
| - email_otp.. |   | - provider tier filtering |   |   & sessions  |
| - titles      |   | - global custom ordering  |   | - RSS/web +   |
| - seasons     |   +-------------+-------------+   |   TMDB sync   |
| - providers   |                 |                 | - 60-subreq   |
| - availability|                 v                 |   budget cap  |
| - sources     |   +---------------------------------------+-------+
| - user_sources|   |            External Adapter Layer             |
| - mentions    |   |  tmdb.ts (metadata, episodes, US providers)   |
| - user_decis..|   |  rss.ts (RSS/Atom/web parser w/ SSRF guards)  |
| - watchlist.. |   |  email.ts (Cloudflare SendEmail OTP sender)   |
| - taste_prefs |   +-----------------------------------------------+
+---------------+
```

### Upstream API Constraints & Fallbacks

*   **TMDB `v3` Bearer Auth (`Authorization: Bearer <TMDB_READ_TOKEN>`):**
    *   Search: `GET /3/search/multi` (filtered to `tv` and `movie`).
    *   TV details & series-level providers: `GET /3/tv/{id}?append_to_response=watch/providers`.
    *   Season episodes & season-level providers: `GET /3/tv/{id}/season/{season_number}?append_to_response=watch/providers`. Always skip `season_number = 0` (Specials).
    *   Movie details & providers: `GET /3/movie/{id}?append_to_response=watch/providers`.
    *   **Attribution:** Required TMDB and **JustWatch** attribution displayed in the app footer and `README.md` (TMDB watch providers are powered by JustWatch).
*   **TMDB Watch Providers Limitations (`results.US`):**
    *   TMDB returns only `flatrate`, `free`, `ads`, `rent`, and `buy`. It provides no `add_on_channel` flag and no `valid_from`/`valid_until` dates.
    *   Prefer season-level `results.US` (`availability_scope = 'season'`) when non-empty; fall back to series-level `results.US` (`availability_scope = 'series_fallback'`) when season-level providers are absent. Movies use `availability_scope = 'movie'`.
    *   **Single source of truth for add-on classification:** `providers.is_addon` in D1. When mapping TMDB `flatrate`, look up the provider in `providers` by `tmdb_provider_id`: if `is_addon = 1`, classify as `add_on_channel`, else `subscription_base`. For unseeded TMDB providers encountered at runtime, upsert into `providers` with deterministic ID `tmdb:${tmdb_provider_id}`, setting `is_addon = 1` if `provider_name` matches `/(Amazon|Apple TV|Roku) Channel$/i`, else `0`. Map `free` and `ads` → `free_with_ads`; map `rent` and `buy` → `rent_buy_excluded`. Users can set `watchlist_items.provider_override_id` to correct any upstream misclassification.

### Latest-Season Selection, Split Seasons & `date_confidence` Rules

All calendar comparisons use `today` formatted as `YYYY-MM-DD` in `America/New_York` (consistent US broadcast timezone, avoiding UTC next-day rollover during US evening premieres).

*   **"Latest season" selection:** Exclude `season_number = 0`. Pick the highest `season_number` that has at least one episode with `air_date <= today + 180 days` (otherwise the highest announced season). When a newer season is announced for a show already on the watchlist, keep the existing `watchlist_items` row intact and insert the new `seasons` row.
*   **Movies:** Stored in `titles` with `media_type = 'movie'`, `release_date`, `sync_status`, `last_checked_at`, `last_changed_at`, and `next_check_at`. In `availability`, `watchlist_items`, and `source_mentions`, `season_id` is nullable and `title_id` is always `NOT NULL`.
*   **Split-season detection (from flat TMDB episode array, sorted by `episode_number`):**
    *   A season is flagged as split when either: (a) at least one aired episode (`air_date <= today`) is followed by an episode with `air_date IS NULL` (label: `Part 1 ready / Part 2 TBD`), OR (b) two consecutive dated episodes have an inter-episode gap `>= 28` days and the earlier block has `max(air_date) <= today` while the later block has `max(air_date) > today` or undated episodes (label: `Part 1 ready / Part 2 ends YYYY-MM-DD` or `Part 1 ready / Part 2 TBD`).
*   **Deterministic `date_confidence` derivation (mutually exclusive, evaluated in order):**
    1.  If split-season condition holds → `date_confidence = 'split_part_pending'`, `part_summary = <label>`, `finale_date = latest dated episode or NULL`, `status = (any later episode has air_date > today) ? 'airing' : 'hiatus'`.
    2.  Else if `episode_count >= 2`, all `episode_count` episodes have non-null `air_date`, `max(air_date) - min(air_date) <= 1` day, and `max(air_date) <= today` → `date_confidence = 'all_at_once_drop'`, `finale_date = max(air_date)`, `status = 'complete'`.
    3.  Else if `episode_count >= 1` and all `episode_count` episodes have non-null `air_date` → `date_confidence = 'confirmed'`, `finale_date = max(air_date)`, `status = finale_date <= today ? 'complete' : (min(air_date) <= today ? 'airing' : 'upcoming')`.
    4.  Else if `episode_count > dated_episodes.length` and `dated_episodes.length >= 1`: compute `cadence_days` as the median gap between consecutive dated episodes (default `7` days when `dated_episodes.length === 1`), extrapolate `finale_date = last_dated_air_date + cadence_days * (episode_count - dated_episodes.length)` → `date_confidence = 'estimated'`, `status = min(air_date) <= today ? 'airing' : 'upcoming'`.
    5.  Else → `date_confidence = 'hiatus_tbd'`, `finale_date = NULL`, `status = (premiere_date && premiere_date <= today) ? 'hiatus' : 'upcoming'`.

### Refresh, Error Separation & Subrequest Budget

*   **Adapter Result Envelope:** `AvailabilityAdapter` and `MetadataAdapter` return `{ status: 'ok', data } | { status: 'ok_empty' } | { status: 'transient_error' | 'rate_limited' | 'schema_error', error }`.
*   **Availability Sync & Debouncing (`MISS_REMOVAL_THRESHOLD = 3`):**
    *   On `status: 'ok'`: upsert returned providers with `sync_status = 'ok'` and `miss_count = 0`; for any previously active provider row for that `(title_id, season_id)` **omitted** from the returned list, increment `miss_count` and mark `sync_status = 'removed'` once `miss_count >= 3` (ensuring service switches from Service A to Service B clear Service A cleanly).
    *   On `status: 'ok_empty'`: increment `miss_count` on all active rows for that `(title_id, season_id)`, marking `sync_status = 'removed'` once `miss_count >= 3`.
    *   On `transient_error`, `rate_limited`, or `schema_error`: mark `sync_status = 'stale'` without incrementing `miss_count`.
*   **Volatility-Based Scheduling (`next_check_at`):**
    *   Series `airing` or `finale_date` within 14 days: re-check every **24 hours**.
    *   Series `hiatus_tbd` / `split_part_pending` / `upcoming`: re-check every **72 hours**.
    *   Series `complete` or saved movies: re-check every **7 days** (for service changes).
    *   Failing RSS feeds: exponential backoff (6h → 24h → 72h).
*   **Hard Subrequest Budget (`MAX_SUBREQUESTS_PER_RUN = 60`):**
    *   A shared per-invocation `SubrequestBudget(60)` counter wraps every outbound `fetch()` inside `scheduled()` and `POST /api/admin/refresh`, enforcing a strict per-run cap.
    *   Each scheduled run first prunes expired `sessions` and `email_otp_codes` rows in D1.
    *   `refreshMediaBatch(limit = 15)` refreshes up to 15 due seasons/movies (`<= 2` TMDB calls per series, `1` per movie).
    *   `pollSourcesBatch(limit = 6, maxItemsPerFeed = 10, maxTmdbLookups = 10)` fetches up to 6 due sources and spends at most `10` live TMDB lookup pairs while staying inside the shared budget.
    *   Runs on Cron schedule `0 */2 * * *` (12 runs/day).

### Grouping, Visibility & Sorting Rules

*   **Group by US Streaming Service (`groupByService`):**
    *   If `watchlist_items.provider_override_id` is set, use that single provider exclusively and bypass `includeAddons` / `includeRentBuy` filters.
    *   Otherwise filter `availability` to `region = 'US'`, `sync_status != 'removed'`, and allowed `monetization_type`: `subscription_base` and `free_with_ads` by default; include `add_on_channel` when `includeAddons=true` (rendered with add-on badge); include `rent_buy_excluded` when `includeRentBuy=true` (default `false`).
    *   Titles streaming on multiple qualifying services appear in **each** matching service group.
    *   Titles with zero qualifying US providers appear under **`Unavailable / Not Streaming`** (never silently omitted).
*   **Group by Season Completion Date (`groupByEndDate`, mutually exclusive ordered rules using `America/New_York` `today`):**
    1.  Movies (`media_type = 'movie'`): if at least one qualifying US provider exists → `Ready Now (Complete)`; else → `Hiatus / Split / TBD`.
    2.  Series with `date_confidence IN ('hiatus_tbd', 'split_part_pending')` or `finale_date IS NULL` → `Hiatus / Split / TBD`.
    3.  Series with `status = 'complete'` or `finale_date <= today` → `Ready Now (Complete)`.
    4.  Series with `finale_date <= today + 30 days` → `Finishes Within 30 Days`.
    5.  Series with `finale_date <= today + 90 days` → `Finishes in 31–90 Days`.
    6.  Series with `finale_date > today + 90 days` → `Later (90+ Days)`.
*   **Sort Keys (within or across groups):**
    *   `custom`: persisted global user order from `watchlist_order.position ASC` (tie-breaker: `added_at DESC`).
    *   `score`: `DESC` (tie-breaker: `title.name ASC`).
    *   `end_date`: `finale_date ASC` (`NULL` last, tie-breaker: `score DESC`).
    *   `service`: alphabetically first qualifying `canonical_name ASC` (`Unavailable / Not Streaming` last).
*   **Views & Grouping:** In addition to `service` and `end_date`, `groupBy=none` renders a flat ungrouped list. **Watchlist** shows active items (`queued`, `watching`), while **Watched** shows `completed` items; `dropped` and `dismissed` items are hidden unless explicitly included.

### Deterministic Scoring Formula (`src/scoring/engine.ts`, `model_version = 'v1-det'`)

Every title receives a clamped integer score in `[0, 100]` computed on read from D1 rows (zero external calls):

*   **Base neutral score:** `50`.
*   **Positive genre overlap (max `+25`):** Build `positiveGenres` as the union of canonical TMDB genre names from `taste_preferences(pref_type = 'genre_like')`, genres of `titles` referenced by `taste_preferences(pref_type = 'seed_title')`, and genres of `watchlist_items` with `user_rating >= 4`. Add `round(25 * (matched_genres / max(1, title_genres.length)))`.
*   **Negative genre penalty (max `-20`):** Subtract `5` for each title genre matching an explicit `taste_preferences(pref_type = 'genre_avoid')` row, plus `5` for each title genre appearing in `>= 2` dismissed items (`watchlist_items.state = 'dismissed'` or `source_mentions.review_status = 'dismissed'`). Clamp total penalty to `[-20, 0]`.
*   **TMDB baseline rating (`-10` to `+15`):** Applied only when `vote_count >= 50`: `clamp(round(((vote_average - 6.0) / 3.0) * 15), -10, 15)`. (`0` if `vote_count < 50` or null.)
*   **Configured source `trust_weight` bonus (`0` to `+20`):** Maximum `sources.trust_weight` across enabled sources (`enabled = 1`) that have a `source_mentions` row for that title with `review_status IN ('pending', 'approved')`.
*   **`reasons[]`:** Array of `{ factor: string, delta: number, detail: string }` rendered in the UI so the user sees how each factor affected the score.

### RSS / Atom Extraction & Security Guards (`src/adapters/rss.ts`)

*   **Workers-compatible SSRF protection:** `validateFeedUrl` runs on `POST /api/sources` and on every fetch/redirect hop:
    *   Allows `https:` only on default port `443`.
    *   Rejects `localhost`, `.local`, `.internal`, and IPv4/IPv6 literals (including `0.0.0.0/8`, `10.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, `fe80::/10`, `fc00::/7`, and IPv4-mapped `::ffff:0:0/96`). Because Cloudflare Workers does not expose `node:dns`, DNS-resolved private IP egress relies on Cloudflare Workers' built-in egress isolation.
    *   Uses `fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) })`, re-validating `Location` headers across at most `3` redirect hops.
    *   Enforces the `1 MB` (`1_048_576` bytes) cap by stream-reading `response.body.getReader()` and aborting as soon as cumulative bytes exceed the cap.
*   **Safe XML parsing:** Reject raw payloads containing `<!DOCTYPE` or `<!ENTITY` (case-insensitive) prior to parsing; then parse with `fast-xml-parser` (`processEntities: true` so standard entities like `&amp;`, `&quot;`, and `&#39;` decode properly). Supports RSS (`<item>`, `<guid>`, `<link>`, `<title>`, `<description>`, `<content:encoded>`, `<itunes:summary>`, `<pubDate>`) and Atom (`<entry>`, `<id>`, `<link href>`, `<title>`, `<summary>`, `<content>`, `<updated>`), plus `If-None-Match` (`ETag`) / `304 Not Modified`.
*   **Sanitization:** Strips all HTML tags, truncates `short_attribution` to `240` characters, and accepts only `http:` / `https:` for `item_url`.
*   **Candidate title matching (deterministic V1):** Extracts quoted phrases (single/double/smart quotes) from item title + snippet; normalizes case/punctuation and checks existing `titles.name` in D1 first. If unmatched and `SubrequestBudget` + `maxTmdbLookups` permit, queries TMDB `/3/search/multi` and accepts exact normalized title matches (hydrating details + US availability + episodes immediately so `InboxView` renders complete metadata). Unmatched or ambiguous mentions are skipped without creating inbox entries. Mentions deduplicate on `UNIQUE (source_id, item_guid, title_id)`.

### Logical & Physical Schema (`migrations/0001_*.sql`–`0014_*.sql`, D1/SQLite)

Scores are computed on read from current database rows rather than persisted in a snapshot table.

**Schema evolution after `0001_initial_schema.sql`:**
*   `0002_add_web_page_source_type.sql` — adds `'web_page'` to `sources.source_type`.
*   `0003_seed_default_sources.sql` — seeds 9 default sources (podcasts, newsletter, critic RSS, web pages).
*   `0004_add_poster_path.sql` — adds `titles.poster_path` for thumbnails.
*   `0005_add_provider_logo_path.sql` — adds `providers.logo_path` for service icons.
*   `0006_add_watchlist_group_order.sql` / `0008_add_watchlist_global_order.sql` — introduces global custom drag-and-drop order (`watchlist_order`, replacing per-group order).
*   `0007_add_preferred_providers.sql` — adds `preferred_providers` for auto-selecting streaming services.
*   `0009_add_watchlist_view_preferences.sql` — adds `watchlist_view_preferences`.
*   `0010_allow_half_star_ratings.sql` — changes `watchlist_items.user_rating` to `REAL` (`0.5`–`5.0` in `0.5` steps) while preserving `watchlist_order`.
*   `0011_add_watchlist_share.sql` — adds `watchlist_shares` with unique unguessable share tokens.
*   `0012_optimize_d1_indexes.sql` — drops low-selectivity `idx_availability_region_provider` and adds composite indexes on `availability`, `source_mentions`, and `watchlist_items`.
*   `0013_multi_user_auth.sql` — adds `users` and `sessions`, scopes user-owned tables (`watchlist_items`, `watchlist_order`, `watchlist_view_preferences`, `watchlist_shares`, `preferred_providers`, `taste_preferences`) by `user_id` (backfilling existing rows to `owner-legacy`), keeps `sources`/`source_mentions` as shared ingestion tables, and adds `user_sources` and `user_mention_decisions`.
*   `0014_email_otp_codes.sql` — adds `email_otp_codes` (storing SHA-256 hashes salted with normalized email, never plaintext codes).

Baseline DDL (`migrations/0001_initial_schema.sql`):

```sql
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
```

Seeded `providers` rows in `0001_initial_schema.sql`:
*   Base SVOD (`is_addon = 0`): `netflix` (`8`), `prime_video` (`9`), `hulu` (`15`), `disney_plus` (`337`), `apple_tv_plus` (`350`), `peacock` (`386`), `paramount_plus` (`531`), `max` (`1899`).
*   Free/FAST (`is_addon = 0`): `tubi` (`73`), `kanopy` (`191`), `pluto_tv` (`300`).
*   Common Add-on Channels (`is_addon = 1`): `amc_plus_amazon` (`528`), `paramount_plus_amazon` (`582`), `mgm_plus_amazon` (`583`), `starz_amazon` (`1794`), `max_amazon` (`1825`), `apple_tv_plus_amazon` (`2243`).

### API Surface

Protected endpoints require an authenticated session (`401` on missing/expired session cookie, optional Cloudflare Access JWT assertion, or local-only dev bypass). Public endpoints are `GET /health`, `GET /api/auth/me`, `GET /api/auth/access-login` (protected at the edge by Cloudflare Access), `POST /api/auth/otp/request`, `POST /api/auth/otp/verify`, `POST /api/auth/signup` (retired `410`), `POST /api/auth/login`, `POST /api/auth/logout`, and `GET /api/shared/watchlist/:token`. All error responses use `{ error: string, code: 'UNAUTHORIZED' | 'FORBIDDEN' | 'VALIDATION_ERROR' | 'NOT_FOUND' | 'CONFLICT' | 'UPSTREAM_ERROR' | 'INTERNAL_ERROR' }`. Mutating requests enforce same-origin `Origin` header validation and `Content-Type: application/json` when a body is present.

**Health & Auth**
*   `GET /health` — returns `200 { ok: true }`.
*   `GET /api/auth/me` — returns `200 { user: AuthUser | null, accessLoginEnabled: boolean }` without emitting `401`.
*   `GET /api/auth/access-login` — verifies Cloudflare Access JWT (`Cf-Access-Jwt-Assertion` or `CF_Authorization` cookie), restricts access to `OWNER_EMAIL` or existing `admin` users, issues a `curtaincall_session` cookie, and redirects to `/` (or `/?tab=settings` if no password is set).
*   `POST /api/auth/otp/request` — sends a 6-digit passwordless sign-in/sign-up code via Cloudflare Email Sending (`503` if `EMAIL` binding is unset; `429` on 60s resend cooldown or 5/hour cap).
*   `POST /api/auth/otp/verify` — verifies the 6-digit code (max 5 attempts, 10m TTL), creates the user + seeds default sources if new, and issues an HttpOnly session cookie.
*   `POST /api/auth/signup` — retired (`410`); password signup replaced by email OTP verification.
*   `POST /api/auth/login` — optional email + password sign-in (`PBKDF2-SHA256`), issuing an HttpOnly session cookie.
*   `POST /api/auth/logout` — deletes the session row and clears `curtaincall_session` (`204`).
*   `PATCH /api/auth/profile` — updates the signed-in user's `display_name`.
*   `POST /api/auth/password` — sets or updates the signed-in user's optional password.

**Public Sharing**
*   `GET /api/shared/watchlist/:token` — read-only unauthenticated view of a user's shared Watchlist and Watched items (`404` on invalid token).
*   `POST /api/watchlist/share` — creates or returns the current user's unguessable share token.
*   `DELETE /api/watchlist/share` — revokes the current user's share link.

**Providers, Watchlist & Ordering**
*   `GET /api/providers` — returns `200 { providers: Provider[] }` for dropdowns and icons.
*   `GET /api/preferred-providers` / `PUT /api/preferred-providers` — gets/replaces the user's ordered preferred streaming services.
*   `GET /api/watchlist?groupBy=none|service|end_date&sort=custom|score|end_date|service&includeAddons=false&includeRentBuy=false&includeInactive=false` — reads only from D1 (no external calls), returning grouped items with computed `score`, `reasons[]`, `availability`, and season/movie metadata.
*   `GET /api/titles/search?q=<query>` — searches TMDB (`400` if `q.trim().length < 2`).
*   `GET /api/titles/:mediaType/:tmdbId/preview` — read-only TMDB fetch resolving US streaming providers and latest season completion date (`date_confidence`, `part_summary`) for `QuickAddModal` preview without writing to D1.
*   `POST /api/watchlist` — fetches TMDB details, upserts title/season/availability, and creates a `watchlist_items` row (`state = 'queued'`, `201`), or reactivates a `dismissed` row (`200`).
*   `PUT /api/watchlist/order` — saves the user's global drag-and-drop order in `watchlist_order`.
*   `GET /api/watchlist/preferences` / `PUT /api/watchlist/preferences` — persists the user's last selected view settings (`group_by`, `sort_by`, `provider_filter`, `include_addons`, `include_inactive`).
*   `PATCH /api/watchlist/:id` — updates `{ state?, user_rating?, notes?, provider_override_id? }` (half-star ratings `0.5`–`5.0`).
*   `DELETE /api/watchlist/:id` — deletes item (`204`).

**Inbox, Sources, Taste & Admin**
*   `GET /api/inbox?status=pending` — lists shared `source_mentions` joined with the user's `user_sources` subscriptions, `user_mention_decisions`, title/season/availability metadata, and deterministic score.
*   `POST /api/inbox/:id/decision` — body `{ decision: 'approved' | 'dismissed' }`; writes to `user_mention_decisions`, and on `approved` inserts/reactivates `watchlist_items(state = 'queued')`.
*   `GET /api/sources` — returns the user's subscribed sources (from `user_sources` joined with shared `sources`).
*   `POST /api/sources` — validates SSRF rules (`400` invalid URL), upserts the shared `sources` row, and subscribes the user via `user_sources`.
*   `PATCH /api/sources/:id` — updates the user's `user_sources` settings (`name?`, `trust_weight?`, `enabled?`).
*   `DELETE /api/sources/:id` — unsubscribes the user from the source (`204`).
*   `GET /api/preferences` / `POST /api/preferences` / `DELETE /api/preferences/:id` — manages per-user `seed_title`, `genre_like`, and `genre_avoid` rows.
*   `POST /api/admin/refresh` — runs `pollSourcesBatch` + `refreshMediaBatch` under `SubrequestBudget(60)` and returns refresh counts.

## Alternatives Considered

### Alternative A: Monthly 1–2 Service Subscription Optimizer with Weekly Hour Budgets

*   **Pros:** Directly targets monthly dollar savings by clustering shows into a 1–2 service monthly rotation plan.
*   **Cons:** Turns leisure viewing into recurring administrative work (taste quiz, hour-budget estimation, ongoing watch logging, staggered subscribe/cancel cycles); ignores bundles, grandfathered plans, and weekly episode drops; hard to justify a recurring app fee when the goal is reducing subscription spend.
*   **Reason for Rejection:** Rejected by author after design review: it replaced passive overpayment with ongoing planning/logging chores and brittle hour-capacity math. CurtainCall instead gives the user accurate service and completion-date grouping so the user decides when to subscribe or cancel.

### Alternative B: Generic Service-Grouped Watchlist (No Completion Dates or Source Attribution)

*   **Pros:** Smaller schema and simpler UI; avoids episode schedule tracking and RSS feed parsing.
*   **Cons:** Duplicates JustWatch and Reelgood without addressing the user's actual manual tracking workflow (season completion dates and podcast/review sources).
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
*   **Reason for Rejection:** Rejected by author in favor of Hybrid V1 (manual quick-add plus curated RSS/Atom polling into a review inbox that protects the main watchlist from false-positive matches).

### Alternative F: Automated Full Transcript / Article Scraping & Copying

*   **Pros:** Captures audio-only podcast mentions that never appear in show notes.
*   **Cons:** High extraction error rate (remakes, homonyms, passing mentions), high storage/token cost, and copyright/ToS exposure from storing full articles or transcripts.
*   **Reason for Rejection:** Rejected by author in favor of show-note/RSS polling with short attributions (`<= 240` chars) and outbound links to original reviews and episodes.

### Alternative G: Optional LLM / Decision-Model Adapter in V1

*   **Pros:** Could help disambiguate ambiguous RSS title mentions and generate natural-language rationales.
*   **Cons:** Adds another API secret, token/timeout caps, caching table, prompt-injection surface on untrusted RSS text, and fallback tests for a single-user tool that already has a human-reviewed inbox.
*   **Reason for Rejection:** Rejected by author for V1 (deferred until configured RSS feeds prove deterministic matching insufficient).

### Alternative H: Existing Tools (JustWatch, Reelgood, Letterboxd, Trakt)

*   **Pros:** Already maintained with large catalogs and zero build effort.
*   **Cons:** Optimized for social networking, watched-history logging, or "where does this stream today" rather than personal discovery paired with season completion dates and podcast/review attribution.
*   **Reason for Rejection:** Rejected by author: does not match the target workflow.

### Alternative I: Manual Spreadsheet / List (Current Baseline)

*   **Pros:** Zero engineering cost and total flexibility.
*   **Cons:** Requires recurring manual updates to stay accurate as seasons announce air dates, split into parts, go on hiatus, or move between streaming services.
*   **Reason for Rejection:** Rejected by author: baseline pain point CurtainCall exists to replace.

### Alternative J: TVmaze as a Second Air-Date Provider in V1

*   **Pros:** Can occasionally publish broadcast TV air dates slightly ahead of TMDB.
*   **Cons:** Doubles per-season subrequests, adds external-ID columns (`imdb_id`, `tvdb_id`, `tvmaze_id`), and requires TMDB-vs-TVmaze episode reconciliation when TMDB's season endpoint already returns episode `air_date` values.
*   **Reason for Rejection:** Rejected by author for V1: deferred behind `MetadataAdapter` until real usage shows TMDB air-date gaps.

## Risks, Limits, and Mitigations

*   **TMDB `watch/providers` lacks add-on flags and sometimes lacks season-level providers:** Mitigated via `providers.is_addon` in D1 (single source of truth), `availability_scope = 'series_fallback'` badge, and per-item `provider_override_id`.
*   **API terms / ToS change (TMDB / JustWatch non-commercial limits):** Mitigated by isolating calls in `src/adapters/tmdb.ts` so commercially licensed feeds can replace it if commercial licensing is later required. Required TMDB + JustWatch attribution is rendered in the UI and `README.md`.
*   **Season completion dates shift mid-season or stay unannounced:** Mitigated with explicit `date_confidence` labels, `part_summary`, and `last_checked_at` / `last_changed_at` timestamps.
*   **Upstream outages erasing active availability:** Mitigated by separating error outcomes (`transient_error`, `rate_limited`, `schema_error`) from valid `ok`/`ok_empty` responses and requiring `MISS_REMOVAL_THRESHOLD = 3` consecutive misses before setting `sync_status = 'removed'`.
*   **SSRF / XSS / XXE via user-supplied RSS URLs:** Mitigated by HTTPS/port-443 validation, IP-literal/localhost blocking, `redirect: 'manual'` (max 3 validated hops), `5s` timeout, streaming `1 MB` body cap, `<!DOCTYPE`/`<!ENTITY` rejection prior to parsing, HTML stripping, and `http:`/`https:` link validation.
*   **Cloudflare subrequest and CPU limits:** Mitigated via hard `SubrequestBudget(60)` wrapper, bounded batch sizes (`refreshMediaBatch(15)`, `pollSourcesBatch(6, maxItems=10, maxTmdbLookups=10)`), `next_check_at` volatility scheduling, and `ETag`/`304`.
*   **Scale limits:** Built with shared ingestion (`sources`, `source_mentions`) and per-user data isolation (`user_id` scoping). Large-scale commercial multi-user deployments would require commercial API licensing and background queues.

## Non-Functional Requirements

*   **Security & Privacy:** Multi-user sessions use `HttpOnly; SameSite=Lax; Secure` cookies storing SHA-256 hashes in D1. Email OTP codes are stored only as salted SHA-256 hashes (`email_otp_codes`) with rate limits and attempt caps. Optional passwords use `PBKDF2-SHA256` (100,000 iterations). Cloudflare Access RS256 JWT verification (`jose` against Access JWKS) protects `/api/auth/access-login` for admin/owner recovery. `ALLOW_LOCAL_DEV_AUTH=true` applies only on `localhost` / `127.0.0.1`. Server-side secrets (`TMDB_READ_TOKEN`) never reach the browser. Raw share tokens and secrets are never logged in telemetry.
*   **Performance & Cost:** `GET /api/watchlist` reads only from D1 with no external network calls. All Worker D1 access is wrapped with `createInstrumentedD1` to emit `d1_perf_warning` logs on unexpected read/write/round-trip spikes, and `tests/d1-perf.test.ts` enforces `EXPLAIN QUERY PLAN` and parameter-chunk budgets (`<= 90` params per statement). Scheduled refreshes enforce a hard budget of `<= 60` subrequests per invocation (`0 */2 * * *`).
*   **Data Integrity & Rollback:** Sequential SQL migrations in `migrations/` (`0001`–`0014`). Parent table rebuilds explicitly back up and restore cascading child tables (see `AGENTS.md`). Upstream errors never delete user watchlist rows, notes, or ratings.

## Detailed Implementation Plan (Historical V1 Scaffold)

> **Status:** Completed. Phases 1–4 below record the original V1 build plan. Subsequent additions (multi-user auth, Email OTP, shared ingestion, Watched view, half-star ratings, custom ordering, preferred providers, view preferences, public sharing, PWA, D1 perf guardrails, and Pulumi IaC) are reflected in the architecture, schema evolution, and API sections above.

All V1 work targets **Cloudflare Workers + D1 + Cron Triggers + Static Assets**, **Hono**, **React + Vite (TypeScript)**, **`fast-xml-parser`**, **`jose`**, and **Vitest + `@cloudflare/vitest-pool-workers`**. Execute in four ordered phases; each phase must pass its checkpoint before starting the next.

### Phase 1: Project Scaffold, Schema & Repository

#### 1. `package.json`, `tsconfig.json`, `tsconfig.worker.json`, `tsconfig.ui.json`, `vite.config.ts`, `wrangler.toml`, `eslint.config.js`, `vitest.config.ts` (Create)

*   **Type / Scope:** Configuration & tooling.
*   **Proposed Changes:**
    *   `package.json`: Pin runtime deps (`hono`, `fast-xml-parser`, `jose`, `react`, `react-dom`) and dev deps (`@cloudflare/workers-types`, `@cloudflare/vitest-pool-workers`, `vitest`, `wrangler`, `vite`, `@vitejs/plugin-react`, `typescript`, `@types/react`, `@types/react-dom`, `eslint`, `@eslint/js`, `typescript-eslint`). Define scripts: `dev:worker`, `dev:ui`, `typecheck:worker`, `typecheck:ui`, `typecheck`, `build:ui`, `build:worker`, `build` (`npm run typecheck && npm run build:ui && npm run build:worker`), `test`, `lint`, `db:migrate:local` (`wrangler d1 migrations apply curtaincall --local`), `db:migrate:remote` (`wrangler d1 migrations apply curtaincall --remote`).
    *   Split TS configs (`tsconfig.worker.json` with `@cloudflare/workers-types` over `src/` excluding `src/ui/`; `tsconfig.ui.json` with `DOM` + `jsx: react-jsx` over `src/ui/`; root `tsconfig.json` referencing both) to prevent Workers/DOM global type collisions.
    *   `wrangler.toml`: `main = "src/index.ts"`, `compatibility_date = "2026-01-01"`, `[[d1_databases]]` (`binding = "DB"`, `database_name = "curtaincall"`, `database_id = "00000000-0000-0000-0000-000000000000"`, `migrations_dir = "migrations"`), `[assets]` (`directory = "dist"`, `binding = "ASSETS"`, `not_found_handling = "single-page-application"`, `run_worker_first = ["/api/*", "/health"]`), `[triggers]` `crons = ["0 */6 * * *"]`.
    *   `vite.config.ts`: React plugin + `server.proxy` forwarding `/api` and `/health` to `http://127.0.0.1:8787`.
    *   `vitest.config.ts`: Configure `@cloudflare/vitest-pool-workers` bound to `wrangler.toml` with automatic D1 migrations applied in test setup.

#### 2. `migrations/0001_initial_schema.sql` (Create)

*   **Type / Scope:** D1 SQLite migration.
*   **Proposed Changes:** Exact DDL from `Logical & Physical Schema` (using `CREATE UNIQUE INDEX idx_availability_unique` — no inline `COALESCE` in `CREATE TABLE`) plus the 17 seeded US `providers` rows (`8` base SVOD, `3` free/FAST, `6` add-on channels).

#### 3. `src/domain/types.ts` (Create)

*   **Type / Scope:** Domain enums, DTOs, canonical `TMDB_GENRES`, and adapter contracts.
*   **Proposed Changes:** Export canonical string literal unions (`MediaType`, `DateConfidence`, `SeasonStatus`, `SyncStatus`, `MonetizationType`, `AvailabilityScope`, `ReviewStatus`, `WatchlistState`, `PrefType`, `ApiErrorCode`), `TMDB_GENRES`, `AdapterResult<T>`, `SubrequestBudget`, `ScoreResult`, `WatchlistGroup`, `TitlePreview`, `InboxItem`, `MetadataAdapter`, `AvailabilityAdapter`, and `SourceAdapter`.

#### 4. `src/db/repository.ts` (Create)

*   **Type / Scope:** D1 repository layer (`new Repository(env.DB)`).
*   **Proposed Changes:** Encapsulate all D1 SQL queries: idempotent upserts for `titles`, `seasons`, `providers` (including runtime `tmdb:${id}` upsert), `availability` (implementing `ok` omission `miss_count` + `ok_empty` + `stale` semantics), `sources`, `source_mentions`, `watchlist_items` (including `dismissed -> queued` reactivation), and `taste_preferences`.

*   **Phase 1 Checkpoint:** `npm run db:migrate:local && npm run typecheck:worker && npm run lint` passes with zero errors.

### Phase 2: Adapters, Scoring, Dates, Grouping & Unit Tests

#### 5. `src/adapters/tmdb.ts` (Create)

*   **Type / Scope:** `MetadataAdapter` + `AvailabilityAdapter` (`TMDB_READ_TOKEN` Bearer auth, taking `SubrequestBudget`).
*   **Proposed Changes:** Implement `searchTitles`, `fetchSeriesWithLatestSeason` (skipping `season_number = 0`, passing `?append_to_response=watch/providers` on both series and season endpoints), `fetchMovie`, and `mapUsProviders` (using D1 `providers.is_addon` + regex fallback `/(Amazon|Apple TV|Roku) Channel$/i` for unseeded providers, `series_fallback` when season providers are empty). Return `AdapterResult<T>` distinguishing `ok`, `ok_empty`, `rate_limited`, `transient_error`, and `schema_error`.

#### 6. `src/adapters/rss.ts` (Create)

*   **Type / Scope:** `SourceAdapter` with Workers-compatible SSRF, XXE, and HTML guards.
*   **Proposed Changes:** Implement `validateFeedUrl` (`https:`, port `443`, IP-literal/localhost/private-range rejection), `fetchAndParseFeed` (`redirect: 'manual'` max 3 validated hops, `5s` timeout, streaming `1 MB` body cap, `ETag`/`304`, `<!DOCTYPE`/`<!ENTITY` rejection, `fast-xml-parser` with `processEntities: true`), HTML stripping, `240`-char truncation, `http:`/`https:` link check, and quoted-title candidate extractor.

#### 7. `src/domain/dates.ts` (Create)

*   **Type / Scope:** Pure season selection, split detection, `date_confidence`, and scheduling logic.
*   **Proposed Changes:** Implement `getTodayNewYork()`, `selectLatestSeason` (excluding season `0`), `deriveSeasonConfidence` (all 5 ordered rules including `>= 28`-day gap / trailing-undated split detection and `episode_count >= 2` guard on `all_at_once_drop`), and `computeNextCheckAt` (24h / 72h / 7d intervals).

#### 8. `src/scoring/engine.ts` (Create)

*   **Type / Scope:** Deterministic 0–100 recommendation scorer (`model_version = 'v1-det'`).
*   **Proposed Changes:** Implement the exact formula in `Deterministic Scoring Formula` (`positiveGenres` union of `genre_like` + `seed_title` genres + `user_rating >= 4`, explicit `genre_avoid` + `>= 2` dismissed penalty, TMDB `vote_average` when `vote_count >= 50`, enabled source `trust_weight` for `pending`/`approved` mentions).

#### 9. `src/domain/grouping.ts` (Create)

*   **Type / Scope:** Pure grouping, filtering, and sorting logic.
*   **Proposed Changes:** Implement `groupByService` (`provider_override_id` precedence, multi-provider duplication across qualifying groups, `includeAddons`/`includeRentBuy` filtering, `Unavailable / Not Streaming` fallback group), `groupByEndDate` (6 mutually exclusive ordered rules including movies and split seasons), and `sortItems` (`score`, `end_date` `NULL` last, `service` using alphabetically first provider).

#### 10. `tests/scoring.test.ts`, `tests/grouping.test.ts`, `tests/dates.test.ts`, `tests/adapters.test.ts`, `tests/fixtures/tmdb_tv_airing.json`, `tests/fixtures/tmdb_tv_split_season.json`, `tests/fixtures/tmdb_movie.json`, `tests/fixtures/rss_podcast_feed.xml`, `tests/fixtures/atom_critic_feed.xml` (Create)

*   **Type / Scope:** Unit tests with static fixtures (zero live network calls).
*   **Proposed Changes:** Cover deterministic score clamping & `genre_avoid` / `seed_title` / `user_rating >= 4` rules; rolling date buckets, split-season `Part 1 ready / Part 2 TBD`, multi-provider & `Unavailable / Not Streaming` grouping, `provider_override_id`, and movie bucketing; `all_at_once_drop` 1-episode guard; TMDB `results.US` mapping, season `0` skip, and `429` handling; RSS/Atom parsing, `<!ENTITY` rejection, HTML stripping, `1 MB` streaming abort, and SSRF URL/redirect rejection.

*   **Phase 2 Checkpoint:** `npm test && npm run typecheck:worker && npm run lint` passes with zero errors.

### Phase 3: Refresh Jobs, Auth Middleware, API Routes & Worker Entrypoint

#### 11. `src/jobs/refresh.ts` (Create)

*   **Type / Scope:** Bounded scheduled batch jobs under `SubrequestBudget(25)`.
*   **Proposed Changes:** Implement `pollSourcesBatch(limit = 3, maxItems = 10, maxTmdbLookups = 5)` (respecting `next_check_at`, `ETag`, exponential backoff, D1 title match first, exact-match TMDB search + immediate hydration, writing `pending` rows into `source_mentions`) and `refreshMediaBatch(limit = 6)` (refreshing both due `seasons` and due `titles` where `media_type = 'movie'`, updating `last_checked_at`/`last_changed_at`, applying `ok` omission / `ok_empty` `miss_count` removal at `3`, and marking `stale` on errors).

#### 12. `src/api/auth.ts` (Create)

*   **Type / Scope:** Cloudflare Access JWT middleware & CSRF guard.
*   **Proposed Changes:** Verify `Cf-Access-Jwt-Assertion` RS256 JWT using `jose` (`createRemoteJWKSet` with injectable verifier seam for tests), validating `iss`, `aud`, `exp`, and `nbf`. Fail closed if `CF_ACCESS_TEAM_DOMAIN` or `CF_ACCESS_AUD` is missing. Allow `ALLOW_LOCAL_DEV_AUTH === 'true'` strictly for `localhost` / `127.0.0.1`. Enforce `Content-Type: application/json` and same-origin `Origin` checks on mutating requests.

#### 13. `src/api/routes.ts` (Create)

*   **Type / Scope:** Hono API router.
*   **Proposed Changes:** Implement all endpoints in `API Surface` (including `GET /api/providers` and `GET /api/titles/:mediaType/:tmdbId/preview`) with request validation and consistent `{ error, code }` envelopes.

#### 14. `src/index.ts` (Create)

*   **Type / Scope:** Cloudflare Worker entrypoint.
*   **Proposed Changes:** Export `{ fetch, scheduled }`, mounting `src/api/routes.ts` under `/api/*` and `/health`, delegating other GETs to `env.ASSETS.fetch(request)`, and running `pollSourcesBatch` + `refreshMediaBatch` under `SubrequestBudget(25)` in `scheduled`.

#### 15. `tests/refresh.test.ts`, `tests/api.test.ts`, `tests/repository.test.ts` (Create)

*   **Type / Scope:** Integration tests running on `@cloudflare/vitest-pool-workers` (Miniflare D1).
*   **Proposed Changes:** Verify `0001_initial_schema.sql` migration + `idx_availability_unique` with nullable `season_id`, `PRAGMA foreign_keys` cascade behavior, service-switch `miss_count` removal on `ok` omissions vs. `transient_error` preservation, movie refresh scheduling, `SubrequestBudget(25)` enforcement, `(source_id, item_guid, title_id)` multi-title RSS deduplication, `401` on unauthenticated `/api/*`, `seed_title` hydration via `POST /api/preferences`, and `dismissed -> queued` reactivation.

*   **Phase 3 Checkpoint:** `npm test && npm run typecheck:worker && npm run lint` passes with zero errors.

### Phase 4: Web UI, Full Build & Documentation

#### 16. `index.html`, `src/ui/main.tsx`, `src/ui/App.tsx`, `src/ui/styles.css` (Create)

*   **Type / Scope:** React + Vite app shell.
*   **Proposed Changes:** Navigation across Watchlist, Inbox, and Settings, Quick Add trigger, and required TMDB + JustWatch attribution footer.

#### 17. `src/ui/WatchlistView.tsx`, `src/ui/InboxView.tsx`, `src/ui/QuickAddModal.tsx`, `src/ui/SettingsView.tsx` (Create)

*   **Type / Scope:** Core UI screens.
*   **Proposed Changes:**
    *   `WatchlistView.tsx`: group toggle (`service` / `end_date`), sort selector (`score` / `end_date` / `service`), `includeAddons` / `includeInactive` toggles, `date_confidence` / `part_summary` / `series_fallback` / `last_checked_at` badges, inline state/rating/`provider_override_id` (populated from `GET /api/providers`) editing.
    *   `InboxView.tsx`: `pending` source mentions with short attribution snippet, outbound link, score breakdown, `Approve` / `Dismiss`.
    *   `QuickAddModal.tsx`: search via `/api/titles/search`, preview via `/api/titles/:mediaType/:tmdbId/preview`, save via `POST /api/watchlist`.
    *   `SettingsView.tsx`: manage `seed_title` (reusing `/api/titles/search`), canonical `TMDB_GENRES` `genre_like` / `genre_avoid` selectors, and `sources` (with clear empty state until user adds feeds).

#### 18. `README.md` (Modify)

*   **Type / Scope:** Project documentation.
*   **Proposed Changes:** Document local setup (`dev:worker`, `dev:ui`), `db:migrate:local` / `db:migrate:remote`, required secrets (`TMDB_READ_TOKEN`, `CF_ACCESS_AUD`, `CF_ACCESS_TEAM_DOMAIN`), TMDB + JustWatch attribution, how to add initial RSS feeds in Settings, and link to `./docs/designs/curtaincall.md`.

### Verification Plan

*   **Compilation / Build:** `npm run build` (`typecheck:worker` + `typecheck:ui` + `typecheck:e2e` + Vite UI bundle into `dist/` + `wrangler deploy --dry-run`), plus `npm run typecheck:infra` for `infra/`.
*   **Unit, Integration & D1 Perf Tests:** `npm test` (Vitest + `@cloudflare/vitest-pool-workers` including `tests/d1-perf.test.ts`; zero live network calls in CI). Use `npm run test:perf` to iterate on D1 budgets.
*   **UI E2E Tests:** `npm run test:ui` (Playwright across desktop & mobile viewports, capturing screenshots, videos, and traces).
*   **Static Analysis & Linting:** `npm run lint` (ESLint flat config + `typescript-eslint`, including `infra/src`, plus static D1/migration guardrails via `npm run lint:d1`).
*   **Manual Smoke Check (Post-Deploy):**
    1. Verify unauthenticated `GET /api/watchlist` returns `401`, `GET /api/auth/me` returns `200 { user: null, accessLoginEnabled: true }`, and `GET /health` returns `200`.
    2. Sign in via email OTP (`/api/auth/otp/request` + `/api/auth/otp/verify`) or owner Access login (`/api/auth/access-login`).
    3. Quick-add one ongoing weekly series, one complete series, one split-season series, and one movie via preview; verify US service tier badge, `availability_scope`, `date_confidence`, and `last_checked_at`.
    4. Toggle `groupBy=none|service|end_date`, `includeAddons`, and sort across `custom`, `score`, `end_date`, and `service`; confirm Watched tab separation and read-only `/share/:token` link.

--------------------------------------------------------------------------------

*Drafted with EGM*
