# CurtainCall — Personal TV & Movie Watchlist with Service & Finale-Date Grouping

*   **Author:** Joshua Hoover
*   **Status:** Draft
*   **Date:** 2026-12-26

--------------------------------------------------------------------------------

## Overview

CurtainCall is a personal, non-social web application for an individual viewer in the United States. It replaces a manually maintained watchlist of TV series (and movies) heard about through podcasts, articles, and word of mouth. Instead of forcing the user to look up and update where each show streams and when its latest season finishes airing, CurtainCall tracks US streaming availability and latest-season full-availability (end) dates automatically, surfaces upcoming and notable titles informed by reputable sources with a personal fit score, and lets the user group and sort their list by streaming service, season end date, and recommendation score.

This is a **personal project first**. Commercial release is not a V1 goal, though external data sources will sit behind replaceable adapter boundaries so licensed commercial feeds can be substituted later if needed.

## The Problem

Maintaining a long watchlist across fragmented US streaming services is currently a manual, repetitive chore:

*   A viewer hears about shows through podcasts, reviews, articles, and word of mouth and records them in a private list.
*   To avoid paying for an active service before a season is finished—or losing track of what is on which service—the viewer manually looks up and updates each series' **US streaming service** and **latest-season finale / full-availability date**.
*   Existing TV and movie apps do not fit this workflow:
    *   **Social-first trackers (e.g., Letterboxd):** Optimize for feeds, followers, and public reviews rather than private season-completion planning.
    *   **History-first trackers (e.g., Trakt):** Optimize for logging watched episodes rather than editorial discovery and binge-ready grouping.
    *   **Availability aggregators (e.g., JustWatch, Reelgood):** Answer "where does this stream today?" but do not organize a personal queue around latest-season completion dates, podcast/critic provenance, or transparent fit scores.
*   Manual dates drift whenever a show splits a season into two parts, takes a hiatus, adds episodes, or changes streaming services.

## Goals

*   **Eliminate manual lookup for saved titles:** Given a series (or movie) added to the watchlist, automatically resolve its current mainland US streaming service (distinguishing included subscriptions, add-on channels, and free ad-supported tiers) and its latest-season run dates / full-availability date.
*   **Make finale-date uncertainty explicit:** Label every season end date with its confidence state (`confirmed`, `estimated`, `all-at-once drop`, or `hiatus/TBD`) and a `last_checked` timestamp rather than displaying guesses as facts.
*   **Support binge-ready grouping and sorting:** Let the user **group** their watchlist by US streaming service and by season end date (full availability), and **sort** by service, season end date, and recommendation score.
*   **Discovery from reputable sources with fit scoring:** Surface upcoming and notable titles informed by trusted sources (podcasts, critic reviews, publications) alongside a numeric recommendation score and a plain-English reason for the score.
*   **Preserve a clean personal-to-commercial seam:** Keep metadata, US availability, and editorial-source ingestion behind swappable adapters so personal-tier APIs can be replaced by commercially licensed feeds later without rewriting the watchlist or scoring model.
*   **Low-friction personal use:** Keep interaction fast and private (no social feeds, no mandatory episode-by-episode logging).

## Non-Goals

*   **Automated subscription rotation schedules:** CurtainCall will not generate "subscribe to Service A in January, Service B in February" plans.
*   **Weekly viewing-hour capacity math:** No hour-budget estimation or bin-packing optimization.
*   **Direct subscription billing or cancellation management:** CurtainCall will not store payment credentials, track invoices, or cancel services on the user's behalf.
*   **Social networking features:** No followers, public profiles, friend feeds, or community comment threads.
*   **Household or multi-profile optimization:** Built for one individual viewer's taste and list.
*   **Non-US streaming catalogs:** Mainland US availability only.
*   **Live sports and live news scheduling.**
*   **Full-text redistribution of reviews or transcripts:** When source links and summaries are added, link out to original reviews/episodes with brief attribution rather than copying full articles or transcripts.

## Open Questions

