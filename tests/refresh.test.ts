import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { Repository } from '../src/db/repository';
import { RssSourceAdapter } from '../src/adapters/rss';
import { TmdbAdapter } from '../src/adapters/tmdb';
import {
  pollSourcesBatch,
  refreshMediaBatch,
  runScheduledRefresh,
} from '../src/jobs/refresh';
import { MAX_SUBREQUESTS_PER_RUN, SubrequestBudget } from '../src/domain/types';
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
    env.DB.prepare('DELETE FROM availability'),
    env.DB.prepare('DELETE FROM seasons'),
    env.DB.prepare('DELETE FROM titles'),
    env.DB.prepare('DELETE FROM sources'),
    env.DB.prepare('DELETE FROM taste_preferences'),
    env.DB.prepare('DELETE FROM sessions'),
    env.DB.prepare('DELETE FROM email_otp_codes'),
    env.DB.prepare("DELETE FROM users WHERE id != 'owner-legacy'"),
  ]);
}

describe('Refresh Jobs (Miniflare D1)', () => {
  beforeEach(async () => {
    await clearMutableTables();
  });

  it('deduplicates multi-title RSS mentions on (source_id, item_guid, title_id) and respects budget', async () => {
    const repo = new Repository(env.DB);
    const now = new Date('2026-12-26T12:00:00Z');

    await repo.subscribeUserToSource(OWNER_ID, {
      name: 'The Watch',
      feedUrl: 'https://feeds.example.com/watch.xml',
      sourceType: 'podcast',
      trustWeight: 15,
      nowIso: '2026-12-26T00:00:00Z',
    });

    const mockRssFetch: typeof fetch = async () =>
      new Response(rssPodcastXml, {
        status: 200,
        headers: { etag: '"etag-1"' },
      });

    const mockTmdbFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/search/multi?query=Severance')) {
        return new Response(
          JSON.stringify({
            results: [{ id: 95396, media_type: 'tv', name: 'Severance', first_air_date: '2022-02-18' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/search/multi?query=Dune')) {
        return new Response(
          JSON.stringify({
            results: [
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

    const budget = new SubrequestBudget(MAX_SUBREQUESTS_PER_RUN);
    const stats = await pollSourcesBatch(
      repo,
      new RssSourceAdapter(mockRssFetch),
      new TmdbAdapter('tok', mockTmdbFetch),
      { budget, now },
    );

    expect(stats.feedsPolled).toBe(1);
    // Both "Severance" and "Dune: Part Two" from the same ep-401 guid are saved
    expect(stats.mentionsCreated).toBe(2);
    expect(budget.count).toBeLessThanOrEqual(MAX_SUBREQUESTS_PER_RUN);

    // Re-polling same feed 7 hours later is idempotent (0 new mentions)
    const later = new Date('2026-12-26T19:00:00Z');
    const secondStats = await pollSourcesBatch(
      repo,
      new RssSourceAdapter(mockRssFetch),
      new TmdbAdapter('tok', mockTmdbFetch),
      { now: later },
    );
    expect(secondStats.mentionsCreated).toBe(0);
    expect((await repo.listInboxJoined(OWNER_ID, 'pending')).length).toBe(2);
  });

  it('refreshes both due series and due movies while preserving user notes/ratings on date shifts', async () => {
    const repo = new Repository(env.DB);
    const now = new Date('2026-12-26T12:00:00Z');

    // Seed a due movie and a due series on watchlist
    const movie = await repo.upsertTitle({
      mediaType: 'movie',
      tmdbId: 693134,
      name: 'Dune: Part Two',
      releaseYear: 2024,
      releaseDate: '2024-02-27',
      overviewShort: null,
      genres: ['Science Fiction'],
      voteAverage: 8.2,
      voteCount: 5100,
      nextCheckAt: '2026-12-25T00:00:00Z',
      nowIso: '2026-12-01T00:00:00Z',
    });
    const series = await repo.upsertTitle({
      mediaType: 'series',
      tmdbId: 95396,
      name: 'Severance',
      releaseYear: 2022,
      releaseDate: '2022-02-18',
      overviewShort: null,
      genres: ['Drama'],
      voteAverage: 8.4,
      voteCount: 1850,
      nowIso: '2026-12-01T00:00:00Z',
    });
    const { season } = await repo.upsertSeason({
      titleId: series.id,
      seasonNumber: 2,
      episodeCount: 6,
      premiereDate: '2026-12-04',
      finaleDate: '2027-01-01', // will shift to 2027-01-08
      dateConfidence: 'estimated',
      partSummary: null,
      status: 'airing',
      lastCheckedAt: '2026-12-20T00:00:00Z',
      nextCheckAt: '2026-12-25T00:00:00Z',
    });

    const wSeries = await repo.addOrReactivateWatchlistItem(OWNER_ID, {
      titleId: series.id,
      seasonId: season.id,
      notes: 'Heard on The Watch',
      nowIso: '2026-12-20T00:00:00Z',
    });
    await repo.updateWatchlistItem(OWNER_ID, wSeries.item.id, {
      userRating: 5,
      nowIso: '2026-12-21T00:00:00Z',
    });
    await repo.addOrReactivateWatchlistItem(OWNER_ID, {
      titleId: movie.id,
      seasonId: null,
      notes: 'Watch on Max',
      nowIso: '2026-12-20T00:00:00Z',
    });

    const mockTmdbFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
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

    const stats = await refreshMediaBatch(
      repo,
      new TmdbAdapter('tok', mockTmdbFetch),
      { now },
    );

    expect(stats.seasonsRefreshed).toBe(1);
    expect(stats.moviesRefreshed).toBe(1);

    const updatedSeason = await repo.getSeasonById(season.id);
    expect(updatedSeason?.finale_date).toBe('2027-01-08');
    expect(updatedSeason?.date_confidence).toBe('confirmed');
    expect(updatedSeason?.last_changed_at).toBe(now.toISOString());

    const preservedWatchlist = await repo.getWatchlistItemById(OWNER_ID, wSeries.item.id);
    expect(preservedWatchlist?.notes).toBe('Heard on The Watch');
    expect(preservedWatchlist?.user_rating).toBe(5);

    const movieAvail = await repo.listAvailabilityForTarget(movie.id, null);
    expect(movieAvail.some((a) => a.provider_id === 'max')).toBe(true);
  });

  it('never exceeds MAX_SUBREQUESTS_PER_RUN and prunes expired sessions in runScheduledRefresh', async () => {
    const repo = new Repository(env.DB);
    const now = new Date('2026-12-26T12:00:00Z');
    await repo.createSession({
      userId: OWNER_ID,
      tokenHash: 'expired-hash',
      expiresAt: '2026-12-25T00:00:00Z',
      nowIso: '2026-12-01T00:00:00Z',
    });
    await repo.createSession({
      userId: OWNER_ID,
      tokenHash: 'active-hash',
      expiresAt: '2027-01-25T00:00:00Z',
      nowIso: '2026-12-26T00:00:00Z',
    });

    const result = await runScheduledRefresh(
      repo,
      new RssSourceAdapter(async () => new Response('', { status: 500 })),
      new TmdbAdapter('tok', async () => new Response('', { status: 500 })),
      now,
    );
    expect(result.subrequestsUsed).toBeLessThanOrEqual(MAX_SUBREQUESTS_PER_RUN);
    expect(await repo.getSessionWithUser('expired-hash', now.toISOString())).toBeNull();
    expect(await repo.getSessionWithUser('active-hash', now.toISOString())).not.toBeNull();
  });

  it('polls web_page sources, matches HTML titles, and deduplicates across refreshes', async () => {
    const repo = new Repository(env.DB);
    const now = new Date('2026-12-26T12:00:00Z');

    await repo.subscribeUserToSource(OWNER_ID, {
      name: 'Critic Roundup',
      feedUrl: 'https://critic.example.com/best-of-2026',
      sourceType: 'web_page',
      trustWeight: 14,
      nowIso: '2026-12-26T00:00:00Z',
    });

    let htmlBody = `<html><head><title>Best of 2026</title></head><body><main><h2>1. Severance</h2></main></body></html>`;
    const mockWebFetch: typeof fetch = async () =>
      new Response(htmlBody, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });

    const mockTmdbFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/search/multi?query=Severance')) {
        return new Response(
          JSON.stringify({
            results: [{ id: 95396, media_type: 'tv', name: 'Severance', first_air_date: '2022-02-18' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/search/multi?query=Dune')) {
        return new Response(
          JSON.stringify({
            results: [{ id: 693134, media_type: 'movie', title: 'Dune: Part Two', release_date: '2024-02-27' }],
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
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    };

    const first = await pollSourcesBatch(
      repo,
      new RssSourceAdapter(mockWebFetch),
      new TmdbAdapter('tok', mockTmdbFetch),
      { now },
    );
    expect(first.feedsPolled).toBe(1);
    expect(first.mentionsCreated).toBe(1);

    // Living web page updated 7 hours later to also mention Dune: Part Two
    htmlBody = `<html><head><title>Best of 2026</title></head><body><main><h2>1. Severance</h2><h2>2. Dune: Part Two</h2></main></body></html>`;
    const later = new Date('2026-12-26T19:00:00Z');
    const second = await pollSourcesBatch(
      repo,
      new RssSourceAdapter(mockWebFetch),
      new TmdbAdapter('tok', mockTmdbFetch),
      { now: later },
    );
    expect(second.mentionsCreated).toBe(1);
    const inbox = await repo.listInboxJoined(OWNER_ID, 'pending');
    expect(inbox.map((i) => i.title.name).sort()).toEqual(['Dune: Part Two', 'Severance']);
  });

  it('isolates failing source streams and continues polling subsequent due sources', async () => {
    const repo = new Repository(env.DB);
    const now = new Date('2026-12-26T12:00:00Z');

    const badSource = await repo.subscribeUserToSource(OWNER_ID, {
      name: 'Broken Feed',
      feedUrl: 'https://feeds.example.com/broken.xml',
      sourceType: 'podcast',
      trustWeight: 10,
      nowIso: '2026-12-26T00:00:00Z',
    });
    await repo.subscribeUserToSource(OWNER_ID, {
      name: 'Healthy Feed',
      feedUrl: 'https://feeds.example.com/healthy.xml',
      sourceType: 'podcast',
      trustWeight: 10,
      nowIso: '2026-12-26T00:01:00Z',
    });

    const mockRssFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('broken.xml')) {
        return new Response(
          new ReadableStream<Uint8Array>({
            pull() {
              return Promise.reject(new Error('timeout reading body'));
            },
          }),
          { status: 200 },
        );
      }
      return new Response(rssPodcastXml, {
        status: 200,
        headers: { 'content-type': 'application/rss+xml' },
      });
    };

    const mockTmdbFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ results: [] }), { status: 200 });

    const stats = await pollSourcesBatch(
      repo,
      new RssSourceAdapter(mockRssFetch),
      new TmdbAdapter('tok', mockTmdbFetch),
      { now },
    );

    expect(badSource.status).toBe('created');
    if (badSource.status !== 'created') return;
    expect(stats.feedsPolled).toBe(2);
    const updatedSources = await repo.listUserSources(OWNER_ID);
    const bad = updatedSources.find((s) => s.id === badSource.source.id);
    expect(bad?.consecutive_failures).toBe(1);
    expect(bad?.next_check_at).not.toBeNull();
    expect(new Date(bad!.next_check_at!).getTime()).toBeGreaterThan(now.getTime());
  });
});
