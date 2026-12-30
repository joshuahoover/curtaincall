import {
  createInstrumentedD1,
  D1ExecutedQuery,
  D1MetricsSnapshot,
  D1_MAX_BOUND_PARAMS,
  InstrumentedD1Handle,
} from '../../src/db/instrumented-db';

/**
 * Tables that are intentionally small/bounded (configuration, lookups, single-row settings)
 * where a sequential scan is expected and inexpensive.
 *
 * Growing tables (`titles`, `seasons`, `availability`, `watchlist_items`, `source_mentions`)
 * are NEVER allowlisted globally; full scans on them must be explicitly justified per operation.
 */
export const DEFAULT_SMALL_TABLES = new Set<string>([
  'providers',
  'sources',
]);

export const GROWING_TABLES = new Set<string>([
  'users',
  'sessions',
  'titles',
  'seasons',
  'availability',
  'watchlist_items',
  'watchlist_order',
  'watchlist_view_preferences',
  'watchlist_shares',
  'preferred_providers',
  'taste_preferences',
  'source_mentions',
  'user_sources',
  'user_mention_decisions',
]);

export interface QueryPlanViolation {
  sql: string;
  table: string;
  detail: string;
  fullPlan: string[];
}

export interface QueryPlanAuditResult {
  checkedCount: number;
  plans: Array<{ sql: string; plan: string[] }>;
  violations: QueryPlanViolation[];
}

export interface D1Budget {
  maxRoundTrips?: number;
  maxStatements?: number;
  maxRowsRead?: number;
  maxRowsWritten?: number;
  maxBoundParams?: number;
}

/**
 * Extracts alias -> canonical table name mappings from SQL `FROM <table> [AS] <alias>`
 * and `JOIN <table> [AS] <alias>` clauses, plus `UPDATE <table>` / `DELETE FROM <table>`.
 */
export function extractTableAliases(sql: string): Map<string, string> {
  const aliases = new Map<string, string>();
  const normalized = sql.replace(/\s+/g, ' ');
  const reserved = new Set([
    'where',
    'join',
    'inner',
    'left',
    'right',
    'cross',
    'outer',
    'on',
    'order',
    'group',
    'limit',
    'set',
    'values',
    'union',
    'having',
    'and',
    'or',
  ]);

  const pattern = /\b(?:FROM|JOIN|UPDATE)\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+(?:AS\s+)?([a-zA-Z_][a-zA-Z0-9_]*))?/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(normalized)) !== null) {
    const tableName = match[1]!.toLowerCase();
    aliases.set(tableName, tableName);
    const maybeAlias = match[2]?.toLowerCase();
    if (maybeAlias && !reserved.has(maybeAlias)) {
      aliases.set(maybeAlias, tableName);
    }
  }
  return aliases;
}

/**
 * Runs `EXPLAIN QUERY PLAN` against every distinct read/update/delete query captured by
 * `createInstrumentedD1` and flags full table scans (`SCAN <table>` without an index)
 * on non-allowlisted tables.
 */