*   **Q1 — V1 intake scope:** Should V1 start with quick manual title-add (search + auto-filled US service and season end date) before building automated RSS/newsletter/podcast extraction, or include automated source ingestion in V1?
*   **Q2 — Initial reputable source list:** Which specific podcasts, critic review sites, or newsletters should seed the discovery and provenance layer?
*   **Q3 — Recommendation score model:** Should the fit score use transparent rule-based weights (seed titles + genres/tags + source weight + saves/dismissals), LLM-assisted ranking, or a hybrid?
*   **Q4 — Split-season and `TBD` date grouping rules:** How should split seasons (Part 1 / Part 2), full-season drops, and `TBD` finale dates appear in the "group by season end date" view?
*   **Q5 — Stack, storage, and hosting:** Local-first personal web app vs. private hosted web app (and chosen language/framework/database)?

## Critical User Journeys (CUJs)

### CUJ 1: Add a Title Heard About Elsewhere and See When It's Ready

*   **Given:** The user hears about a new TV series on a podcast and opens CurtainCall.
*   **When:** The user searches for and adds the series to their watchlist (without manually typing a service or finale date).
*   **Then:** CurtainCall resolves and saves the mainland US streaming service (noting whether it is included in a base subscription, requires an add-on channel, or is free with ads), the latest season's run dates and full-availability date with a confidence label (`confirmed`, `estimated`, `all-at-once drop`, or `hiatus/TBD`), a `last_checked` timestamp, and an initial recommendation score with a brief explanation.

### CUJ 2: Group and Sort the Watchlist to Decide What to Watch or Subscribe To

*   **Given:** The user has a watchlist of 20+ saved series spanning multiple US streaming services, some fully released and some still airing weekly.
*   **When:** The user switches between grouping by **US streaming service** and grouping by **season end date**, and sorts by **recommendation score** or **season end date**.
*   **Then:** Titles update immediately into clear groups showing service tier clarity (base vs. add-on vs. free), season completion status, and fit score. Split or ongoing seasons do not appear as falsely completed.

### CUJ 3: Discover Upcoming/Notable Titles from Reputable Sources

*   **Given:** The user has an initial taste profile (seed titles/genres) and a configured set of reputable sources.
*   **When:** The user views the discovery feed in CurtainCall.
*   **Then:** CurtainCall displays upcoming and recently released titles surfaced from those sources, each showing its US streaming service, expected/confirmed full-availability date, recommendation score with provenance (e.g., source attribution and matching taste signals), and one-tap actions to add to the watchlist or dismiss.

### CUJ 4: Handle Mid-Season Date Shifts and Service Changes

*   **Given:** A saved series is on the watchlist with an `estimated` finale date of March 15 on Service A, and upstream metadata later updates the finale to April 5 (or moves availability to Service B).
*   **When:** The scheduled metadata refresh runs.
*   **Then:** CurtainCall updates the season's availability/date record, marks the change visibly (e.g., updated timestamp and confidence state), and moves the title into the correct group without deleting the user's saved state, score feedback, or notes.

## Technical Plan (Architecture)

CurtainCall is structured as a private, single-user hosted web application (compatible with serverless/edge platforms such as Cloudflare Workers + D1 + Cron Triggers, Vercel + Postgres, Fly.io, or Cloud Run + managed DB). All external data providers, RSS/newsletter pollers, and optional scoring/extraction models sit behind replaceable adapter interfaces so personal-tier APIs can later be swapped for commercially licensed feeds without rewriting domain logic or migrating user history.

### System Architecture

