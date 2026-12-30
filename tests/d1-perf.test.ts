import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/api/routes';
import {
  createInstrumentedD1,
  D1_MAX_BOUND_PARAMS,
  D1_SAFE_PARAM_CHUNK_SIZE,
} from '../src/db/instrumented-db';
import { Repository } from '../src/db/repository';
import { RssSourceAdapter } from '../src/adapters/rss';
import { TmdbAdapter } from '../src/adapters/tmdb';
import { pollSourcesBatch } from '../src/jobs/refresh';
import { Env } from '../src/worker-env';
import {
  auditExecutedQueryPlans,
  checkBudgetFailures,
  createTestD1Guard,
  formatMetricsDiagnostic,
  seedScaledDataset,
} from './helpers/d1-guard';

const OWNER_ID = 'owner-legacy';

async function clearMutableTables() {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM user_mention_decisions'),
    env.DB.prepare('DELETE FROM user_sources'),
    env.DB.prepare('DELETE FROM source_mentions'),
    env.DB.prepare('DELETE FROM watchlist_order'),
    env.DB.prepare('DELETE FROM watchlist_items'),
    env.DB.prepare('DELETE FROM watchlist_view_preferences'),
    env.DB.prepare('DELETE FROM watchlist_shares'),
    env.DB.prepare('DELETE FROM availability'),
    env.DB.prepare('DELETE FROM seasons'),
    env.DB.prepare('DELETE FROM titles'),
    env.DB.prepare('DELETE FROM sources'),
    env.DB.prepare('DELETE FROM taste_preferences'),
    env.DB.prepare('DELETE FROM preferred_providers'),
    env.DB.prepare('DELETE FROM sessions'),
    env.DB.prepare('DELETE FROM email_otp_codes'),
    env.DB.prepare("DELETE FROM users WHERE id != 'owner-legacy'"),
  ]);
}

function makeTestEnv(db: D1Database): Env {
  return {
    DB: db,
    TMDB_READ_TOKEN: 'test-token',
    CF_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
    CF_ACCESS_AUD: 'aud-123',
    ALLOW_LOCAL_DEV_AUTH: 'false',
    OWNER_EMAIL: 'j@joshuahoover.com',
  };
}

const AUTH_HEADERS = {
  'Cf-Access-Jwt-Assertion': 'valid-jwt',
  'Content-Type': 'application/json',
  Origin: 'https://app.example.com',
};