export async function auditExecutedQueryPlans(
  rawDb: D1Database,
  queries: readonly D1ExecutedQuery[],
  options: {
    allowFullScanTables?: Iterable<string>;
  } = {},
): Promise<QueryPlanAuditResult> {
  const allowedTables = new Set<string>(DEFAULT_SMALL_TABLES);
  if (options.allowFullScanTables) {
    for (const t of options.allowFullScanTables) {
      allowedTables.add(t.toLowerCase());
    }
  }

  const seenSql = new Map<string, D1ExecutedQuery>();
  for (const q of queries) {
    const trimmed = q.sql.trim();
    const upper = trimmed.toUpperCase();
    // EXPLAIN QUERY PLAN applies to SELECT / UPDATE / DELETE / WITH statements
    if (
      !upper.startsWith('SELECT') &&
      !upper.startsWith('UPDATE') &&
      !upper.startsWith('DELETE') &&
      !upper.startsWith('WITH')
    ) {
      continue;
    }
    const key = trimmed.replace(/\s+/g, ' ');
    if (!seenSql.has(key)) {
      seenSql.set(key, q);
    }
  }

  const plans: Array<{ sql: string; plan: string[] }> = [];
  const violations: QueryPlanViolation[] = [];

  for (const [normalizedSql, query] of seenSql.entries()) {
    const stmt = rawDb.prepare(`EXPLAIN QUERY PLAN ${query.sql}`);
    const bound = query.params.length > 0 ? stmt.bind(...query.params) : stmt;
    const { results } = await bound.all<{ detail: string }>();
    const detailLines = results.map((r) => r.detail);
    plans.push({ sql: normalizedSql, plan: detailLines });

    const aliasMap = extractTableAliases(query.sql);

    for (const detail of detailLines) {
      // Match SQLite plan step: `SCAN <table_or_alias>` (excluding `SCAN CONSTANT ROW` / `SCAN SUBQUERY`)
      const scanMatch = /\bSCAN\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/.exec(detail);
      if (!scanMatch) continue;

      const scannedToken = scanMatch[1]!.toLowerCase();
      if (scannedToken === 'constant' || scannedToken === 'subquery') continue;

      // Indexed scans (`USING INDEX`, `USING COVERING INDEX`, `USING INTEGER PRIMARY KEY`) are acceptable
      // unless it's scanning a full covering index on a large table without narrowing? Wait:
      // SQLite uses `SEARCH` when narrowing by index, and `SCAN ... USING INDEX` when scanning an entire index!
      // A full index scan on a growing table still reads every row in that table!
      // Exception: SQLite uses `SCAN ... USING COVERING INDEX` or `SCAN ... USING INDEX` on tiny tables
      // or when intentionally scanning a partial index (e.g., `idx_watchlist_items_high_rating`).
      const canonicalTable = aliasMap.get(scannedToken) ?? scannedToken;
      if (allowedTables.has(canonicalTable)) continue;

      // Partial index scans (`idx_watchlist_items_user_high_rating`) only scan matching subset rows
      if (detail.includes('idx_watchlist_items_user_high_rating')) continue;

      violations.push({
        sql: normalizedSql,
        table: canonicalTable,
        detail,
        fullPlan: detailLines,
      });
    }
  }

  return {
    checkedCount: seenSql.size,
    plans,
    violations,
  };
}