```text
+-------------------------------------------------------------------+
|                        Private Web UI                             |
|  - Watchlist (Group: service | season end date; Sort: + score)    |
|  - "Suggested from sources" Review Inbox (Approve / Dismiss)      |
|  - Quick Add (search -> auto-fill US service & season dates)      |
|  - Taste Profile (seed titles, genres, source weights)            |
+-------------------------------+-----------------------------------+
                                | HTTPS (single-user auth)
                                v
+-------------------------------------------------------------------+
|                     Application API Layer                         |
|  Watchlist API  |  Discovery Inbox API  |  Refresh & Job Trigger  |
+-------+-------------------------+-------------------------+-------+
        |                         |                         |
        v                         v                         v
+---------------+   +---------------------------+   +---------------+
| Domain Store  |   |   Scoring & Ranking       |   |  Scheduled    |
| (D1/Postgres) |   |   Engine                  |   |  Jobs (Cron)  |
| - titles      |   | - Deterministic base      |   | - RSS poller  |
| - seasons     |   |   weighted scorer         |   | - Metadata &  |
| - availability|   | - Optional fast decision  |   |   air-date    |
| - sources     |   |   model / small-LLM       |   |   refresh     |
| - watchlist   |   |   adapter (cached)        |   | - Stale check |
| - events      |   +-------------+-------------+   +-------+-------+
+---------------+                 |                         |
                                  v                         v
        +---------------------------------------------------------+
        |              External Adapter Boundary                  |
        |  MetadataAdapter | AvailabilityAdapter | SourceAdapter  |
        |  (TMDB / TVmaze) | (TMDB/JustWatch or  | (RSS / feeds / |
        |                  |  future licensed)   |  show notes)   |
        +---------------------------------------------------------+
```

### Core Components

1.  **Canonical Media Graph (Durable Internal IDs):**
    *   External provider IDs (TMDB, TVmaze, future licensed APIs) never serve as primary keys.
    *   Every series, season, movie, and streaming provider receives a durable internal ID mapped via a crosswalk table (`external_id_map`) with match confidence and source name.
    *   Series and movies are separate types; TV availability and air dates attach strictly to the **season** (not the whole series) to handle split-provider seasons cleanly.
2.  **Season Finale-Date & Availability Model:**
    *   Each season stores `premiere_date`, `finale_date`, `date_confidence` (`confirmed`, `estimated`, `all_at_once_drop`, `hiatus_tbd`, `split_part_pending`), `part_number` (nullable for split seasons), and `last_checked_at`.
    *   Availability attaches to `(season_id, provider_id, region='US')` with `monetization_type` (`subscription_base`, `add_on_channel`, `free_with_ads`, `rent_buy_excluded`), `valid_from`, `valid_until` (nullable), and `last_verified_at`.
    *   Only `subscription_base` and `free_with_ads` count as included in a service group by default; `add_on_channel` renders with an explicit add-on badge (e.g., "Prime Video + Starz").
3.  **Hybrid Intake Pipeline (Manual + Curated RSS/Newsletter):**
    *   **Quick Add:** User searches by title -> calls `MetadataAdapter` + `AvailabilityAdapter` -> writes canonical title, latest season dates, and US availability -> computes initial fit score.
    *   **Source Poller (Cron):** Polls configured RSS/newsletter feeds (`SourceAdapter`). Extracts candidate title mentions from titles, descriptions, and show notes (never copying full articles or transcripts). Uses deterministic matching first, with the optional fast decision-model / small-LLM adapter strictly for disambiguating ambiguous mentions (e.g., remakes, homonyms, casual passing mentions). Candidates land in the **Suggested from sources** inbox (`pending_review`) with a short attribution snippet and source link.
4.  **Hybrid Recommendation Scoring Engine:**
    *   **Deterministic base scorer (authoritative):** Computes a reproducible 0–100 score from explicit weights: genre/keyword overlap with seed titles and positively rated/saved history, configured trust weight of citing sources, baseline external rating signal (normalized), and negative penalties for dismissed titles/genres. Produces structured `score_reasons[]` (plain-English breakdown).
    *   **Optional decision-model / small-LLM adapter (swappable, cached):** Low-cost, fast structured-output model invoked only when (a) RSS mention extraction is ambiguous or (b) generating a cached short rationale / subtle tone adjustment when tag metadata is sparse. Never blocks watchlist loading; degrades cleanly to deterministic score only if disabled, rate-limited, or errored.
5.  **Scheduled Refresh & Debouncing:**
    *   Scheduled job refreshes active watchlist seasons and `pending_review` inbox items (staggered within API rate limits, honoring cache TTLs).
    *   **Transient failure debounce:** A single empty or failed upstream availability response marks `sync_status = stale` and increments a miss counter; a title is only removed from a service group after consecutive confirmed misses (e.g., 2–3 scheduled runs) to prevent flickering from API blips.
    *   Mid-season date shifts or service changes update the season record and set a `last_changed_at` flag without altering user watchlist status, notes, or feedback events.

