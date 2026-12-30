import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/routes';
import { TmdbAdapter } from '../src/adapters/tmdb';
import { RssSourceAdapter } from '../src/adapters/rss';
import { Env } from '../src/worker-env';
import tvAiringFixture from './fixtures/tmdb_tv_airing.json';
import movieFixture from './fixtures/tmdb_movie.json';
import rssPodcastXml from './fixtures/rss_podcast_feed.xml?raw';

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
    env.DB.prepare("UPDATE users SET display_name = 'Joshua', password_hash = NULL, role = 'admin' WHERE id = 'owner-legacy'"),
  ]);
}

function makeTestEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: env.DB,
    TMDB_READ_TOKEN: 'test-token',
    CF_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
    CF_ACCESS_AUD: 'aud-123',
    ALLOW_LOCAL_DEV_AUTH: 'false',
    OWNER_EMAIL: 'j@joshuahoover.com',
    ...overrides,
  };
}

function makeMockTmdbFetch(): typeof fetch {
  return async (input) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/search/multi')) {
      return new Response(
        JSON.stringify({
          results: [
            { id: 95396, media_type: 'tv', name: 'Severance', first_air_date: '2022-02-18' },
            { id: 693134, media_type: 'movie', title: 'Dune: Part Two', release_date: '2024-02-27' },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes('/tv/95396/season/2')) {
      return new Response(JSON.stringify(tvAiringFixture.season2), { status: 200 });
    }
    if (url.includes('/tv/95396?')) {
      return new Response(JSON.stringify(tvAiringFixture.series), { status: 200 });
    }
    if (url.includes('/movie/693134?')) {
      return new Response(JSON.stringify(movieFixture), { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  };
}

describe('API Routes & Auth (Miniflare D1)', () => {
  beforeEach(async () => {
    await clearMutableTables();
  });

  const app = createApp({
    createTmdb: () => new TmdbAdapter('test-token', makeMockTmdbFetch()),
    createRss: () =>
      new RssSourceAdapter(async () => new Response(rssPodcastXml, { status: 200 })),
    jwtVerifier: async (token) =>
      token === 'valid-jwt' ? { email: 'j@joshuahoover.com', sub: 'owner-sub' } : null,
    now: () => new Date('2026-12-26T12:00:00Z'),
  });

  it('allows /health without auth and returns 401 on unauthenticated /api/*', async () => {
    const testEnv = makeTestEnv();
    const health = await app.fetch(new Request('https://app.example.com/health'), testEnv);
    expect(health.status).toBe(200);

    const unauth = await app.fetch(
      new Request('https://app.example.com/api/watchlist'),
      testEnv,
    );
    expect(unauth.status).toBe(401);

    // Rejects ALLOW_LOCAL_DEV_AUTH=true on non-localhost host
    const prodBypassAttempt = await app.fetch(
      new Request('https://app.example.com/api/watchlist'),
      makeTestEnv({ ALLOW_LOCAL_DEV_AUTH: 'true' }),
    );
    expect(prodBypassAttempt.status).toBe(401);

    // Allows ALLOW_LOCAL_DEV_AUTH=true strictly on localhost
    const localOk = await app.fetch(
      new Request('http://localhost:8787/api/watchlist'),
      makeTestEnv({ ALLOW_LOCAL_DEV_AUTH: 'true' }),
    );
    expect(localOk.status).toBe(200);
  });

  it('supports preview, quick-add, providers list, seed_title hydration, and pure-DB watchlist grouping', async () => {
    const testEnv = makeTestEnv();
    const authHeaders = {
      'Cf-Access-Jwt-Assertion': 'valid-jwt',
      'Content-Type': 'application/json',
      Origin: 'https://app.example.com',
    };

    // 1. Preview without writing to D1
    const previewRes = await app.fetch(
      new Request('https://app.example.com/api/titles/series/95396/preview', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      preview: { name: string; season: { finaleDate: string; dateConfidence: string } };
    };
    expect(previewJson.preview.name).toBe('Severance');
    expect(previewJson.preview.season.finaleDate).toBe('2027-01-08');
    expect(previewJson.preview.season.dateConfidence).toBe('confirmed');

    // 2. Hydrate seed_title preference (movie not on watchlist)
    const prefRes = await app.fetch(
      new Request('https://app.example.com/api/preferences', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          pref_type: 'seed_title',
          tmdb_id: 693134,
          media_type: 'movie',
        }),
      }),
      testEnv,
    );
    expect(prefRes.status).toBe(201);

    // 3. Add series to watchlist
    const addRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ tmdb_id: 95396, media_type: 'series', notes: 'Wait for finale' }),
      }),
      testEnv,
    );
    expect(addRes.status).toBe(201);

    // Duplicate add returns 409
    const dupRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ tmdb_id: 95396, media_type: 'series' }),
      }),
      testEnv,
    );
    expect(dupRes.status).toBe(409);

    // 4. GET /api/providers returns seeded list
    const providersRes = await app.fetch(
      new Request('https://app.example.com/api/providers', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(providersRes.status).toBe(200);
    const providersJson = (await providersRes.json()) as { providers: unknown[] };
    expect(providersJson.providers.length).toBeGreaterThanOrEqual(17);

    // 5. GET /api/watchlist grouped by end_date
    const listRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?groupBy=end_date&sort=score', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      groups: Array<{
        label: string;
        items: Array<{ name: string; posterPath: string | null; score: { score: number } }>;
      }>;
    };
    expect(listJson.groups).toHaveLength(1);
    expect(listJson.groups[0]?.label).toBe('Finishes Within 30 Days');
    expect(listJson.groups[0]?.items[0]?.name).toBe('Severance');
    expect(listJson.groups[0]?.items[0]?.posterPath).toBe('/lFf6LLrQjYldcZItzOkGmMMigP7.jpg');
  });

  it('rejects SSRF feed_url on POST /api/sources and approves inbox mentions into watchlist', async () => {
    const testEnv = makeTestEnv();
    const authHeaders = {
      'Cf-Access-Jwt-Assertion': 'valid-jwt',
      'Content-Type': 'application/json',
      Origin: 'https://app.example.com',
    };

    const badSource = await app.fetch(
      new Request('https://app.example.com/api/sources', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'Evil',
          feed_url: 'http://127.0.0.1/feed.xml',
          source_type: 'podcast',
        }),
      }),
      testEnv,
    );
    expect(badSource.status).toBe(400);

    const goodSource = await app.fetch(
      new Request('https://app.example.com/api/sources', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'The Watch',
          feed_url: 'https://feeds.example.com/watch.xml',
          source_type: 'podcast',
          trust_weight: 16,
        }),
      }),
      testEnv,
    );
    expect(goodSource.status).toBe(201);

    const refreshRes = await app.fetch(
      new Request('https://app.example.com/api/admin/refresh', {
        method: 'POST',
        headers: authHeaders,
      }),
      testEnv,
    );
    expect(refreshRes.status).toBe(200);

    const inboxRes = await app.fetch(
      new Request('https://app.example.com/api/inbox?status=pending', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    const inboxJson = (await inboxRes.json()) as { items: Array<{ id: string }> };
    expect(inboxJson.items.length).toBeGreaterThanOrEqual(1);

    const approveRes = await app.fetch(
      new Request(`https://app.example.com/api/inbox/${inboxJson.items[0]!.id}/decision`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ decision: 'approved' }),
      }),
      testEnv,
    );
    expect(approveRes.status).toBe(200);
  });

  it('allows creating and listing web_page sources via /api/sources', async () => {
    const testEnv = makeTestEnv();
    const authHeaders = {
      'Cf-Access-Jwt-Assertion': 'valid-jwt',
      'Content-Type': 'application/json',
      Origin: 'https://app.example.com',
    };

    const createRes = await app.fetch(
      new Request('https://app.example.com/api/sources', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'Vulture Best TV',
          feed_url: 'https://www.vulture.com/article/best-tv-shows.html',
          source_type: 'web_page',
          trust_weight: 14,
        }),
      }),
      testEnv,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { source: { source_type: string } };
    expect(created.source.source_type).toBe('web_page');
  });

  it('loads large watchlists with constant D1 queries instead of N+1 queries', async () => {
    const nowIso = '2026-12-26T12:00:00Z';
    const stmts: D1PreparedStatement[] = [];

    for (let i = 1; i <= 60; i++) {
      const isSeries = i % 2 === 0;
      const titleId = `title-${i}`;
      const seasonId = isSeries ? `season-${i}` : null;
      const wlId = `wl-${i}`;
      const availId = `avail-${i}`;

      stmts.push(
        env.DB.prepare(
          `INSERT INTO titles (id, media_type, tmdb_id, name, release_year, release_date, overview_short, genres_json, vote_average, vote_count, sync_status, last_checked_at, created_at)
           VALUES (?, ?, ?, ?, 2026, '2026-06-01', NULL, '["Drama"]', 7.5, 200, 'ok', ?, ?)`,
        ).bind(titleId, isSeries ? 'series' : 'movie', 50000 + i, `Bulk Title ${i}`, nowIso, nowIso),
      );

      if (seasonId) {
        stmts.push(
          env.DB.prepare(
            `INSERT INTO seasons (id, title_id, season_number, episode_count, premiere_date, finale_date, date_confidence, part_summary, status, sync_status, last_checked_at, next_check_at)
             VALUES (?, ?, 1, 8, '2026-12-01', '2027-01-19', 'confirmed', NULL, 'airing', 'ok', ?, '2026-12-27T12:00:00Z')`,
          ).bind(seasonId, titleId, nowIso),
        );
      }

      stmts.push(
        env.DB.prepare(
          `INSERT INTO availability (id, title_id, season_id, provider_id, region, monetization_type, availability_scope, sync_status, miss_count, last_verified_at)
           VALUES (?, ?, ?, 'netflix', 'US', 'subscription_base', ?, 'ok', 0, ?)`,
        ).bind(availId, titleId, seasonId, isSeries ? 'season' : 'movie', nowIso),
      );

      stmts.push(
        env.DB.prepare(
          `INSERT INTO watchlist_items (id, user_id, title_id, season_id, state, user_rating, provider_override_id, notes, added_at, updated_at)
           VALUES (?, ?, ?, ?, 'queued', NULL, NULL, NULL, ?, ?)`,
        ).bind(wlId, OWNER_ID, titleId, seasonId, nowIso, nowIso),
      );
    }

    await env.DB.batch(stmts);

    let prepareCount = 0;
    const countingDb = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === 'prepare') {
          return (...args: Parameters<D1Database['prepare']>) => {
            prepareCount += 1;
            return target.prepare(...args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const listRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?groupBy=service&sort=score', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      makeTestEnv({ DB: countingDb }),
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      groups: Array<{ items: unknown[] }>;
    };
    const totalItems = listJson.groups.reduce((sum, g) => sum + g.items.length, 0);
    expect(totalItems).toBe(60);
    // Constant query count (1 auth + 4 watchlist + 5 scoring = 10), never scaling with N
    expect(prepareCount).toBeLessThanOrEqual(12);
  });

  it('persists custom per-group watchlist order and applies it by default', async () => {
    const testEnv = makeTestEnv();
    const authHeaders = {
      'Cf-Access-Jwt-Assertion': 'valid-jwt',
      'Content-Type': 'application/json',
      Origin: 'https://app.example.com',
    };
    const nowIso = '2026-12-26T12:00:00Z';

    // Seed 3 movies on both netflix and hulu
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO titles (id, media_type, tmdb_id, name, release_year, release_date, overview_short, genres_json, vote_average, vote_count, sync_status, last_checked_at, last_changed_at, next_check_at, created_at)
         VALUES
           ('t-1', 'movie', 1001, 'Alpha', 2026, '2026-01-01', NULL, '["Drama"]', 9.0, 100, 'ok', ?, NULL, ?, ?),
           ('t-2', 'movie', 1002, 'Beta', 2026, '2026-01-01', NULL, '["Drama"]', 7.0, 100, 'ok', ?, NULL, ?, ?),
           ('t-3', 'movie', 1003, 'Gamma', 2026, '2026-01-01', NULL, '["Drama"]', 8.0, 100, 'ok', ?, NULL, ?, ?)`,
      ).bind(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso),
      env.DB.prepare(
        `INSERT INTO availability (id, title_id, season_id, provider_id, region, monetization_type, availability_scope, sync_status, miss_count, last_verified_at)
         VALUES
           ('a-1n', 't-1', NULL, 'netflix', 'US', 'subscription_base', 'movie', 'ok', 0, ?),
           ('a-2n', 't-2', NULL, 'netflix', 'US', 'subscription_base', 'movie', 'ok', 0, ?),
           ('a-3n', 't-3', NULL, 'netflix', 'US', 'subscription_base', 'movie', 'ok', 0, ?),
           ('a-1h', 't-1', NULL, 'hulu', 'US', 'subscription_base', 'movie', 'ok', 0, ?),
           ('a-2h', 't-2', NULL, 'hulu', 'US', 'subscription_base', 'movie', 'ok', 0, ?),
           ('a-3h', 't-3', NULL, 'hulu', 'US', 'subscription_base', 'movie', 'ok', 0, ?)`,
      ).bind(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso),
      env.DB.prepare(
        `INSERT INTO watchlist_items (id, user_id, title_id, season_id, state, user_rating, provider_override_id, notes, added_at, updated_at)
         VALUES
           ('w-1', 'owner-legacy', 't-1', NULL, 'queued', NULL, NULL, NULL, ?, ?),
           ('w-2', 'owner-legacy', 't-2', NULL, 'queued', NULL, NULL, NULL, ?, ?),
           ('w-3', 'owner-legacy', 't-3', NULL, 'queued', NULL, NULL, NULL, ?, ?)`,
      ).bind(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso),
    ]);

    // Invalid groupBy query parameter rejected
    const badGroupQuery = await app.fetch(
      new Request('https://app.example.com/api/watchlist?groupBy=invalid', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(badGroupQuery.status).toBe(400);

    // Invalid item_ids rejected
    const badPayload = await app.fetch(
      new Request('https://app.example.com/api/watchlist/order', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ item_ids: [''] }),
      }),
      testEnv,
    );
    expect(badPayload.status).toBe(400);

    // Unknown watchlist item ID rejected
    const badItem = await app.fetch(
      new Request('https://app.example.com/api/watchlist/order', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ item_ids: ['w-missing'] }),
      }),
      testEnv,
    );
    expect(badItem.status).toBe(400);

    // Save global custom order across the watchlist
    const saveGlobal = await app.fetch(
      new Request('https://app.example.com/api/watchlist/order', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          item_ids: ['w-2', 'w-3', 'w-1'],
        }),
      }),
      testEnv,
    );
    expect(saveGlobal.status).toBe(200);

    // GET /api/watchlist?groupBy=none returns one deduplicated group in global order with globalRank
    const noneRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?groupBy=none', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(noneRes.status).toBe(200);
    const noneJson = (await noneRes.json()) as {
      groups: Array<{ key: string; label: string; items: Array<{ id: string; globalRank: number }> }>;
    };
    expect(noneJson.groups).toHaveLength(1);
    expect(noneJson.groups[0]?.key).toBe('all');
    expect(noneJson.groups[0]?.items.map((i) => [i.id, i.globalRank])).toEqual([
      ['w-2', 1],
      ['w-3', 2],
      ['w-1', 3],
    ]);

    // GET /api/watchlist?groupBy=service applies the same global order and globalRank within each group
    const defaultRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?groupBy=service', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(defaultRes.status).toBe(200);
    const defaultJson = (await defaultRes.json()) as {
      groups: Array<{ key: string; items: Array<{ id: string; globalRank: number }> }>;
    };
    expect(
      defaultJson.groups.find((g) => g.key === 'netflix')?.items.map((i) => [i.id, i.globalRank]),
    ).toEqual([
      ['w-2', 1],
      ['w-3', 2],
      ['w-1', 3],
    ]);
    expect(
      defaultJson.groups.find((g) => g.key === 'hulu')?.items.map((i) => [i.id, i.globalRank]),
    ).toEqual([
      ['w-2', 1],
      ['w-3', 2],
      ['w-1', 3],
    ]);

    // Subset reorder (only w-1 and w-2 submitted) swaps their global slots while keeping w-3 in slot 1
    const subsetRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist/order', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          item_ids: ['w-1', 'w-2'],
        }),
      }),
      testEnv,
    );
    expect(subsetRes.status).toBe(200);
    const subsetJson = (await subsetRes.json()) as { item_ids: string[] };
    expect(subsetJson.item_ids).toEqual(['w-1', 'w-3', 'w-2']);

    // Score sort still overrides custom order when explicitly chosen
    const scoreRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?groupBy=service&sort=score', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    const scoreJson = (await scoreRes.json()) as {
      groups: Array<{ key: string; items: Array<{ id: string }> }>;
    };
    expect(scoreJson.groups.find((g) => g.key === 'netflix')?.items.map((i) => i.id)).toEqual([
      'w-1',
      'w-3',
      'w-2',
    ]);

    // Cross-origin PUT is rejected by CSRF protection
    const csrfRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist/order', {
        method: 'PUT',
        headers: { ...authHeaders, Origin: 'https://evil.example.com' },
        body: JSON.stringify({
          item_ids: ['w-1', 'w-2'],
        }),
      }),
      testEnv,
    );
    expect(csrfRes.status).toBe(403);
  });

  it('manages ordered preferred providers, auto-selects on add/approve, falls back if unmatched, and leaves existing assignments untouched', async () => {
    const testEnv = makeTestEnv();
    const authHeaders = {
      'Cf-Access-Jwt-Assertion': 'valid-jwt',
      'Content-Type': 'application/json',
      Origin: 'https://app.example.com',
    };

    // Reject unknown provider ID
    const badRes = await app.fetch(
      new Request('https://app.example.com/api/preferred-providers', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ provider_ids: ['does_not_exist'] }),
      }),
      testEnv,
    );
    expect(badRes.status).toBe(400);

    // Set preferred order: Paramount+ > Apple TV+ > Max
    const saveRes = await app.fetch(
      new Request('https://app.example.com/api/preferred-providers', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ provider_ids: ['paramount_plus', 'apple_tv_plus', 'max'] }),
      }),
      testEnv,
    );
    expect(saveRes.status).toBe(200);
    const saveJson = (await saveRes.json()) as { provider_ids: string[] };
    expect(saveJson.provider_ids).toEqual(['paramount_plus', 'apple_tv_plus', 'max']);

    // GET returns ordered provider objects
    const getRes = await app.fetch(
      new Request('https://app.example.com/api/preferred-providers', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      preferredProviders: Array<{ id: string; canonicalName: string }>;
    };
    expect(getJson.preferredProviders.map((p) => p.id)).toEqual([
      'paramount_plus',
      'apple_tv_plus',
      'max',
    ]);

    // Add Severance (available on Apple TV+) -> selects apple_tv_plus
    const addSeriesRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ tmdb_id: 95396, media_type: 'series' }),
      }),
      testEnv,
    );
    expect(addSeriesRes.status).toBe(201);
    const addSeriesJson = (await addSeriesRes.json()) as {
      item: { id: string; provider_override_id: string | null };
    };
    expect(addSeriesJson.item.provider_override_id).toBe('apple_tv_plus');

    // Change preferred list to exclude apple_tv_plus -> existing watchlist item stays on apple_tv_plus
    await app.fetch(
      new Request('https://app.example.com/api/preferred-providers', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ provider_ids: ['netflix', 'hulu'] }),
      }),
      testEnv,
    );

    const existingRow = await env.DB.prepare(
      'SELECT provider_override_id FROM watchlist_items WHERE id = ?',
    )
      .bind(addSeriesJson.item.id)
      .first<{ provider_override_id: string | null }>();
    expect(existingRow?.provider_override_id).toBe('apple_tv_plus');

    // Add Dune: Part Two (on Max, not in [netflix, hulu]) -> falls back to null ("Auto provider")
    const addMovieRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ tmdb_id: 693134, media_type: 'movie' }),
      }),
      testEnv,
    );
    expect(addMovieRes.status).toBe(201);
    const addMovieJson = (await addMovieRes.json()) as {
      item: { id: string; provider_override_id: string | null };
    };
    expect(addMovieJson.item.provider_override_id).toBeNull();

    // Inbox approve also uses preferred providers in order
    await env.DB.prepare(
      `INSERT INTO titles (id, media_type, tmdb_id, name, release_year, release_date, overview_short, genres_json, vote_average, vote_count, sync_status, created_at)
       VALUES ('t-inbox', 'movie', 7777, 'Inbox Pick', 2026, '2026-08-01', NULL, '["Drama"]', 8.0, 200, 'ok', '2026-12-26T00:00:00Z')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO availability (id, title_id, season_id, provider_id, region, monetization_type, availability_scope, sync_status, miss_count, last_verified_at)
       VALUES
         ('a-inbox-1', 't-inbox', NULL, 'hulu', 'US', 'subscription_base', 'movie', 'ok', 0, '2026-12-26T00:00:00Z'),
         ('a-inbox-2', 't-inbox', NULL, 'netflix', 'US', 'subscription_base', 'movie', 'ok', 0, '2026-12-26T00:00:00Z')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO sources (id, name, feed_url, source_type, trust_weight, enabled, next_check_at)
       VALUES ('s-inbox', 'Critic Feed', 'https://example.com/feed.xml', 'critic_rss', 10, 1, '2026-12-26T00:00:00Z')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO user_sources (user_id, source_id, name, trust_weight, enabled, subscribed_at)
       VALUES ('owner-legacy', 's-inbox', 'Critic Feed', 10, 1, '2026-12-26T00:00:00Z')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO source_mentions (id, source_id, title_id, season_id, item_guid, item_url, item_title, short_attribution, published_at, review_status)
       VALUES ('m-inbox', 's-inbox', 't-inbox', NULL, 'g-1', 'https://example.com/1', 'Review', 'Good', '2026-12-26T00:00:00Z', 'pending')`,
    ).run();

    const approveRes = await app.fetch(
      new Request('https://app.example.com/api/inbox/m-inbox/decision', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ decision: 'approved' }),
      }),
      testEnv,
    );
    expect(approveRes.status).toBe(200);

    const approvedRow = await env.DB.prepare(
      'SELECT provider_override_id FROM watchlist_items WHERE user_id = ? AND title_id = ?',
    )
      .bind(OWNER_ID, 't-inbox')
      .first<{ provider_override_id: string | null }>();
    expect(approvedRow?.provider_override_id).toBe('netflix');
  });

  it('defaults watchlist to no grouping and persists grouping, sort, and filter preferences', async () => {
    const testEnv = makeTestEnv();
    const authHeaders = {
      'Cf-Access-Jwt-Assertion': 'valid-jwt',
      'Content-Type': 'application/json',
      Origin: 'https://app.example.com',
    };

    // Add a title so GET /api/watchlist returns a group
    await env.DB.prepare(
      `INSERT INTO titles (id, media_type, tmdb_id, name, release_year, release_date, overview_short, genres_json, vote_average, vote_count, sync_status, created_at)
       VALUES ('t-pref-1', 'series', 501, 'Pref Test Show', 2026, '2026-01-01', NULL, '["Drama"]', 8.1, 100, 'ok', '2026-12-26T00:00:00Z')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO availability (id, title_id, season_id, provider_id, region, monetization_type, availability_scope, sync_status, miss_count, last_verified_at)
       VALUES ('a-pref-1', 't-pref-1', NULL, 'netflix', 'US', 'subscription_base', 'series_fallback', 'ok', 0, '2026-12-26T00:00:00Z')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO watchlist_items (id, user_id, title_id, season_id, state, added_at, updated_at)
       VALUES ('w-pref-1', 'owner-legacy', 't-pref-1', NULL, 'queued', '2026-12-26T00:00:00Z', '2026-12-26T00:00:00Z')`,
    ).run();

    // GET /api/watchlist without groupBy defaults to 'none' (All Titles)
    const defaultWlRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(defaultWlRes.status).toBe(200);
    const defaultWlJson = (await defaultWlRes.json()) as {
      groups: Array<{ key: string; label: string; items: Array<{ id: string }> }>;
    };
    expect(defaultWlJson.groups).toHaveLength(1);
    expect(defaultWlJson.groups[0]!.key).toBe('all');
    expect(defaultWlJson.groups[0]!.label).toBe('All Titles');

    // GET /api/watchlist/preferences returns defaults before any save
    const initialPrefRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist/preferences', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(initialPrefRes.status).toBe(200);
    const initialPrefJson = (await initialPrefRes.json()) as {
      preferences: {
        groupBy: string;
        sort: string;
        providerFilter: string;
        includeAddons: boolean;
      };
    };
    expect(initialPrefJson.preferences).toEqual({
      groupBy: 'none',
      sort: 'custom',
      providerFilter: '',
      includeAddons: false,
    });

    // Save custom view preferences
    const putRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist/preferences', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          groupBy: 'end_date',
          sort: 'score',
          providerFilter: 'netflix',
          includeAddons: true,
        }),
      }),
      testEnv,
    );
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { preferences: typeof initialPrefJson.preferences };
    expect(putJson.preferences).toEqual({
      groupBy: 'end_date',
      sort: 'score',
      providerFilter: 'netflix',
      includeAddons: true,
    });

    // Partial update merges with existing persisted values
    const patchRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist/preferences', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ groupBy: 'service' }),
      }),
      testEnv,
    );
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as { preferences: typeof initialPrefJson.preferences };
    expect(patchJson.preferences).toEqual({
      groupBy: 'service',
      sort: 'score',
      providerFilter: 'netflix',
      includeAddons: true,
    });

    // Subsequent GET returns persisted view preferences
    const afterPrefRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist/preferences', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(afterPrefRes.status).toBe(200);
    const afterPrefJson = (await afterPrefRes.json()) as {
      preferences: typeof initialPrefJson.preferences;
    };
    expect(afterPrefJson.preferences).toEqual(patchJson.preferences);

    // Invalid payloads are rejected
    for (const badBody of [
      { groupBy: 'invalid' },
      { sort: 'invalid' },
      { providerFilter: 123 },
      { includeAddons: 'true' },
    ]) {
      const badRes = await app.fetch(
        new Request('https://app.example.com/api/watchlist/preferences', {
          method: 'PUT',
          headers: authHeaders,
          body: JSON.stringify(badBody),
        }),
        testEnv,
      );
      expect(badRes.status).toBe(400);
    }

    // Cross-origin PUT is rejected by CSRF protection
    const csrfRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist/preferences', {
        method: 'PUT',
        headers: { ...authHeaders, Origin: 'https://evil.example.com' },
        body: JSON.stringify({ groupBy: 'none' }),
      }),
      testEnv,
    );
    expect(csrfRes.status).toBe(403);
  });

  it('separates watchlist and watched views, hides dropped/dismissed from all views, and re-adds dropped/dismissed items', async () => {
    const testEnv = makeTestEnv();
    const authHeaders = {
      'Cf-Access-Jwt-Assertion': 'valid-jwt',
      'Content-Type': 'application/json',
      Origin: 'https://app.example.com',
    };

    // Reject invalid view param
    const invalidViewRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?view=dropped', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(invalidViewRes.status).toBe(400);

    // Add Severance (series) and Dune: Part Two (movie)
    const addSeriesRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ tmdb_id: 95396, media_type: 'series' }),
      }),
      testEnv,
    );
    expect(addSeriesRes.status).toBe(201);
    const { item: seriesItem } = (await addSeriesRes.json()) as { item: { id: string } };

    const addMovieRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ tmdb_id: 693134, media_type: 'movie' }),
      }),
      testEnv,
    );
    expect(addMovieRes.status).toBe(201);
    const { item: movieItem } = (await addMovieRes.json()) as { item: { id: string } };

    // Mark Severance as completed -> moves to Watched, never appears in Watchlist
    const completeRes = await app.fetch(
      new Request(`https://app.example.com/api/watchlist/${seriesItem.id}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ state: 'completed' }),
      }),
      testEnv,
    );
    expect(completeRes.status).toBe(200);

    const wlRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?view=watchlist&includeInactive=true', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(wlRes.status).toBe(200);
    const wlJson = (await wlRes.json()) as {
      groups: Array<{ items: Array<{ name: string; state: string }> }>;
    };
    expect(wlJson.groups.flatMap((g) => g.items.map((i) => i.name))).toEqual(['Dune: Part Two']);

    const watchedRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist?view=watched', {
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
      }),
      testEnv,
    );
    expect(watchedRes.status).toBe(200);
    const watchedJson = (await watchedRes.json()) as {
      groups: Array<{ items: Array<{ name: string; state: string }> }>;
    };
    expect(watchedJson.groups.flatMap((g) => g.items.map((i) => [i.name, i.state]))).toEqual([
      ['Severance', 'completed'],
    ]);

    // Re-adding completed title returns 409 with watched message
    const dupWatchedRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ tmdb_id: 95396, media_type: 'series' }),
      }),
      testEnv,
    );
    expect(dupWatchedRes.status).toBe(409);

    // Mark Dune: Part Two as dropped -> hidden from BOTH Watchlist and Watched
    await app.fetch(
      new Request(`https://app.example.com/api/watchlist/${movieItem.id}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ state: 'dropped' }),
      }),
      testEnv,
    );

    const wlAfterDrop = (await (
      await app.fetch(
        new Request('https://app.example.com/api/watchlist?view=watchlist', {
          headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
        }),
        testEnv,
      )
    ).json()) as { groups: unknown[] };
    expect(wlAfterDrop.groups).toEqual([]);

    const watchedAfterDrop = (await (
      await app.fetch(
        new Request('https://app.example.com/api/watchlist?view=watched', {
          headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
        }),
        testEnv,
      )
    ).json()) as { groups: Array<{ items: Array<{ name: string }> }> };
    expect(watchedAfterDrop.groups.flatMap((g) => g.items.map((i) => i.name))).toEqual([
      'Severance',
    ]);

    // Re-adding dropped Dune: Part Two brings it back to Watchlist as queued
    const readdDroppedRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ tmdb_id: 693134, media_type: 'movie', notes: 'Giving it another go' }),
      }),
      testEnv,
    );
    expect(readdDroppedRes.status).toBe(200);
    const readdedJson = (await readdDroppedRes.json()) as {
      item: { state: string; notes: string | null };
    };
    expect(readdedJson.item.state).toBe('queued');
    expect(readdedJson.item.notes).toBe('Giving it another go');

    const wlAfterReadd = (await (
      await app.fetch(
        new Request('https://app.example.com/api/watchlist?view=watchlist', {
          headers: { 'Cf-Access-Jwt-Assertion': 'valid-jwt' },
        }),
        testEnv,
      )
    ).json()) as { groups: Array<{ items: Array<{ name: string; state: string }> }> };
    expect(wlAfterReadd.groups.flatMap((g) => g.items.map((i) => [i.name, i.state]))).toEqual([
      ['Dune: Part Two', 'queued'],
    ]);
  });

  it('accepts half-star user ratings (0.5..5) and null, and rejects invalid ratings', async () => {
    const nowIso = '2026-10-01T12:00:00.000Z';
    const testEnv = makeTestEnv();
    const authHeaders = {
      'Cf-Access-Jwt-Assertion': 'valid-jwt',
      Origin: 'https://app.example.com',
      'Content-Type': 'application/json',
    };

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO titles (id, media_type, tmdb_id, name, release_year, release_date, overview_short, genres_json, vote_average, vote_count, sync_status, last_checked_at, last_changed_at, next_check_at, created_at)
         VALUES ('t-rate', 'movie', 9901, 'Rate Me', 2026, '2026-01-01', NULL, '["Drama"]', 8.0, 200, 'ok', ?, NULL, ?, ?)`,
      ).bind(nowIso, nowIso, nowIso),
      env.DB.prepare(
        `INSERT INTO watchlist_items (id, user_id, title_id, season_id, state, user_rating, provider_override_id, notes, added_at, updated_at)
         VALUES ('w-rate', 'owner-legacy', 't-rate', NULL, 'queued', NULL, NULL, NULL, ?, ?)`,
      ).bind(nowIso, nowIso),
    ]);

    for (const validRating of [0.5, 1, 3.5, 4.5, 5, null]) {
      const res = await app.fetch(
        new Request('https://app.example.com/api/watchlist/w-rate', {
          method: 'PATCH',
          headers: authHeaders,
          body: JSON.stringify({ user_rating: validRating }),
        }),
        testEnv,
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as { item: { user_rating: number | null } };
      expect(json.item.user_rating).toBe(validRating);
    }

    for (const invalidRating of [0, 5.5, 3.3, -1, '3.5']) {
      const res = await app.fetch(
        new Request('https://app.example.com/api/watchlist/w-rate', {
          method: 'PATCH',
          headers: authHeaders,
          body: JSON.stringify({ user_rating: invalidRating }),
        }),
        testEnv,
      );
      expect(res.status).toBe(400);
    }

    await expect(
      env.DB.prepare(`UPDATE watchlist_items SET user_rating = 3.3 WHERE id = 'w-rate'`).run(),
    ).rejects.toThrow();
  });

  it('creates an unguessable share link behind auth and serves separate watchlist and watched lists excluding dropped/dismissed items', async () => {
    const testEnv = makeTestEnv();
    const authHeaders = {
      'Cf-Access-Jwt-Assertion': 'valid-jwt',
      'Content-Type': 'application/json',
    };

    // Creating a share link requires authentication
    const unauthShare = await app.fetch(
      new Request('https://app.example.com/api/watchlist/share', { method: 'POST' }),
      testEnv,
    );
    expect(unauthShare.status).toBe(401);

    // Seed titles across all 5 statuses with ratings and notes
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO titles (id, media_type, tmdb_id, name, release_year, genres_json, created_at)
         VALUES
           ('t-1', 'series', 101, 'Queued Show', 2024, '["Drama"]', '2026-12-01T00:00:00Z'),
           ('t-2', 'movie', 102, 'Completed Film', 2023, '["Sci-Fi"]', '2026-12-02T00:00:00Z'),
           ('t-3', 'series', 103, 'Dropped Series', 2022, '["Comedy"]', '2026-12-03T00:00:00Z'),
           ('t-4', 'movie', 104, 'Watching Film', 2025, '["Thriller"]', '2026-12-04T00:00:00Z'),
           ('t-5', 'series', 105, 'Dismissed Series', 2021, '["Mystery"]', '2026-12-05T00:00:00Z'),
           ('t-6', 'series', 106, 'Completed Series', 2025, '["Drama"]', '2026-12-06T00:00:00Z')`,
      ),
      env.DB.prepare(
        `INSERT INTO watchlist_items (id, user_id, title_id, state, user_rating, notes, added_at, updated_at)
         VALUES
           ('w-1', 'owner-legacy', 't-1', 'queued', NULL, 'Recommended by friend', '2026-12-01T00:00:00Z', '2026-12-10T00:00:00Z'),
           ('w-2', 'owner-legacy', 't-2', 'completed', 4.5, 'Amazing ending', '2026-12-02T00:00:00Z', '2026-12-12T00:00:00Z'),
           ('w-3', 'owner-legacy', 't-3', 'dropped', 1.5, NULL, '2026-12-03T00:00:00Z', '2026-12-11T00:00:00Z'),
           ('w-4', 'owner-legacy', 't-4', 'watching', 4.0, 'Halfway through', '2026-12-04T00:00:00Z', '2026-12-15T00:00:00Z'),
           ('w-5', 'owner-legacy', 't-5', 'dismissed', NULL, 'Not interested', '2026-12-05T00:00:00Z', '2026-12-16T00:00:00Z'),
           ('w-6', 'owner-legacy', 't-6', 'completed', 5.0, 'All-time favorite', '2026-12-06T00:00:00Z', '2026-12-14T00:00:00Z')`,
      ),
      env.DB.prepare(
        `INSERT INTO watchlist_order (watchlist_item_id, user_id, position, updated_at)
         VALUES
           ('w-6', 'owner-legacy', 0, '2026-12-15T00:00:00Z'),
           ('w-2', 'owner-legacy', 1, '2026-12-15T00:00:00Z'),
           ('w-4', 'owner-legacy', 2, '2026-12-15T00:00:00Z'),
           ('w-1', 'owner-legacy', 3, '2026-12-15T00:00:00Z'),
           ('w-3', 'owner-legacy', 4, '2026-12-15T00:00:00Z')`,
      ),
    ]);

    // First POST creates a long URL-safe token
    const createRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist/share', {
        method: 'POST',
        headers: authHeaders,
      }),
      testEnv,
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as {
      token: string;
      sharePath: string;
      createdAt: string;
    };
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.sharePath).toBe(`/share/${created.token}`);

    // Second POST is idempotent and returns the same token
    const repeatRes = await app.fetch(
      new Request('https://app.example.com/api/watchlist/share', {
        method: 'POST',
        headers: authHeaders,
      }),
      testEnv,
    );
    expect(repeatRes.status).toBe(200);
    const repeated = (await repeatRes.json()) as { token: string };
    expect(repeated.token).toBe(created.token);

    // Malformed or unknown tokens return 404 without auth
    const badToken = await app.fetch(
      new Request('https://app.example.com/api/shared/watchlist/short'),
      testEnv,
    );
    expect(badToken.status).toBe(404);

    const wrongToken = await app.fetch(
      new Request(`https://app.example.com/api/shared/watchlist/${'a'.repeat(43)}`),
      testEnv,
    );
    expect(wrongToken.status).toBe(404);

    // Valid token works without any JWT header
    const publicRes = await app.fetch(
      new Request(`https://app.example.com/api/shared/watchlist/${created.token}`),
      testEnv,
    );
    expect(publicRes.status).toBe(200);
    expect(publicRes.headers.get('Cache-Control')).toBe('no-store');
    expect(publicRes.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');

    type SharedItem = {
      rank: number;
      name: string;
      state: string;
      userRating: number | null;
      notes: string | null;
    };
    const shared = (await publicRes.json()) as {
      ownerDisplayName: string;
      watchlist: SharedItem[];
      watched: SharedItem[];
      updatedAt: string;
    };

    expect(shared.ownerDisplayName).toBe('Joshua');
    expect(shared.updatedAt).toBe('2026-12-26T12:00:00.000Z');
    expect(
      shared.watchlist.map((item) => [item.rank, item.name, item.state, item.userRating, item.notes]),
    ).toEqual([
      [1, 'Watching Film', 'watching', 4.0, 'Halfway through'],
      [2, 'Queued Show', 'queued', null, 'Recommended by friend'],
    ]);
    expect(
      shared.watched.map((item) => [item.rank, item.name, item.state, item.userRating, item.notes]),
    ).toEqual([
      [1, 'Completed Series', 'completed', 5.0, 'All-time favorite'],
      [2, 'Completed Film', 'completed', 4.5, 'Amazing ending'],
    ]);
  });

  it('supports passwordless email OTP sign-up/sign-in, logout, profile/password updates, strict multi-user isolation, and admin-only refresh', async () => {
    const testEnv = makeTestEnv({
      CF_ACCESS_TEAM_DOMAIN: undefined,
      CF_ACCESS_AUD: undefined,
    });

    const sentEmails: Array<{ to: string; code: string; expiresInMinutes: number }> = [];
    let currentNow = new Date('2026-12-26T12:00:00Z');
    const otpApp = createApp({
      createTmdb: () => new TmdbAdapter('test-token', makeMockTmdbFetch()),
      createRss: () =>
        new RssSourceAdapter(async () => new Response(rssPodcastXml, { status: 200 })),
      createEmailSender: () => async (msg) => {
        sentEmails.push(msg);
      },
      jwtVerifier: async (token) =>
        token === 'valid-jwt' ? { email: 'j@joshuahoover.com', sub: 'owner-sub' } : null,
      now: () => currentNow,
    });

    const extractCookie = (res: Response): string => {
      const setCookie = res.headers.get('Set-Cookie') ?? '';
      const pair = setCookie.split(';')[0] ?? '';
      expect(pair).toMatch(/^curtaincall_session=.+/);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Lax');
      expect(setCookie).toContain('Secure');
      return pair;
    };

    const requestAndVerifyOtp = async (email: string, displayName?: string) => {
      const reqRes = await otpApp.fetch(
        new Request('https://app.example.com/api/auth/otp/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
          body: JSON.stringify({ email, display_name: displayName }),
        }),
        testEnv,
      );
      expect(reqRes.status).toBe(200);
      const latestEmail = sentEmails[sentEmails.length - 1]!;
      expect(latestEmail.to).toBe(email.trim().toLowerCase());
      expect(latestEmail.code).toMatch(/^\d{6}$/);

      const verifyRes = await otpApp.fetch(
        new Request('https://app.example.com/api/auth/otp/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
          body: JSON.stringify({ email, code: latestEmail.code }),
        }),
        testEnv,
      );
      expect(verifyRes.status).toBe(200);
      return { verifyRes, code: latestEmail.code };
    };

    // Unauthenticated /api/auth/me returns 200 { user: null, accessLoginEnabled: false }
    const anonMe = await otpApp.fetch(new Request('https://app.example.com/api/auth/me'), testEnv);
    expect(anonMe.status).toBe(200);
    expect(await anonMe.json()).toEqual({ user: null, accessLoginEnabled: false });

    // Legacy unverified password signup is retired (410 Gone)
    const legacySignup = await otpApp.fetch(
      new Request('https://app.example.com/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
        body: JSON.stringify({
          email: 'bypass@example.com',
          password: 'correct horse battery',
        }),
      }),
      testEnv,
    );
    expect(legacySignup.status).toBe(410);

    // Sign up Alice via verified email OTP
    const { verifyRes: aliceSignup, code: aliceCode } = await requestAndVerifyOtp(
      'Alice@Example.com',
      'Alice',
    );
    const aliceCookie = extractCookie(aliceSignup);
    const aliceBody = (await aliceSignup.json()) as {
      user: { id: string; email: string; displayName: string; role: string; hasPassword: boolean };
      isNewUser: boolean;
    };
    expect(aliceBody.isNewUser).toBe(true);
    expect(aliceBody.user.email).toBe('alice@example.com');
    expect(aliceBody.user.displayName).toBe('Alice');
    expect(aliceBody.user.role).toBe('member');
    expect(aliceBody.user.hasPassword).toBe(false);

    // Replaying the same OTP code is rejected with 401
    const replayRes = await otpApp.fetch(
      new Request('https://app.example.com/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
        body: JSON.stringify({ email: 'alice@example.com', code: aliceCode }),
      }),
      testEnv,
    );
    expect(replayRes.status).toBe(401);

    // Cooldown rejects rapid repeat OTP requests (429)
    const firstBobReq = await otpApp.fetch(
      new Request('https://app.example.com/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
        body: JSON.stringify({ email: 'bob@example.com', display_name: 'Bob' }),
      }),
      testEnv,
    );
    expect(firstBobReq.status).toBe(200);
    const rapidBobReq = await otpApp.fetch(
      new Request('https://app.example.com/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
        body: JSON.stringify({ email: 'bob@example.com' }),
      }),
      testEnv,
    );
    expect(rapidBobReq.status).toBe(429);

    // Verify Bob's code (creates account)
    const bobCode = sentEmails[sentEmails.length - 1]!.code;
    const bobWrongCode = bobCode === '000000' ? '111111' : '000000';
    const badBobVerify = await otpApp.fetch(
      new Request('https://app.example.com/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
        body: JSON.stringify({ email: 'bob@example.com', code: bobWrongCode }),
      }),
      testEnv,
    );
    expect(badBobVerify.status).toBe(401);

    const bobSignup = await otpApp.fetch(
      new Request('https://app.example.com/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
        body: JSON.stringify({ email: 'bob@example.com', code: bobCode }),
      }),
      testEnv,
    );
    expect(bobSignup.status).toBe(200);
    const bobCookie = extractCookie(bobSignup);

    // Advance clock past cooldown so subsequent OTP requests succeed
    currentNow = new Date(currentNow.getTime() + 65_000);

    const aliceHeaders = {
      Cookie: aliceCookie,
      'Content-Type': 'application/json',
      Origin: 'https://app.example.com',
    };
    const bobHeaders = {
      Cookie: bobCookie,
      'Content-Type': 'application/json',
      Origin: 'https://app.example.com',
    };

    // Non-admin member gets 403 on POST /api/admin/refresh
    const memberRefresh = await otpApp.fetch(
      new Request('https://app.example.com/api/admin/refresh', {
        method: 'POST',
        headers: aliceHeaders,
      }),
      testEnv,
    );
    expect(memberRefresh.status).toBe(403);

    // Alice adds Severance to her watchlist
    const aliceAdd = await otpApp.fetch(
      new Request('https://app.example.com/api/watchlist', {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({ tmdb_id: 95396, media_type: 'series', notes: 'Alice secret note' }),
      }),
      testEnv,
    );
    expect(aliceAdd.status).toBe(201);
    const aliceItem = ((await aliceAdd.json()) as { item: { id: string } }).item;

    // Bob sees an empty watchlist (strict isolation)
    const bobList = await otpApp.fetch(
      new Request('https://app.example.com/api/watchlist', { headers: { Cookie: bobCookie } }),
      testEnv,
    );
    expect(bobList.status).toBe(200);
    const bobGroups = ((await bobList.json()) as { groups: Array<{ items: unknown[] }> }).groups;
    expect(bobGroups).toEqual([]);

    // Bob cannot PATCH, DELETE, or reorder Alice's watchlist item
    const idorPatch = await otpApp.fetch(
      new Request(`https://app.example.com/api/watchlist/${aliceItem.id}`, {
        method: 'PATCH',
        headers: bobHeaders,
        body: JSON.stringify({ state: 'completed' }),
      }),
      testEnv,
    );
    expect(idorPatch.status).toBe(404);

    const idorDelete = await otpApp.fetch(
      new Request(`https://app.example.com/api/watchlist/${aliceItem.id}`, {
        method: 'DELETE',
        headers: bobHeaders,
      }),
      testEnv,
    );
    expect(idorDelete.status).toBe(404);

    const idorOrder = await otpApp.fetch(
      new Request('https://app.example.com/api/watchlist/order', {
        method: 'PUT',
        headers: bobHeaders,
        body: JSON.stringify({ item_ids: [aliceItem.id] }),
      }),
      testEnv,
    );
    expect(idorOrder.status).toBe(400);

    // Bob can also add Severance (reuses shared title, gets his own watchlist row)
    const bobAdd = await otpApp.fetch(
      new Request('https://app.example.com/api/watchlist', {
        method: 'POST',
        headers: bobHeaders,
        body: JSON.stringify({ tmdb_id: 95396, media_type: 'series', notes: 'Bob note' }),
      }),
      testEnv,
    );
    expect(bobAdd.status).toBe(201);

    // Alice's share link shows only Alice's list with Alice's display name
    const aliceShareRes = await otpApp.fetch(
      new Request('https://app.example.com/api/watchlist/share', {
        method: 'POST',
        headers: aliceHeaders,
      }),
      testEnv,
    );
    const { token: aliceToken } = (await aliceShareRes.json()) as { token: string };
    const sharedAliceRes = await otpApp.fetch(
      new Request(`https://app.example.com/api/shared/watchlist/${aliceToken}`),
      testEnv,
    );
    expect(sharedAliceRes.status).toBe(200);
    const sharedAlice = (await sharedAliceRes.json()) as {
      ownerDisplayName: string;
      watchlist: Array<{ notes: string | null }>;
    };
    expect(sharedAlice.ownerDisplayName).toBe('Alice');
    expect(sharedAlice.watchlist).toHaveLength(1);
    expect(sharedAlice.watchlist[0]?.notes).toBe('Alice secret note');

    // Profile update + setting initial password + password change + login verification
    const profileRes = await otpApp.fetch(
      new Request('https://app.example.com/api/auth/profile', {
        method: 'PATCH',
        headers: aliceHeaders,
        body: JSON.stringify({ display_name: 'Alice Wonder' }),
      }),
      testEnv,
    );
    expect(profileRes.status).toBe(200);
    expect(((await profileRes.json()) as { user: { displayName: string } }).user.displayName).toBe(
      'Alice Wonder',
    );

    const setInitialPw = await otpApp.fetch(
      new Request('https://app.example.com/api/auth/password', {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          new_password: 'correct horse battery',
        }),
      }),
      testEnv,
    );
    expect(setInitialPw.status).toBe(200);

    const wrongPwChange = await otpApp.fetch(
      new Request('https://app.example.com/api/auth/password', {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          current_password: 'wrong-password',
          new_password: 'new-strong-password',
        }),
      }),
      testEnv,
    );
    expect(wrongPwChange.status).toBe(401);

    const okPwChange = await otpApp.fetch(
      new Request('https://app.example.com/api/auth/password', {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          current_password: 'correct horse battery',
          new_password: 'new-strong-password',
        }),
      }),
      testEnv,
    );
    expect(okPwChange.status).toBe(200);

    // Logout invalidates session cookie
    const logoutRes = await app.fetch(
      new Request('https://app.example.com/api/auth/logout', {
        method: 'POST',
        headers: aliceHeaders,
      }),
      testEnv,
    );
    expect(logoutRes.status).toBe(204);

    const afterLogout = await app.fetch(
      new Request('https://app.example.com/api/watchlist', { headers: { Cookie: aliceCookie } }),
      testEnv,
    );
    expect(afterLogout.status).toBe(401);

    // Login fails with old password and succeeds with new password
    const badLogin = await app.fetch(
      new Request('https://app.example.com/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
        body: JSON.stringify({
          email: 'alice@example.com',
          password: 'correct horse battery',
        }),
      }),
      testEnv,
    );
    expect(badLogin.status).toBe(401);

    const goodLogin = await app.fetch(
      new Request('https://app.example.com/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
        body: JSON.stringify({
          email: 'alice@example.com',
          password: 'new-strong-password',
        }),
      }),
      testEnv,
    );
    expect(goodLogin.status).toBe(200);
    const freshCookie = extractCookie(goodLogin);
    const freshMe = await app.fetch(
      new Request('https://app.example.com/api/auth/me', { headers: { Cookie: freshCookie } }),
      testEnv,
    );
    expect(((await freshMe.json()) as { user: { displayName: string } }).user.displayName).toBe(
      'Alice Wonder',
    );
  });

  it('lets the migrated owner sign in via GET /api/auth/access-login and set a password without CLI access', async () => {
    const accessApp = createApp({
      createTmdb: () => new TmdbAdapter('test-token', makeMockTmdbFetch()),
      createRss: () =>
        new RssSourceAdapter(async () => new Response(rssPodcastXml, { status: 200 })),
      jwtVerifier: async (token) => {
        if (token === 'owner-jwt') return { email: 'j@joshuahoover.com', sub: 'owner-sub' };
        if (token === 'stranger-jwt') return { email: 'stranger@example.com', sub: 'stranger-sub' };
        return null;
      },
      now: () => new Date('2026-12-26T12:00:00Z'),
    });

    const testEnv = makeTestEnv();

    // /api/auth/me advertises accessLoginEnabled: true when CF Access vars are configured
    const meRes = await accessApp.fetch(new Request('https://app.example.com/api/auth/me'), testEnv);
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toEqual({ user: null, accessLoginEnabled: true });

    // Missing or invalid JWT returns 401
    expect(
      (await accessApp.fetch(new Request('https://app.example.com/api/auth/access-login'), testEnv))
        .status,
    ).toBe(401);
    expect(
      (
        await accessApp.fetch(
          new Request('https://app.example.com/api/auth/access-login', {
            headers: { 'Cf-Access-Jwt-Assertion': 'bad-jwt' },
          }),
          testEnv,
        )
      ).status,
    ).toBe(401);

    // Valid JWT for non-admin user returns 403
    const strangerRes = await accessApp.fetch(
      new Request('https://app.example.com/api/auth/access-login', {
        headers: { 'Cf-Access-Jwt-Assertion': 'stranger-jwt' },
      }),
      testEnv,
    );
    expect(strangerRes.status).toBe(403);

    // Valid JWT for owner without a password yet issues session cookie and redirects to /?tab=settings
    const firstAccessLogin = await accessApp.fetch(
      new Request('https://app.example.com/api/auth/access-login', {
        headers: { 'Cf-Access-Jwt-Assertion': 'owner-jwt' },
      }),
      testEnv,
    );
    expect(firstAccessLogin.status).toBe(302);
    expect(firstAccessLogin.headers.get('Location')).toBe('/?tab=settings');
    const cookiePair = (firstAccessLogin.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';
    expect(cookiePair).toMatch(/^curtaincall_session=.+/);

    // Owner uses the issued session cookie to set their initial password without current_password
    const setPwRes = await accessApp.fetch(
      new Request('https://app.example.com/api/auth/password', {
        method: 'POST',
        headers: {
          Cookie: cookiePair,
          'Content-Type': 'application/json',
          Origin: 'https://app.example.com',
        },
        body: JSON.stringify({ new_password: 'owner-phone-password' }),
      }),
      testEnv,
    );
    expect(setPwRes.status).toBe(200);
    const setPwJson = (await setPwRes.json()) as {
      user: { email: string; role: string; hasPassword: boolean };
    };
    expect(setPwJson.user.email).toBe('j@joshuahoover.com');
    expect(setPwJson.user.role).toBe('admin');
    expect(setPwJson.user.hasPassword).toBe(true);

    // Owner can now sign in normally with email + password
    const pwLogin = await accessApp.fetch(
      new Request('https://app.example.com/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
        body: JSON.stringify({
          email: 'j@joshuahoover.com',
          password: 'owner-phone-password',
        }),
      }),
      testEnv,
    );
    expect(pwLogin.status).toBe(200);

    // Future Access logins redirect to / once password is set
    const repeatAccessLogin = await accessApp.fetch(
      new Request('https://app.example.com/api/auth/access-login', {
        headers: { Cookie: 'CF_Authorization=owner-jwt' },
      }),
      testEnv,
    );
    expect(repeatAccessLogin.status).toBe(302);
    expect(repeatAccessLogin.headers.get('Location')).toBe('/');
  });
});