describe('D1 Performance & Query Plan Guardrails (Miniflare D1)', () => {
  beforeEach(async () => {
    await clearMutableTables();
  });

  const app = createApp({
    jwtVerifier: async (token) =>
      token === 'valid-jwt' ? { email: 'j@joshuahoover.com', sub: 'owner-sub' } : null,
    now: () => new Date('2026-12-27T12:00:00Z'),
  });

  it('enforces indexed query plans and read/write budgets across hot API routes at scale with multiple users', async () => {
    const seeded = await seedScaledDataset(env.DB, {
      userId: OWNER_ID,
      activeWatchlistCount: 110,
      inactiveWatchlistCount: 60,
      unlistedHistoricalTitles: 130,
      pendingMentions: 25,
      dismissedMentions: 120,
      providersPerTitle: 4,
    });
    // Seed a second tenant with 110 active items to verify zero cross-tenant scans
    await seedScaledDataset(env.DB, {
      userId: 'other-tenant',
      activeWatchlistCount: 110,
      inactiveWatchlistCount: 40,
      unlistedHistoricalTitles: 0,
      pendingMentions: 0,
      dismissedMentions: 50,
      providersPerTitle: 4,
    });

    const guard = createTestD1Guard(env.DB);
    const testEnv = makeTestEnv(guard.db);

    // 1. GET /api/watchlist (active only, custom sort)
    guard.resetMetrics();
    const wlRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?groupBy=none&sort=custom', {
        headers: AUTH_HEADERS,
      }),
      testEnv,
    );
    expect(wlRes.status).toBe(200);
    const wlMetrics = guard.getMetrics();
    const wlAudit = await auditExecutedQueryPlans(env.DB, wlMetrics.queries);
    expect(wlAudit.checkedCount).toBeGreaterThanOrEqual(8);
    expect(wlAudit.violations, formatMetricsDiagnostic('GET /api/watchlist', wlMetrics)).toEqual([]);
    expect(
      checkBudgetFailures('GET /api/watchlist (110 active / 300 total titles, 2 tenants)', wlMetrics, {
        maxRoundTrips: 12,
        maxStatements: 14,
        maxRowsRead: 2500,
        maxRowsWritten: 0,
      }),
      formatMetricsDiagnostic('GET /api/watchlist', wlMetrics),
    ).toEqual([]);

    // 1b. GET /api/watchlist?view=watched (completed only, custom sort)
    guard.resetMetrics();
    const watchedRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?view=watched&groupBy=none&sort=custom', {
        headers: AUTH_HEADERS,
      }),
      testEnv,
    );
    expect(watchedRes.status).toBe(200);
    const watchedMetrics = guard.getMetrics();
    const watchedAudit = await auditExecutedQueryPlans(env.DB, watchedMetrics.queries);
    expect(watchedAudit.checkedCount).toBeGreaterThanOrEqual(8);
    expect(watchedAudit.violations, formatMetricsDiagnostic('GET /api/watchlist?view=watched', watchedMetrics)).toEqual([]);
    expect(
      checkBudgetFailures('GET /api/watchlist?view=watched (30 watched / 300 total titles)', watchedMetrics, {
        maxRoundTrips: 12,
        maxStatements: 12,
        maxRowsRead: 1300,
        maxRowsWritten: 0,
      }),
      formatMetricsDiagnostic('GET /api/watchlist?view=watched', watchedMetrics),
    ).toEqual([]);

    // 2. GET /api/inbox?status=pending
    guard.resetMetrics();
    const inboxRes = await app.fetch(
      new Request('https://app.example.com/api/inbox?status=pending', {
        headers: AUTH_HEADERS,
      }),
      testEnv,
    );
    expect(inboxRes.status).toBe(200);
    const inboxMetrics = guard.getMetrics();
    const inboxAudit = await auditExecutedQueryPlans(env.DB, inboxMetrics.queries);
    expect(inboxAudit.violations, formatMetricsDiagnostic('GET /api/inbox', inboxMetrics)).toEqual([]);
    expect(
      checkBudgetFailures('GET /api/inbox?status=pending', inboxMetrics, {
        maxRoundTrips: 10,
        maxStatements: 12,
        maxRowsRead: 1400,
        maxRowsWritten: 0,
      }),
      formatMetricsDiagnostic('GET /api/inbox', inboxMetrics),
    ).toEqual([]);

    // 3. GET /api/shared/watchlist/:token (indexed lookup of owner's queued/watching/completed only)
    const shareCreate = await app.fetch(
      new Request('https://app.example.com/api/watchlist/share', {
        method: 'POST',
        headers: AUTH_HEADERS,
      }),
      testEnv,
    );
    expect(shareCreate.status).toBe(200);
    const { token } = (await shareCreate.json()) as { token: string };

    guard.resetMetrics();
    const sharedRes = await app.fetch(
      new Request(`https://app.example.com/api/shared/watchlist/${token}`),
      testEnv,
    );
    expect(sharedRes.status).toBe(200);
    const sharedMetrics = guard.getMetrics();
    const sharedAudit = await auditExecutedQueryPlans(env.DB, sharedMetrics.queries);
    expect(
      sharedAudit.violations,
      formatMetricsDiagnostic('GET /api/shared/watchlist/:token', sharedMetrics),
    ).toEqual([]);
    expect(
      checkBudgetFailures('GET /api/shared/watchlist/:token', sharedMetrics, {
        maxRoundTrips: 12,
        maxStatements: 14,
        maxRowsRead: 3400,
        maxRowsWritten: 0,
      }),
      formatMetricsDiagnostic('GET /api/shared/watchlist/:token', sharedMetrics),
    ).toEqual([]);

    // 4. PATCH /api/watchlist/:id (single-row mutation should stay O(1))
    guard.resetMetrics();
    const patchRes = await app.fetch(
      new Request(`https://app.example.com/api/watchlist/${seeded.activeWatchlistIds[0]}`, {
        method: 'PATCH',
        headers: AUTH_HEADERS,
        body: JSON.stringify({ state: 'watching', user_rating: 4.5 }),
      }),
      testEnv,
    );
    expect(patchRes.status).toBe(200);
    const patchMetrics = guard.getMetrics();
    const patchAudit = await auditExecutedQueryPlans(env.DB, patchMetrics.queries);
    expect(patchAudit.violations).toEqual([]);
    expect(
      checkBudgetFailures('PATCH /api/watchlist/:id', patchMetrics, {
        maxRoundTrips: 5,
        maxStatements: 5,
        maxRowsRead: 20,
        maxRowsWritten: 10,
      }),
      formatMetricsDiagnostic('PATCH /api/watchlist/:id', patchMetrics),
    ).toEqual([]);

    // 5. GET /api/preferences
    guard.resetMetrics();
    const prefRes = await app.fetch(
      new Request('https://app.example.com/api/preferences', {
        headers: AUTH_HEADERS,
      }),
      testEnv,
    );
    expect(prefRes.status).toBe(200);
    const prefMetrics = guard.getMetrics();
    const prefAudit = await auditExecutedQueryPlans(env.DB, prefMetrics.queries);
    expect(prefAudit.violations).toEqual([]);
    expect(
      checkBudgetFailures('GET /api/preferences', prefMetrics, {
        maxRoundTrips: 3,
        maxStatements: 3,
        maxRowsRead: 50,
        maxRowsWritten: 0,
      }),
    ).toEqual([]);
  });

  it('keeps active watchlist reads and due-media queries insulated from historical table bloat', async () => {
    // Baseline: 30 active items, 10 inactive, 10 unlisted historical
    await seedScaledDataset(env.DB, {
      activeWatchlistCount: 30,
      inactiveWatchlistCount: 10,
      unlistedHistoricalTitles: 10,
      pendingMentions: 10,
      dismissedMentions: 10,
      providersPerTitle: 4,
    });

    const guard = createTestD1Guard(env.DB);
    const repo = new Repository(guard.db);
    const testEnv = makeTestEnv(guard.db);

    guard.resetMetrics();
    const baselineRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?groupBy=none&sort=custom', {
        headers: AUTH_HEADERS,
      }),
      testEnv,
    );
    expect(baselineRes.status).toBe(200);
    const baselineWatchlist = guard.getMetrics();

    // Add 200 MORE unlisted historical titles (200 seasons + 800 availability rows)
    const nowIso = '2026-12-27T12:00:00Z';
    const bloatStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 200; i++) {
      const titleId = `bloat-title-${i}`;
      const isSeries = i % 2 === 0;
      bloatStmts.push(
        env.DB.prepare(
          `INSERT INTO titles (
             id, media_type, tmdb_id, name, release_year, release_date,
             overview_short, poster_path, genres_json, vote_average, vote_count,
             sync_status, last_checked_at, last_changed_at, next_check_at, created_at
           ) VALUES (?, ?, ?, ?, 2025, '2025-01-01', 'Bloat', NULL, '["Drama"]', 7.0, 500, 'ok', ?, ?, '2027-06-01T00:00:00Z', ?)`,
        ).bind(titleId, isSeries ? 'series' : 'movie', 800000 + i, `Bloat ${i}`, nowIso, nowIso, nowIso),
      );
      let seasonId: string | null = null;
      if (isSeries) {
        seasonId = `bloat-season-${i}`;
        bloatStmts.push(
          env.DB.prepare(
            `INSERT INTO seasons (
               id, title_id, season_number, episode_count, premiere_date, finale_date,
               date_confidence, part_summary, status, sync_status,
               last_checked_at, last_changed_at, next_check_at
             ) VALUES (?, ?, 1, 10, '2025-01-01', '2025-03-01', 'confirmed', NULL, 'complete', 'ok', ?, ?, '2027-06-01T00:00:00Z')`,
          ).bind(seasonId, titleId, nowIso, nowIso),
        );
      }
      for (const providerId of ['netflix', 'hulu', 'max', 'apple_tv_plus']) {
        bloatStmts.push(
          env.DB.prepare(
            `INSERT INTO availability (
               id, title_id, season_id, provider_id, region, monetization_type,
               availability_scope, sync_status, miss_count, last_verified_at
             ) VALUES (?, ?, ?, ?, 'US', 'subscription_base', ?, 'ok', 0, ?)`,
          ).bind(`bloat-avail-${i}-${providerId}`, titleId, seasonId, providerId, isSeries ? 'season' : 'movie', nowIso),
        );
      }
    }
    for (let i = 0; i < bloatStmts.length; i += 100) {
      await env.DB.batch(bloatStmts.slice(i, i + 100));
    }

    // Active watchlist reads must be COMPLETELY unaffected by 200 unlisted titles / 800 availability rows
    guard.resetMetrics();
    const afterBloatRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?groupBy=none&sort=custom', {
        headers: AUTH_HEADERS,
      }),
      testEnv,
    );
    expect(afterBloatRes.status).toBe(200);
    const afterBloatWatchlist = guard.getMetrics();
    expect(
      afterBloatWatchlist.rowsRead - baselineWatchlist.rowsRead,
      `Active watchlist rowsRead grew from ${baselineWatchlist.rowsRead} to ${afterBloatWatchlist.rowsRead} after adding 1200+ unlisted historical rows — possible full table scan regression`,
    ).toBeLessThanOrEqual(10);
    expect(afterBloatWatchlist.roundTrips).toBe(baselineWatchlist.roundTrips);

    // Due media queries must stop at LIMIT via indexes, NOT scan the 200+ future rows
    guard.resetMetrics();
    const dueSeasons = await repo.listDueSeasons(nowIso, 6);
    const dueMovies = await repo.listDueMovies(nowIso, 6);
    expect(dueSeasons.length).toBeGreaterThan(0);
    expect(dueMovies.length).toBeGreaterThan(0);
    const dueMetrics = guard.getMetrics();
    const dueAudit = await auditExecutedQueryPlans(env.DB, dueMetrics.queries);
    expect(dueAudit.violations, formatMetricsDiagnostic('listDueSeasons+listDueMovies', dueMetrics)).toEqual([]);
    expect(
      checkBudgetFailures('listDueSeasons + listDueMovies (with 200+ future titles)', dueMetrics, {
        maxRoundTrips: 3,
        maxStatements: 4,
        maxRowsRead: 80,
        maxRowsWritten: 0,
      }),
      formatMetricsDiagnostic('listDueSeasons+listDueMovies', dueMetrics),
    ).toEqual([]);
  });

  it('prevents write amplification and enforces D1 100-param chunking on bulk order and provider updates', async () => {
    const seeded = await seedScaledDataset(env.DB, {
      activeWatchlistCount: 120,
      inactiveWatchlistCount: 0,
      unlistedHistoricalTitles: 0,
      pendingMentions: 0,
      dismissedMentions: 0,
      providersPerTitle: 2,
    });

    const guard = createTestD1Guard(env.DB);
    const repo = new Repository(guard.db);
    const testEnv = makeTestEnv(guard.db);

    // 1. Swapping 2 adjacent items in a 120-item watchlist: chunked validation (<=90 params) + O(1) diff writes
    guard.resetMetrics();
    const swapped = [...seeded.activeWatchlistIds];
    [swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!];
    const swapRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist/order', {
        method: 'PUT',
        headers: AUTH_HEADERS,
        body: JSON.stringify({ item_ids: swapped }),
      }),
      testEnv,
    );
    expect(swapRes.status).toBe(200);
    const swapMetrics = guard.getMetrics();
    const swapAudit = await auditExecutedQueryPlans(env.DB, swapMetrics.queries);
    expect(swapAudit.violations).toEqual([]);
    expect(
      checkBudgetFailures('PUT /api/watchlist/order (2-item swap of 120)', swapMetrics, {
        maxRoundTrips: 4,
        maxStatements: 6,
        maxRowsWritten: 8,
        maxBoundParams: D1_SAFE_PARAM_CHUNK_SIZE,
      }),
      formatMetricsDiagnostic('PUT /api/watchlist/order swap', swapMetrics),
    ).toEqual([]);

    // 2. Saving identical order again must write ZERO rows
    guard.resetMetrics();
    const noopOrderRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist/order', {
        method: 'PUT',
        headers: AUTH_HEADERS,
        body: JSON.stringify({ item_ids: swapped }),
      }),
      testEnv,
    );
    expect(noopOrderRes.status).toBe(200);
    const noopOrderMetrics = guard.getMetrics();
    expect(noopOrderMetrics.rowsWritten).toBe(0);
    expect(noopOrderMetrics.roundTrips).toBeLessThanOrEqual(3);

    // 3. Preferred providers: initial save, 1-item diff swap, and no-op save
    const prefIds = ['netflix', 'hulu', 'max', 'apple_tv_plus', 'disney_plus', 'prime_video'];
    await repo.savePreferredProviders(OWNER_ID, prefIds, '2026-12-27T12:00:00Z');

    guard.resetMetrics();
    const swappedPrefs = ['hulu', 'netflix', 'max', 'apple_tv_plus', 'disney_plus', 'prime_video'];
    const prefSwapRes = await app.fetch(
      new Request('https://app.example.com/api/preferred-providers', {
        method: 'PUT',
        headers: AUTH_HEADERS,
        body: JSON.stringify({ provider_ids: swappedPrefs }),
      }),
      testEnv,
    );
    expect(prefSwapRes.status).toBe(200);
    const prefSwapMetrics = guard.getMetrics();
    expect(
      checkBudgetFailures('PUT /api/preferred-providers (2-item swap)', prefSwapMetrics, {
        maxRoundTrips: 4,
        maxRowsWritten: 8,
      }),
      formatMetricsDiagnostic('PUT /api/preferred-providers swap', prefSwapMetrics),
    ).toEqual([]);

    guard.resetMetrics();
    const prefNoopRes = await app.fetch(
      new Request('https://app.example.com/api/preferred-providers', {
        method: 'PUT',
        headers: AUTH_HEADERS,
        body: JSON.stringify({ provider_ids: swappedPrefs }),
      }),
      testEnv,
    );
    expect(prefNoopRes.status).toBe(200);
    expect(guard.getMetrics().rowsWritten).toBe(0);

    // 4. findMissingProviderId with >100 IDs must stay safely chunked under D1's 100-param limit
    const manyProviderIds = Array.from({ length: 125 }, (_, i) => `fake-provider-${i}`);
    guard.resetMetrics();
    const missingProvider = await repo.findMissingProviderId(['netflix', ...manyProviderIds]);
    expect(missingProvider).toBe('fake-provider-0');
    const providerChunkMetrics = guard.getMetrics();
    expect(providerChunkMetrics.maxBoundParams).toBeLessThanOrEqual(D1_SAFE_PARAM_CHUNK_SIZE);
    expect(providerChunkMetrics.roundTrips).toBe(1);
  });

  it('batches availability sync writes and avoids redundant title/season reads during RSS polling', async () => {
    const seeded = await seedScaledDataset(env.DB, {
      activeWatchlistCount: 10,
      inactiveWatchlistCount: 0,
      unlistedHistoricalTitles: 40,
      pendingMentions: 0,
      dismissedMentions: 0,
      providersPerTitle: 2,
    });

    const guard = createTestD1Guard(env.DB);
    const repo = new Repository(guard.db);

    // 1. syncAvailabilityOk with 8 providers must batch into O(1) round trips (not 17+ sequential queries!)
    guard.resetMetrics();
    await repo.syncAvailabilityOk(
      seeded.activeTitleIds[0]!,
      null,
      [
        { tmdbProviderId: 8, name: 'Netflix', monetizationType: 'subscription_base', availabilityScope: 'movie' },
        { tmdbProviderId: 15, name: 'Hulu', monetizationType: 'subscription_base', availabilityScope: 'movie' },
        { tmdbProviderId: 1899, name: 'Max', monetizationType: 'subscription_base', availabilityScope: 'movie' },
        { tmdbProviderId: 350, name: 'Apple TV+', monetizationType: 'subscription_base', availabilityScope: 'movie' },
        { tmdbProviderId: 337, name: 'Disney+', monetizationType: 'subscription_base', availabilityScope: 'movie' },
        { tmdbProviderId: 9, name: 'Prime Video', monetizationType: 'subscription_base', availabilityScope: 'movie' },
        { tmdbProviderId: 386, name: 'Peacock', monetizationType: 'subscription_base', availabilityScope: 'movie' },
        { tmdbProviderId: 531, name: 'Paramount+', monetizationType: 'subscription_base', availabilityScope: 'movie' },
      ],
      '2026-12-27T13:00:00Z',
    );
    const syncMetrics = guard.getMetrics();
    const syncAudit = await auditExecutedQueryPlans(env.DB, syncMetrics.queries);
    expect(syncAudit.violations).toEqual([]);
    expect(
      checkBudgetFailures('syncAvailabilityOk (8 providers)', syncMetrics, {
        maxRoundTrips: 3,
        maxRowsRead: 80,
      }),
      formatMetricsDiagnostic('syncAvailabilityOk', syncMetrics),
    ).toEqual([]);

    // 2. syncAvailabilityOkEmpty with 8 active rows must batch updates into 1 write round trip (2 total)
    guard.resetMetrics();
    await repo.syncAvailabilityOkEmpty(seeded.activeTitleIds[0]!, null);
    const emptySyncMetrics = guard.getMetrics();
    expect(
      checkBudgetFailures('syncAvailabilityOkEmpty (8 rows)', emptySyncMetrics, {
        maxRoundTrips: 2,
      }),
      formatMetricsDiagnostic('syncAvailabilityOkEmpty', emptySyncMetrics),
    ).toEqual([]);

    // 3. pollSourcesBatch on 304 Not Modified must NOT touch `titles` or `providers` at all
    guard.resetMetrics();
    await pollSourcesBatch(
      repo,
      new RssSourceAdapter(async () => new Response(null, { status: 304 })),
      new TmdbAdapter('tok', async () => new Response('{}', { status: 404 })),
      { now: new Date('2026-12-27T12:00:00Z'), maxTmdbLookups: 0 },
    );
    const notModMetrics = guard.getMetrics();
    expect(notModMetrics.queries.some((q) => q.sql.includes('FROM titles'))).toBe(false);
    expect(notModMetrics.roundTrips).toBeLessThanOrEqual(2);
    expect(notModMetrics.rowsRead).toBeLessThanOrEqual(10);

    // 4. pollSourcesBatch with repeated mentions of the same series caches getLatestSeasonForTitle
    await env.DB.prepare('UPDATE sources SET next_check_at = ? WHERE id = ?')
      .bind('2026-12-26T00:00:00Z', seeded.sourceId)
      .run();

    guard.resetMetrics();
    await pollSourcesBatch(
      repo,
      new RssSourceAdapter(
        async () =>
          new Response(
            `<rss><channel>
               <item><guid>g-1</guid><title>"Perf Title 0" Review</title><link>https://feeds.example.com/1</link></item>
               <item><guid>g-2</guid><title>"Perf Title 0" Recap</title><link>https://feeds.example.com/2</link></item>
               <item><guid>g-3</guid><title>"Perf Title 0" Finale</title><link>https://feeds.example.com/3</link></item>
             </channel></rss>`,
            { status: 200 },
          ),
      ),
      new TmdbAdapter('tok', async () => new Response('{}', { status: 404 })),
      { now: new Date('2026-12-27T12:00:00Z'), maxTmdbLookups: 0 },
    );
    const repeatPollMetrics = guard.getMetrics();
    const seasonLookups = repeatPollMetrics.queries.filter((q) =>
      q.sql.includes('FROM seasons WHERE title_id = ?'),
    );
    expect(seasonLookups.length).toBeLessThanOrEqual(1);
    expect(
      repeatPollMetrics.queries.some((q) => q.sql.includes('SELECT * FROM titles')),
    ).toBe(false);
  });

  it('throws on >100 bound params when enforceParamLimit is enabled and emits structured warnings on threshold breaches', async () => {
    const strict = createInstrumentedD1(env.DB, { enforceParamLimit: true });
    const tooMany = Array.from({ length: D1_MAX_BOUND_PARAMS + 1 }, (_, i) => `id-${i}`);
    const placeholders = tooMany.map(() => '?').join(', ');

    expect(() =>
      strict.db
        .prepare(`SELECT id FROM watchlist_items WHERE id IN (${placeholders})`)
        .bind(...tooMany),
    ).toThrow(/D1 bound parameter limit exceeded/);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const telemetry = createInstrumentedD1(env.DB);
      await telemetry.db.prepare('SELECT id FROM providers').all();
      const warned = telemetry.warnIfExceeded(
        { method: 'GET', path: '/api/test' },
        { rowsRead: 1, rowsWritten: 10, roundTrips: 10, sqlDurationMs: 1000 },
      );
      expect(warned).toBe(true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.parse(String(warnSpy.mock.calls[0]?.[0])) as {
        event: string;
        breached: string[];
        path: string;
      };
      expect(logged.event).toBe('d1_perf_warning');
      expect(logged.path).toBe('/api/test');
      expect(logged.breached.some((b) => b.startsWith('rowsRead('))).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