### Grouping & Sorting Rules (Core View)

*   **Group by US Streaming Service:** Groups seasons under canonical provider entries (with effective-dated brand aliases so rebrands like HBO Max -> Max never fragment history). Shows count of complete vs. airing seasons per service; excludes `rent_buy` unless explicitly toggled.
*   **Group by Season End Date:** Buckets into clear planning horizons: `Ready Now (Complete)`, `Finishes This Month`, `Finishes Next 30–90 Days`, `Later / Next Quarter+`, and `Hiatus / Split / TBD`. Split seasons use the latest announced part's completion date (labeled `Part 1 ready / Part 2 TBD` when incomplete).
*   **Sort Keys (within or across groups):** `recommendation_score` (desc), `season_end_date` (asc, `TBD` last), and `service_name` (asc).

### Core Data Schema (Logical)

```text
titles            (id, media_type[series|movie], name, release_year, overview_short, genres_json)
external_id_map   (title_id, source, external_id, match_confidence, synced_at)
seasons           (id, title_id, season_number, part_number, episode_count, premiere_date,
                   finale_date, date_confidence, status[airing|complete|upcoming|hiatus], last_checked_at, last_changed_at)
providers         (id, canonical_name, parent_brand_id, valid_from, valid_to)
availability      (id, season_id, provider_id, region, monetization_type, valid_from, valid_until,
                   last_verified_at, miss_count)
sources           (id, name, feed_url, source_type[podcast|newsletter|critic_rss], trust_weight, enabled)
source_mentions   (id, source_id, title_id, season_id, item_url, item_title, short_attribution,
                   published_at, review_status[pending|approved|dismissed])
watchlist_items   (id, title_id, season_id, state[watching|queued|completed|dropped|dismissed],
                   user_rating, notes, added_at, updated_at)
taste_signals     (id, event_type, target_type, target_id, value, created_at)   -- append-only
score_snapshots   (id, title_id, score, reasons_json, model_version, computed_at)
```

### Initial API Surface

*   `GET /api/watchlist?groupBy=service|end_date&sort=score|end_date|service&includeAddons=bool`
*   `GET /api/titles/search?q=<query>` — searches via `MetadataAdapter`.
*   `POST /api/watchlist` — quick-adds a title/season and triggers immediate US availability + finale lookup.
*   `PATCH /api/watchlist/:id` — updates state, rating, or notes (appends to `taste_signals`).
*   `GET /api/inbox?status=pending` — lists source-discovered candidates with attribution links.
*   `POST /api/inbox/:id/decision` — `approve` (adds to watchlist) or `dismiss` (records negative signal).
*   `GET /api/sources` / `POST /api/sources` / `PATCH /api/sources/:id` — manage trusted RSS/newsletter feeds and trust weights.
*   `POST /api/admin/refresh` — manual trigger for metadata/availability/RSS refresh (also invoked by Cron).

### Hosting & Vendor Portability

Keeping SQL access behind a thin repository layer and background jobs behind an entrypoint module lets CurtainCall deploy cleanly on **Cloudflare (Workers + D1 + Cron Triggers)**, **Fly.io / Cloud Run (SQLite + Litestream or Postgres)**, or **Vercel + Postgres** without changing domain logic. Cloudflare's edge runtime imposes strict CPU time limits per request and no native long-running background threads, so scheduled polling and refresh work must execute as bounded batches (per-source / per-N-titles).

## Alternatives Considered

### Alternative A: Monthly 1–2 Service Subscription Optimizer with Weekly Hour Budgets

*   **Pros:** Directly targets monthly dollar savings by clustering shows into a 1–2 service monthly rotation plan.
*   **Cons:** Turns leisure viewing into recurring administrative work (taste quiz, hour-budget estimation, ongoing watch logging, staggered subscribe/cancel cycles); ignores bundles, grandfathered plans, and weekly episode drops; weak unit economics for any recurring app fee.
*   **Reason for Rejection:** Rejected by author after Round 1 Goldfish review: replaced passive overpayment with ongoing planning/logging chores and brittle hour-capacity math. CurtainCall instead gives the user accurate service and finale-date grouping so the user decides when to subscribe or cancel.

