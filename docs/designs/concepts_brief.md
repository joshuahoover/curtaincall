# CurtainCall — Personal TV & Movie Watchlist with Service & Finale-Date Grouping

* **Author:** Joshua Hoover
* **Date:** 2026-12-26

## Overview

A personal, non-social web tool for an individual US viewer who currently maintains a long manual list of TV series (and movies) heard about through podcasts, articles, and word of mouth—tediously tracking which streaming service carries each title and when its latest season finishes airing so it can be watched in full. The tool replaces that manual tracking: it surfaces upcoming and current titles informed by reputable editorial/podcast sources, estimates personal fit (recommendation score), and organizes the user's watchlist by **US streaming service** and **latest-season full-availability (end) date**, with sorting by service, season end date, and recommendation score. Built as a **personal project first**; commercial use is a later option contingent on data licensing costs.

## Analysis

### Why This Solves a Real Gap (After Two Pivots)

Unlike the Round 1 monthly subscription optimizer (rejected due to recurring churn chores and brittle viewing-hour packing), this version automates a tedious task the user *already* does manually today. Existing tools like JustWatch, Reelgood, Letterboxd, and Trakt are optimized for social feeds, watched-history logging, or "where does this stream right now"—not for planning around **"when is the latest season fully released?"** combined with **curated podcast/critic provenance and personal fit**.

### Remaining Risks & Technical Realities

* **Episode schedule / finale-date accuracy:** Season end dates move frequently due to mid-season hiatuses, surprise extra episodes, split seasons (e.g., Part 1 / Part 2), or unannounced final-episode dates. Metadata APIs (e.g., TMDB, TVmaze) often carry incomplete future air dates for newly announced seasons. Any finale date needs a status label (`confirmed`, `estimated`, `all-at-once drop`, `hiatus/TBD`) and a `last_checked` timestamp rather than presenting a guess as fact.
* **Reputable source ingestion fragility:** Pulling recommendations, summaries, and links from podcasts, reviews, and publications involves heterogeneous, noisy inputs (RSS feeds, show notes, transcripts, newsletters, critic pages). Automatically extracting exact title matches from podcast episodes is error-prone (remakes, homonyms, casual mentions) and faces copyright/ToS boundaries if full text is copied. Start with **short curated source lists + title links/brief user-visible attributions** rather than scraping entire articles or full transcripts.
* **Commercial vs. personal data licensing:** Personal/non-commercial builds can typically use free tiers (e.g., TMDB, TVmaze) under their attribution and non-commercial terms. Keeping external metadata, US availability, and source-ingestion adapters decoupled preserves a path to commercial licensing later without rewriting the watchlist or scoring model.
* **US service tiers, add-ons, and split seasons:** Grouping a watchlist by service breaks if seasons of one show are split across providers, or if a show sits behind an add-on channel (e.g., Prime Video Channels). Availability needs to attach to the **season** (not just the series) and distinguish base subscription vs. add-on vs. free/FAST.
* **Recommendation score transparency:** Without a clear signal model (explicit taste anchors + feedback on saved/skipped/watched titles + source weight), a numeric score becomes an opaque black box. Showing *why* a title scored high (e.g., "mentioned on Podcast X + matches genres/tones of Y") matters more than pretending a single percentage is exact.

## Goals vs. Non-Goals

* **In-Scope Goals (Personal V1 & Staged Growth):**
  * Replace manual spreadsheet/list tracking for an individual viewer in the USA (mainland US catalog scope).
  * Track per series/season: **US streaming service** (tier-aware), **season run dates**, and **latest-season full-availability / end date**.
  * Support **grouping** by service and by season end date, and **sorting** by service, season end date, and recommendation score.
  * Surface upcoming/notable titles from reputable sources (podcasts, critic reviews, trusted lists) with a personal fit / recommendation score.
  * *Later phase:* Per-series summaries and direct links back to source reviews, articles, and podcast episodes.
  * Clean adapter boundaries so personal-tier data APIs can be swapped for commercial-licensed feeds if ever commercialized.
* **Out-of-Scope Non-Goals:**
  * Automated monthly subscription rotation schedules ("subscribe to X in January, Y in February").
  * Weekly viewing-hour capacity estimation and bin-packing math.
  * Direct subscription billing, payment custody, or automated cancellation management.
  * Social networking features (feeds, friends, public reviews).
  * Household / multi-profile optimization.
  * Non-US streaming catalogs.
  * Live sports and live news.

## Alternatives Weighed

* **Monthly 1–2 service subscription optimizer with weekly hour budgets:** *Rejected by author after Round 1 Goldfish review.* Replaced passive overpayment with ongoing planning/logging chores and brittle hour-capacity math.
* **Generic taste-profile discovery + service-grouped watchlist (without finale dates/provenance):** *Refined by author.* Too close to JustWatch/Reelgood; lacked the concrete workflow of tracking season completion dates and curated podcast/review sources.
* **Manual list / spreadsheet:** *Current baseline.* Works but is tedious to keep accurate as seasons announce air dates and switch services.
* **Direct billing/cancellation automation & household multi-profile:** *Excluded by author.*

## Key Decisions & Staging for Next Steps

1. **MVP input & ingestion:** For V1, manually add titles (quick search + auto-filled US service & season run/finale dates) first, or start directly with automated RSS/newsletter/podcast ingestion?
2. **Source list:** Which specific reputable sources (podcasts, review sites, newsletters) should seed the initial discovery/provenance layer?
3. **Fit score mechanism:** Lightweight rule-based scoring (taste tags + seed titles + source weight + saves/dismissals) vs. LLM-assisted ranking?
4. **Season-date edge cases:** How should split seasons (Part 1/Part 2), full-season drops, and `TBD` finale dates display in the season-end-date grouping?
5. **Tech stack / hosting:** Local-first personal web app vs. hosted private app (and whether to create a new repository for it when moving to `egm-draft`).