export function formatMetricsDiagnostic(
  label: string,
  metrics: D1MetricsSnapshot,
): string {
  const topQueries = [...metrics.queries]
    .sort((a, b) => b.rowsRead + b.rowsWritten - (a.rowsRead + a.rowsWritten))
    .slice(0, 5)
    .map(
      (q) =>
        `  - [${q.method}] read=${q.rowsRead} written=${q.rowsWritten} params=${q.boundParamCount} | ${q.sql.replace(/\s+/g, ' ').trim().slice(0, 120)}`,
    )
    .join('\n');

  return [
    `D1 metrics for ${label}:`,
    `  roundTrips=${metrics.roundTrips}, statements=${metrics.statements}, rowsRead=${metrics.rowsRead}, rowsWritten=${metrics.rowsWritten}, maxBoundParams=${metrics.maxBoundParams}, sqlDurationMs=${metrics.sqlDurationMs}`,
    topQueries ? `Top queries:\n${topQueries}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function createTestD1Guard(rawDb: D1Database): InstrumentedD1Handle {
  return createInstrumentedD1(rawDb, {
    recordQueries: true,
    enforceParamLimit: true,
    measureFirstViaAll: true,
  });
}

export function checkBudgetFailures(
  label: string,
  metrics: D1MetricsSnapshot,
  budget: D1Budget,
): string[] {
  const failures: string[] = [];
  const maxParams = budget.maxBoundParams ?? D1_MAX_BOUND_PARAMS;

  if (metrics.maxBoundParams > maxParams) {
    failures.push(`${label}: maxBoundParams ${metrics.maxBoundParams} exceeded limit ${maxParams}`);
  }
  if (budget.maxRoundTrips !== undefined && metrics.roundTrips > budget.maxRoundTrips) {
    failures.push(`${label}: roundTrips ${metrics.roundTrips} exceeded budget ${budget.maxRoundTrips}`);
  }
  if (budget.maxStatements !== undefined && metrics.statements > budget.maxStatements) {
    failures.push(`${label}: statements ${metrics.statements} exceeded budget ${budget.maxStatements}`);
  }
  if (budget.maxRowsRead !== undefined && metrics.rowsRead > budget.maxRowsRead) {
    failures.push(`${label}: rowsRead ${metrics.rowsRead} exceeded budget ${budget.maxRowsRead}`);
  }
  if (budget.maxRowsWritten !== undefined && metrics.rowsWritten > budget.maxRowsWritten) {
    failures.push(`${label}: rowsWritten ${metrics.rowsWritten} exceeded budget ${budget.maxRowsWritten}`);
  }

  return failures;
}

export interface SeedDatasetOptions {
  userId?: string;
  activeWatchlistCount: number;
  inactiveWatchlistCount: number;
  unlistedHistoricalTitles: number;
  pendingMentions: number;
  dismissedMentions: number;
  providersPerTitle?: number;
  nowIso?: string;
}

export interface SeededDatasetIds {
  userId: string;
  activeWatchlistIds: string[];
  inactiveWatchlistIds: string[];
  activeTitleIds: string[];
  historicalTitleIds: string[];
  sourceId: string;
}

const SEED_PROVIDER_IDS = [
  'netflix',
  'hulu',
  'max',
  'apple_tv_plus',
  'disney_plus',
  'prime_video',
  'peacock',
  'paramount_plus',
] as const;

/**
 * Seeds a realistic scaled D1 database with active watchlist items, inactive/dismissed items,
 * unlisted historical titles, multi-season series, availability rows, and inbox mentions.
 */
export async function seedScaledDataset(
  rawDb: D1Database,
  options: SeedDatasetOptions,
): Promise<SeededDatasetIds> {
  const userId = options.userId ?? 'owner-legacy';
  const nowIso = options.nowIso ?? '2026-12-27T12:00:00Z';
  const providersPerTitle = options.providersPerTitle ?? 4;
  const stmts: D1PreparedStatement[] = [];

  stmts.push(
    rawDb
      .prepare(
        `INSERT OR IGNORE INTO users (id, email, display_name, password_hash, role, created_at, updated_at)
         VALUES (?, ?, 'Perf User', NULL, 'admin', ?, ?)`,
      )
      .bind(userId, userId === 'owner-legacy' ? 'j@joshuahoover.com' : `${userId}@example.com`, nowIso, nowIso),
  );

  const sourceId = 'perf-source-1';
  stmts.push(
    rawDb
      .prepare(
        `INSERT OR IGNORE INTO sources (
           id, name, feed_url, source_type, trust_weight, etag,
           enabled, last_polled_at, next_check_at, consecutive_failures
         ) VALUES (?, 'Perf Podcast', 'https://feeds.example.com/perf.xml', 'podcast', 14, NULL, 1, ?, ?, 0)`,
      )
      .bind(sourceId, nowIso, '2026-12-26T00:00:00Z'),
    rawDb
      .prepare(
        `INSERT OR IGNORE INTO user_sources (
           user_id, source_id, name, trust_weight, enabled, subscribed_at
         ) VALUES (?, ?, 'Perf Podcast', 14, 1, ?)`,
      )
      .bind(userId, sourceId, nowIso),
  );

  const activeWatchlistIds: string[] = [];
  const inactiveWatchlistIds: string[] = [];
  const activeTitleIds: string[] = [];
  const historicalTitleIds: string[] = [];

  const totalTitles =
    options.activeWatchlistCount +
    options.inactiveWatchlistCount +
    options.unlistedHistoricalTitles;

  for (let i = 0; i < totalTitles; i++) {
    const isSeries = i % 2 === 0;
    const titleId = `perf-title-${i}`;
    const tmdbId = 500000 + i;
    const mediaType = isSeries ? 'series' : 'movie';
    const isDue = i < 15;
    const nextCheckAt = isDue ? '2026-12-26T00:00:00Z' : '2027-01-15T00:00:00Z';

    stmts.push(
      rawDb
        .prepare(
          `INSERT OR IGNORE INTO titles (
             id, media_type, tmdb_id, name, release_year, release_date,
             overview_short, poster_path, genres_json, vote_average, vote_count,
             sync_status, last_checked_at, last_changed_at, next_check_at, created_at
           ) VALUES (?, ?, ?, ?, 2026, '2026-03-01', 'Overview text', '/poster.jpg', '["Drama","Thriller"]', 8.1, 1200, 'ok', ?, ?, ?, ?)`,
        )
        .bind(titleId, mediaType, tmdbId, `Perf Title ${i}`, nowIso, nowIso, nextCheckAt, nowIso),
    );

    let latestSeasonId: string | null = null;
    if (isSeries) {
      // 2 seasons per series to verify season joins don't full-scan seasons
      for (let sNum = 1; sNum <= 2; sNum++) {
        const seasonId = `perf-season-${i}-${sNum}`;
        latestSeasonId = seasonId;
        stmts.push(
          rawDb
            .prepare(
              `INSERT OR IGNORE INTO seasons (
                 id, title_id, season_number, episode_count, premiere_date, finale_date,
                 date_confidence, part_summary, status, sync_status,
                 last_checked_at, last_changed_at, next_check_at
               ) VALUES (?, ?, ?, 8, '2026-04-01', '2026-05-20', 'confirmed', NULL, 'complete', 'ok', ?, ?, ?)`,
            )
            .bind(seasonId, titleId, sNum, nowIso, nowIso, sNum === 2 ? nextCheckAt : '2027-02-01T00:00:00Z'),
        );
      }
    }

    for (let p = 0; p < providersPerTitle; p++) {
      const providerId = SEED_PROVIDER_IDS[(i + p) % SEED_PROVIDER_IDS.length]!;
      stmts.push(
        rawDb
          .prepare(
            `INSERT OR IGNORE INTO availability (
               id, title_id, season_id, provider_id, region, monetization_type,
               availability_scope, sync_status, miss_count, last_verified_at
             ) VALUES (?, ?, ?, ?, 'US', 'subscription_base', ?, 'ok', 0, ?)`,
          )
          .bind(
            `perf-avail-${i}-${p}`,
            titleId,
            latestSeasonId,
            providerId,
            isSeries ? 'season' : 'movie',
            nowIso,
          ),
      );
    }

    if (i < options.activeWatchlistCount) {
      const wlId = `perf-wl-${userId}-active-${i}`;
      const state = i % 3 === 0 ? 'watching' : 'queued';
      const rating = i % 5 === 0 ? 4.5 : null;
      activeWatchlistIds.push(wlId);
      activeTitleIds.push(titleId);
      stmts.push(
        rawDb
          .prepare(
            `INSERT INTO watchlist_items (
               id, user_id, title_id, season_id, state, user_rating, provider_override_id,
               notes, added_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
          )
          .bind(wlId, userId, titleId, latestSeasonId, state, rating, nowIso, nowIso),
        rawDb
          .prepare(
            `INSERT INTO watchlist_order (watchlist_item_id, user_id, position, updated_at)
             VALUES (?, ?, ?, ?)`,
          )
          .bind(wlId, userId, i, nowIso),
      );
    } else if (i < options.activeWatchlistCount + options.inactiveWatchlistCount) {
      const wlId = `perf-wl-${userId}-inactive-${i}`;
      const state = i % 2 === 0 ? 'completed' : 'dismissed';
      const rating = state === 'completed' ? 4.0 : null;
      inactiveWatchlistIds.push(wlId);
      stmts.push(
        rawDb
          .prepare(
            `INSERT INTO watchlist_items (
               id, user_id, title_id, season_id, state, user_rating, provider_override_id,
               notes, added_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
          )
          .bind(wlId, userId, titleId, latestSeasonId, state, rating, nowIso, nowIso),
      );
    } else {
      historicalTitleIds.push(titleId);
    }
  }

  for (let m = 0; m < options.pendingMentions; m++) {
    const titleIdx = (options.activeWatchlistCount + m) % totalTitles;
    const titleId = `perf-title-${titleIdx}`;
    const seasonId = titleIdx % 2 === 0 ? `perf-season-${titleIdx}-2` : null;
    stmts.push(
      rawDb
        .prepare(
          `INSERT OR IGNORE INTO source_mentions (
             id, source_id, title_id, season_id, item_guid, item_url,
             item_title, short_attribution, published_at, review_status
           ) VALUES (?, ?, ?, ?, ?, 'https://feeds.example.com/ep', 'Episode', 'Mentioned', ?, 'pending')`,
        )
        .bind(`perf-mention-pending-${m}`, sourceId, titleId, seasonId, `guid-p-${m}`, nowIso),
    );
  }

  for (let m = 0; m < options.dismissedMentions; m++) {
    const titleIdx = (options.activeWatchlistCount + options.pendingMentions + m) % totalTitles;
    const titleId = `perf-title-${titleIdx}`;
    const mentionId = `perf-mention-dismissed-${m}`;
    stmts.push(
      rawDb
        .prepare(
          `INSERT OR IGNORE INTO source_mentions (
             id, source_id, title_id, season_id, item_guid, item_url,
             item_title, short_attribution, published_at, review_status
           ) VALUES (?, ?, ?, NULL, ?, 'https://feeds.example.com/ep', 'Episode', 'Mentioned', ?, 'pending')`,
        )
        .bind(mentionId, sourceId, titleId, `guid-d-${m}`, nowIso),
      rawDb
        .prepare(
          `INSERT OR IGNORE INTO user_mention_decisions (user_id, mention_id, review_status, decided_at)
           VALUES (?, ?, 'dismissed', ?)`,
        )
        .bind(userId, mentionId, nowIso),
    );
  }

  // Execute setup batches in chunks of 100 statements to keep Miniflare fast
  const batchChunkSize = 100;
  for (let i = 0; i < stmts.length; i += batchChunkSize) {
    await rawDb.batch(stmts.slice(i, i + batchChunkSize));
  }

  return {
    userId,
    activeWatchlistIds,
    inactiveWatchlistIds,
    activeTitleIds,
    historicalTitleIds,
    sourceId,
  };
}