### Alternative B: Generic Service-Grouped Watchlist (No Finale Dates or Editorial Provenance)

*   **Pros:** Smaller schema and simpler UI; avoids episode schedule tracking and RSS feed parsing.
*   **Cons:** Duplicates JustWatch and Reelgood without addressing the user's actual manual tracking chore (latest-season full-availability dates and podcast/review sources).
*   **Reason for Rejection:** Rejected by author: lacked the concrete workflow of tracking season completion dates and curated podcast/review provenance.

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
*   **Reason for Rejection:** Rejected by author in favor of Hybrid V1 (manual quick-add plus curated RSS/newsletter polling into a review inbox that protects the main watchlist from bad matches).

### Alternative F: Automated Full Transcript / Article Scraping & Copying

*   **Pros:** Captures audio-only podcast mentions that never appear in show notes.
*   **Cons:** High extraction error rate (remakes, homonyms, passing mentions), high storage/token cost, and copyright/ToS exposure from storing full articles or transcripts.
*   **Reason for Rejection:** Rejected in favor of show-note/RSS polling with short attributions and outbound links to original reviews and episodes.

### Alternative G: Frontier LLM Scoring Without a Deterministic Base

*   **Pros:** Nuanced natural-language taste matching from day one.
*   **Cons:** Higher recurring token cost, latency, non-deterministic scores across model updates, and opaque justification.
*   **Reason for Rejection:** Rejected in favor of a deterministic base score paired with an optional, swappable fast decision-model / small-LLM adapter for ambiguous RSS extraction and cached sparse-metadata rationales.

### Alternative H: Existing Tools (JustWatch, Reelgood, Letterboxd, Trakt)

*   **Pros:** Already maintained with large catalogs and zero build effort.
*   **Cons:** Optimized for social networking, watched-history logging, or "where does this stream today" rather than personal discovery paired with latest-season full-availability dates and podcast/review provenance.
*   **Reason for Rejection:** Rejected by author: does not match the target workflow.

### Alternative I: Manual Spreadsheet / List (Current Baseline)

*   **Pros:** Zero engineering cost and total flexibility.
*   **Cons:** Tedious to keep accurate as seasons announce air dates, split into parts, go on hiatus, or move between streaming services.
*   **Reason for Rejection:** Rejected by author: baseline pain point CurtainCall exists to replace.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy:** Private single-user deployment behind authentication (e.g., Cloudflare Access, session auth, or basic OIDC). API keys for metadata, availability, and optional LLM/decision-model providers stored exclusively in server-side environment secrets, never exposed to the browser. No third-party payment credentials or social/public user data stored.
*   **Data Licensing & Attribution:** Personal V1 uses free/non-commercial API tiers (e.g., TMDB with required attribution, TVmaze) and outbound source links with brief attributions only. All external sources sit behind adapter interfaces so commercial-licensed APIs can replace them before any public/commercial launch.
*   **Cost & Latency:** Watchlist reads (`GET /api/watchlist`) must serve solely from the local/managed database without calling external APIs or models. External calls run only on quick-add, explicit search, or bounded scheduled refresh batches. Model usage is capped strictly to ambiguous RSS extraction and cached sparse-metadata rationales to keep monthly operating costs near zero at personal scale.
*   **Data Integrity & Resilience:** External outages or transient empty API responses must never erase saved watchlist items or flip active availability immediately (`miss_count` debouncing). Season date changes preserve all user notes, ratings, and append-only `taste_signals`.
*   **Portability & Rollback:** Schema migrations are versioned and additive where possible; SQL access stays behind a repository module so moving between Cloudflare D1, SQLite/Litestream, and Postgres does not require rewriting domain logic.

## Detailed Implementation Plan

The V1 scaffold targets a TypeScript full-stack runtime compatible with **Cloudflare Workers + D1 + Cron Triggers** (with domain logic, SQL repositories, and external adapters decoupled from Worker globals so Node/Fly.io/Cloud Run + Postgres or SQLite/Litestream remain straightforward ports). No production files are created by this design document.

