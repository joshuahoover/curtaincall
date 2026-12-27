import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/routes';
import { TmdbAdapter } from '../src/adapters/tmdb';
import { RssSourceAdapter } from '../src/adapters/rss';
import { Env } from '../src/worker-env';
import tvAiringFixture from './fixtures/tmdb_tv_airing.json';
import movieFixture from './fixtures/tmdb_movie.json';
import rssPodcastXml from './fixtures/rss_podcast_feed.xml?raw';

async function clearMutableTables() {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM source_mentions'),
    env.DB.prepare('DELETE FROM watchlist_items'),
    env.DB.prepare('DELETE FROM availability'),
    env.DB.prepare('DELETE FROM seasons'),
    env.DB.prepare('DELETE FROM titles'),
    env.DB.prepare('DELETE FROM sources'),
    env.DB.prepare('DELETE FROM taste_preferences'),
  ]);
}

function makeTestEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: env.DB,
    TMDB_READ_TOKEN: 'test-token',
    CF_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
    CF_ACCESS_AUD: 'aud-123',
    ALLOW_LOCAL_DEV_AUTH: 'false',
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
    jwtVerifier: async (token) => token === 'valid-jwt',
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
          `INSERT INTO watchlist_items (id, title_id, season_id, state, user_rating, provider_override_id, notes, added_at, updated_at)
           VALUES (?, ?, ?, 'queued', NULL, NULL, NULL, ?, ?)`,
        ).bind(wlId, titleId, seasonId, nowIso, nowIso),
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
    // Constant query count (5 in listWatchlistJoined + 5 in getScoringContext = 10), never scaling with N
    expect(prepareCount).toBeLessThanOrEqual(12);
  });
});