### Target Files to Create/Modify

#### 1. `package.json`, `tsconfig.json`, `wrangler.toml` (Create)

*   **Type / Scope:** Project & deployment configuration.
*   **Proposed Changes:** Define workspace scripts (`dev`, `build`, `test`, `lint`, `db:migrate`), strict TypeScript config, D1 database binding, Cron Trigger schedule (bounded refresh batches), and secret placeholders (`TMDB_API_KEY`, `DECISION_MODEL_API_KEY`, `ACCESS_AUTH_TOKEN`).

#### 2. `migrations/0001_initial_schema.sql` (Create)

*   **Type / Scope:** Database migration.
*   **Proposed Changes:** Create durable-ID tables defined in Technical Plan: `titles`, `external_id_map`, `seasons`, `providers`, `availability`, `sources`, `source_mentions`, `watchlist_items`, `taste_signals`, and `score_snapshots`, plus indexes on `(region, provider_id)`, `(finale_date, date_confidence)`, and `(review_status, published_at)`.

#### 3. `src/domain/types.ts` (Create)

*   **Type / Scope:** Core domain types & invariants.
*   **Proposed Changes:** Define canonical enums and interfaces (`MediaType`, `DateConfidence`, `MonetizationType`, `WatchlistState`, `ReviewStatus`, `ScoreBreakdown`, `GroupedWatchlistResponse`), plus adapter contracts (`MetadataAdapter`, `AvailabilityAdapter`, `SourceAdapter`, `DecisionModelAdapter`).

#### 4. `src/db/repository.ts` (Create)

*   **Type / Scope:** Storage repository boundary.
*   **Proposed Changes:** Encapsulate all SQL reads/writes (title/season upserts, `external_id_map` resolution, debounced `availability` updates with `miss_count`, watchlist CRUD, append-only `taste_signals`, `sources` config, `source_mentions` review inbox, and `score_snapshots`). No SQL queries outside this module.

#### 5. `src/adapters/tmdb.ts` (Create)

*   **Type / Scope:** External metadata & US availability adapter (`MetadataAdapter`, `AvailabilityAdapter`).
*   **Proposed Changes:** Implement title search, season/episode air-date fetching, and mainland US watch-provider lookup mapped into `subscription_base`, `add_on_channel`, `free_with_ads`, and `rent_buy_excluded`. Include required TMDB attribution flags and rate-limit/error handling that degrades without throwing destructive nulls.

#### 6. `src/adapters/tvmaze.ts` (Create)

*   **Type / Scope:** Secondary episode schedule adapter (`MetadataAdapter` air-date supplement).
*   **Proposed Changes:** Supplement missing future episode/finale air dates when TMDB lacks upcoming schedule entries; emit explicit `date_confidence` (`confirmed` vs. `estimated` vs. `hiatus_tbd`).

#### 7. `src/adapters/rss.ts` (Create)

*   **Type / Scope:** Curated feed adapter (`SourceAdapter`).
*   **Proposed Changes:** Fetch and parse configured RSS/Atom feeds and newsletter XML/show notes (bounded per-source timeout and size limits). Store only `item_url`, `item_title`, `published_at`, and a short attribution snippet—never full articles or transcripts.

#### 8. `src/adapters/decision_model.ts` (Create)

*   **Type / Scope:** Optional swappable fast decision-model / small-LLM adapter (`DecisionModelAdapter`).
*   **Proposed Changes:** Provide structured JSON disambiguation for ambiguous RSS title mentions (e.g., remakes, homonyms, passing mentions) and optional cached short rationales for sparse metadata. Enforce strict token/timeout caps and automatic fallback to deterministic-only mode when disabled or unreachable.

#### 9. `src/scoring/engine.ts` (Create)

*   **Type / Scope:** Deterministic recommendation scoring engine.
*   **Proposed Changes:** Compute reproducible 0–100 score from seed-title genre/keyword overlap, `taste_signals` history (positive/negative), citing `sources.trust_weight`, and normalized baseline rating signal. Emit plain-English `reasons[]` alongside `model_version`.

#### 10. `src/jobs/refresh.ts` (Create)

*   **Type / Scope:** Bounded scheduled batch jobs (Cron / manual trigger).
*   **Proposed Changes:**
    *   `pollSourcesBatch(limit)`: fetch oldest enabled `sources` rows, match candidate titles deterministically (escalating ambiguous cases to `DecisionModelAdapter`), write `pending_review` rows to `source_mentions`.
    *   `refreshSeasonsBatch(limit)`: refresh active watchlist seasons and pending inbox items; update `last_checked_at`, set `last_changed_at` when dates/services change, increment `miss_count` on transient empty responses, and remove availability only after consecutive misses.

#### 11. `src/api/routes.ts` (Create)

*   **Type / Scope:** Authenticated HTTP API routes.
*   **Proposed Changes:** Implement the routes listed in Technical Plan: `GET /api/watchlist`, `GET /api/titles/search`, `POST /api/watchlist`, `PATCH /api/watchlist/:id`, `GET /api/inbox`, `POST /api/inbox/:id/decision`, `GET/POST/PATCH /api/sources`, and `POST /api/admin/refresh`. Enforce single-user auth middleware on every route.

#### 12. `src/ui/` (Create)

*   **Type / Scope:** Private web UI views.
*   **Proposed Changes:**
    *   `WatchlistView`: toggle grouping (`service` vs. `season end date`), sort (`score`, `end_date`, `service`), toggle `includeAddons`, display `date_confidence`, `last_checked_at`, and `last_changed_at` badges.
    *   `InboxView`: review `pending_review` source mentions with attribution link and one-tap `Approve` / `Dismiss`.
    *   `QuickAddModal`: search via `/api/titles/search`, preview resolved US service + finale date, add to watchlist.
    *   `SettingsView`: manage seed titles, genres, and configurable `sources` table (initially empty, seeded by user later).

#### 13. `tests/` (Create)

*   **Type / Scope:** Unit and integration test suite.
*   **Proposed Changes:**
    *   `tests/scoring.test.ts`: deterministic scoring stability, negative-signal penalties, plain-English `reasons[]`, and graceful fallback when `DecisionModelAdapter` is disabled/unavailable.
    *   `tests/grouping.test.ts`: service grouping, add-on exclusion, split-season (`Part 1 ready / Part 2 TBD`) bucketing, and `TBD`-last sorting.
    *   `tests/refresh.test.ts`: `miss_count` debouncing on transient empty API responses, mid-season finale-date shifts preserving user notes/ratings, and RSS deduplication.
    *   `tests/repository.test.ts`: schema migration test and crosswalk mapping (`external_id_map`) against local SQLite/D1.

#### 14. `README.md` (Modify)

*   **Type / Scope:** Project documentation.
*   **Proposed Changes:** Document local setup, required API keys/env vars, TMDB attribution requirement, how to seed initial `sources`, and link to `./docs/designs/curtaincall.md`.

### Verification Plan

*   **Compilation / Build:** `npm run build` (strict TypeScript typecheck + Worker bundle build with zero errors).
*   **Unit & Integration Tests:** `npm test` covering `scoring`, `grouping`, `refresh` debouncing, and `repository` migrations against fixture API/RSS payloads (zero live external calls in CI).
*   **Static Analysis & Linting:** `npm run lint` (ESLint + Prettier check).
*   **Manual Smoke Check (Post-Deploy):**
    1. Authenticate into private URL; verify unauthenticated API requests return `401`.
    2. Quick-add one ongoing weekly series, one complete series, and one split-season series; confirm US service tier badge, finale `date_confidence`, and `last_checked_at` render correctly.
    3. Seed one RSS source in Settings, trigger `POST /api/admin/refresh`, and verify candidate appears in Inbox with attribution link and approves/dismisses cleanly without touching existing watchlist state.
    4. Toggle `groupBy=service`, `groupBy=end_date`, and sort across `score`, `end_date`, and `service`.

--------------------------------------------------------------------------------

*Drafted with EGM*
