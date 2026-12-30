import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { Repository } from '../src/db/repository';

async function clearMutableTables() {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM source_mentions'),
    env.DB.prepare('DELETE FROM watchlist_items'),
    env.DB.prepare('DELETE FROM availability'),
    env.DB.prepare('DELETE FROM seasons'),
    env.DB.prepare('DELETE FROM titles'),
    env.DB.prepare('DELETE FROM sources'),
    env.DB.prepare('DELETE FROM taste_preferences'),
    env.DB.prepare('DELETE FROM preferred_providers'),
  ]);
}

describe('Default Seeded Sources (Miniflare D1)', () => {
  it('seeds all 9 default podcast and web_page sources from migrations', async () => {
    const repo = new Repository(env.DB);
    const sources = await repo.listSources();
    expect(sources).toHaveLength(9);

    const byUrl = new Map(sources.map((s) => [s.feed_url, s]));
    expect(byUrl.get('https://feeds.megaphone.fm/the-watch')?.source_type).toBe('podcast');
    expect(byUrl.get('https://feeds.megaphone.fm/tvconcierge')?.source_type).toBe('podcast');
    expect(byUrl.get('https://feeds.acast.com/public/shows/69f4aa1b9dcd58edd9e316e9')?.source_type).toBe('podcast');
    expect(byUrl.get('https://feeds.megaphone.fm/the-big-picture')?.source_type).toBe('podcast');
    expect(byUrl.get('https://feeds.acast.com/public/shows/62d997ae8fb68e00135146a4')?.source_type).toBe('podcast');
    expect(byUrl.get('https://www.whatsalanwatching.com/tag/newsletter/rss/')?.source_type).toBe('newsletter');
    expect(byUrl.get('https://www.yearendlists.com/category/tvshows.rss')?.source_type).toBe('critic_rss');
    expect(byUrl.get('https://www.metacritic.com/browse/tv/all/all/all-time/new/')?.source_type).toBe('web_page');
    expect(byUrl.get('https://www.rottentomatoes.com/browse/tv_series_browse/sort:newest')?.source_type).toBe('web_page');
    expect(sources.every((s) => s.enabled === 1)).toBe(true);
  });
});

describe('Repository (Miniflare D1)', () => {
  beforeEach(async () => {
    await clearMutableTables();
  });

  it('seeds all 17 US providers and enforces COALESCE uniqueness for movie availability', async () => {
    const repo = new Repository(env.DB);
    const providers = await repo.listProviders();
    expect(providers.length).toBeGreaterThanOrEqual(17);
    expect(providers.some((p) => p.id === 'netflix' && p.is_addon === 0)).toBe(true);
    expect(providers.some((p) => p.id === 'starz_amazon' && p.is_addon === 1)).toBe(true);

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
      nowIso: '2026-12-26T00:00:00Z',
    });

    await repo.syncAvailabilityOk(
      movie.id,
      null,
      [
        {
          tmdbProviderId: 1899,
          name: 'Max',
          monetizationType: 'subscription_base',
          availabilityScope: 'movie',
        },
      ],
      '2026-12-26T00:00:00Z',
    );
    // Syncing same movie provider again updates in place without violating idx_availability_unique
    await repo.syncAvailabilityOk(
      movie.id,
      null,
      [
        {
          tmdbProviderId: 1899,
          name: 'Max',
          monetizationType: 'subscription_base',
          availabilityScope: 'movie',
        },
      ],
      '2026-12-26T06:00:00Z',
    );

    const rows = await repo.listAvailabilityForTarget(movie.id, null);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.provider_id).toBe('max');
  });

  it('handles service-switch omissions via miss_count=3 and preserves rows on stale error', async () => {
    const repo = new Repository(env.DB);
    const title = await repo.upsertTitle({
      mediaType: 'series',
      tmdbId: 1001,
      name: 'Moving Show',
      releaseYear: 2025,
      releaseDate: '2025-01-01',
      overviewShort: null,
      genres: ['Drama'],
      voteAverage: 8.0,
      voteCount: 300,
      nowIso: '2026-12-20T00:00:00Z',
    });
    const { season } = await repo.upsertSeason({
      titleId: title.id,
      seasonNumber: 1,
      episodeCount: 8,
      premiereDate: '2026-10-01',
      finaleDate: '2026-11-19',
      dateConfidence: 'confirmed',
      partSummary: null,
      status: 'complete',
      lastCheckedAt: '2026-12-20T00:00:00Z',
      nextCheckAt: '2026-12-27T00:00:00Z',
    });

    // Initially on Netflix
    await repo.syncAvailabilityOk(
      title.id,
      season.id,
      [
        {
          tmdbProviderId: 8,
          name: 'Netflix',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
        },
      ],
      '2026-12-20T00:00:00Z',
    );

    // Transient error marks stale without incrementing miss_count
    await repo.markAvailabilityStale(title.id, season.id);
    let rows = await repo.listAvailabilityForTarget(title.id, season.id);
    expect(rows[0]?.sync_status).toBe('stale');
    expect(rows[0]?.miss_count).toBe(0);

    // Switches to Hulu: 3 consecutive healthy responses omitting Netflix remove Netflix
    for (let i = 1; i <= 3; i++) {
      await repo.syncAvailabilityOk(
        title.id,
        season.id,
        [
          {
            tmdbProviderId: 15,
            name: 'Hulu',
            monetizationType: 'subscription_base',
            availabilityScope: 'season',
          },
        ],
        `2026-12-2${i}T00:00:00Z`,
      );
    }

    rows = await repo.listAvailabilityForTarget(title.id, season.id);
    const netflix = rows.find((r) => r.provider_id === 'netflix');
    const hulu = rows.find((r) => r.provider_id === 'hulu');
    expect(netflix?.miss_count).toBe(3);
    expect(netflix?.sync_status).toBe('removed');
    expect(hulu?.sync_status).toBe('ok');
    expect(hulu?.miss_count).toBe(0);
  });

  it('enforces ON DELETE CASCADE when deleting a source and reactivates dismissed watchlist items', async () => {
    const repo = new Repository(env.DB);
    const title = await repo.upsertTitle({
      mediaType: 'movie',
      tmdbId: 2002,
      name: 'Cascade Film',
      releaseYear: 2026,
      releaseDate: '2026-06-01',
      overviewShort: null,
      genres: ['Comedy'],
      voteAverage: 7.5,
      voteCount: 120,
      nowIso: '2026-12-26T00:00:00Z',
    });

    const source = await repo.createSource({
      name: 'Test Feed',
      feedUrl: 'https://feeds.example.com/test.xml',
      sourceType: 'podcast',
      trustWeight: 12,
      nowIso: '2026-12-26T00:00:00Z',
    });

    await repo.insertSourceMentionIfNew({
      sourceId: source.id,
      titleId: title.id,
      seasonId: null,
      itemGuid: 'g1',
      itemUrl: 'https://feeds.example.com/ep1',
      itemTitle: 'Ep 1',
      shortAttribution: 'Talked about Cascade Film',
      publishedAt: '2026-12-26T00:00:00Z',
    });

    expect((await repo.listInboxJoined('pending')).length).toBe(1);
    await repo.deleteSource(source.id);
    expect((await repo.listInboxJoined('pending')).length).toBe(0);

    // Dismissed -> Queued reactivation
    const added = await repo.addOrReactivateWatchlistItem({
      titleId: title.id,
      seasonId: null,
      notes: 'initial',
      nowIso: '2026-12-26T00:00:00Z',
    });
    expect(added.status).toBe('created');
    await repo.updateWatchlistItem(added.item.id, {
      state: 'dismissed',
      nowIso: '2026-12-26T01:00:00Z',
    });
    const reactivated = await repo.addOrReactivateWatchlistItem({
      titleId: title.id,
      seasonId: null,
      notes: 're-added',
      nowIso: '2026-12-26T02:00:00Z',
    });
    expect(reactivated.status).toBe('reactivated');
    expect(reactivated.item.state).toBe('queued');

    // Dropped -> Queued reactivation
    await repo.updateWatchlistItem(added.item.id, {
      state: 'dropped',
      nowIso: '2026-12-26T03:00:00Z',
    });
    const reactivatedFromDropped = await repo.addOrReactivateWatchlistItem({
      titleId: title.id,
      seasonId: null,
      notes: 'back again',
      nowIso: '2026-12-26T04:00:00Z',
    });
    expect(reactivatedFromDropped.status).toBe('reactivated');
    expect(reactivatedFromDropped.item.state).toBe('queued');
    expect(reactivatedFromDropped.item.notes).toBe('back again');

    // Completed -> Conflict (visible in Watched view, not silently overwritten)
    await repo.updateWatchlistItem(added.item.id, {
      state: 'completed',
      nowIso: '2026-12-26T05:00:00Z',
    });
    const completedConflict = await repo.addOrReactivateWatchlistItem({
      titleId: title.id,
      seasonId: null,
      notes: null,
      nowIso: '2026-12-26T06:00:00Z',
    });
    expect(completedConflict.status).toBe('conflict');
    expect(completedConflict.item.state).toBe('completed');
  });

  it('persists provider logo_path and returns it on watchlist rows', async () => {
    const repo = new Repository(env.DB);
    const provider = await repo.ensureProvider(8, 'Netflix', '/pbpMk2JmcoNnQwx5JGpXngfoWtp.jpg');
    expect(provider.logo_path).toBe('/pbpMk2JmcoNnQwx5JGpXngfoWtp.jpg');

    const title = await repo.upsertTitle({
      mediaType: 'movie',
      tmdbId: 4242,
      name: 'Logo Test Movie',
      releaseYear: 2026,
      releaseDate: '2026-06-01',
      overviewShort: null,
      genres: ['Drama'],
      voteAverage: 7.5,
      voteCount: 200,
      nowIso: '2026-12-26T00:00:00Z',
    });

    await repo.syncAvailabilityOk(
      title.id,
      null,
      [
        {
          tmdbProviderId: 8,
          name: 'Netflix',
          logoPath: '/pbpMk2JmcoNnQwx5JGpXngfoWtp.jpg',
          monetizationType: 'subscription_base',
          availabilityScope: 'movie',
        },
      ],
      '2026-12-26T00:00:00Z',
    );

    const added = await repo.addOrReactivateWatchlistItem({
      titleId: title.id,
      seasonId: null,
      notes: null,
      nowIso: '2026-12-26T00:00:00Z',
    });
    await repo.updateWatchlistItem(added.item.id, {
      providerOverrideId: provider.id,
      nowIso: '2026-12-26T01:00:00Z',
    });

    const rows = await repo.listWatchlistJoined('active');
    const row = rows.find((r) => r.title.id === title.id);
    expect(row?.providerOverrideLogoPath).toBe('/pbpMk2JmcoNnQwx5JGpXngfoWtp.jpg');
    expect(row?.availability[0]?.provider_logo_path).toBe('/pbpMk2JmcoNnQwx5JGpXngfoWtp.jpg');
  });

  it('saves, deduplicates, and returns preferred providers in exact priority order', async () => {
    const repo = new Repository(env.DB);
    expect(await repo.listPreferredProviderIds()).toEqual([]);

    const saved = await repo.savePreferredProviders(
      ['apple_tv_plus', 'netflix', 'apple_tv_plus', 'hulu'],
      '2026-12-26T00:00:00Z',
    );
    expect(saved).toEqual(['apple_tv_plus', 'netflix', 'hulu']);
    expect(await repo.listPreferredProviderIds()).toEqual(['apple_tv_plus', 'netflix', 'hulu']);

    const records = await repo.listPreferredProviders();
    expect(records.map((p) => p.canonical_name)).toEqual(['Apple TV+', 'Netflix', 'Hulu']);

    expect(await repo.findMissingProviderId(['netflix', 'nonexistent'])).toBe('nonexistent');
    expect(await repo.findMissingProviderId(['netflix', 'hulu'])).toBeNull();

    // Reordering replaces the previous list
    await repo.savePreferredProviders(['hulu', 'max'], '2026-12-26T01:00:00Z');
    expect(await repo.listPreferredProviderIds()).toEqual(['hulu', 'max']);
  });

  it('applies initial providerOverrideId on create and preserves existing assignment on reactivate', async () => {
    const repo = new Repository(env.DB);
    const title = await repo.upsertTitle({
      mediaType: 'movie',
      tmdbId: 5555,
      name: 'Reactivation Test Movie',
      releaseYear: 2026,
      releaseDate: '2026-07-01',
      overviewShort: null,
      genres: ['Drama'],
      voteAverage: 7.0,
      voteCount: 150,
      nowIso: '2026-12-26T00:00:00Z',
    });

    const created = await repo.addOrReactivateWatchlistItem({
      titleId: title.id,
      seasonId: null,
      notes: null,
      providerOverrideId: 'netflix',
      nowIso: '2026-12-26T00:00:00Z',
    });
    expect(created.item.provider_override_id).toBe('netflix');

    await repo.updateWatchlistItem(created.item.id, {
      state: 'dismissed',
      nowIso: '2026-12-26T01:00:00Z',
    });

    const reactivated = await repo.addOrReactivateWatchlistItem({
      titleId: title.id,
      seasonId: null,
      notes: null,
      providerOverrideId: 'hulu',
      nowIso: '2026-12-26T02:00:00Z',
    });
    expect(reactivated.status).toBe('reactivated');
    expect(reactivated.item.provider_override_id).toBe('netflix');
  });

  it('validates and saves global watchlist order with more than 100 items', async () => {
    const repo = new Repository(env.DB);
    const nowIso = '2026-12-27T00:00:00Z';
    const count = 120;
    const stmts: D1PreparedStatement[] = [];
    const ids: string[] = [];

    for (let i = 1; i <= count; i++) {
      const titleId = `t-bulk-${i}`;
      const wlId = `w-bulk-${i}`;
      ids.push(wlId);
      stmts.push(
        env.DB.prepare(
          `INSERT INTO titles (
             id, media_type, tmdb_id, name, release_year, release_date,
             overview_short, poster_path, genres_json, vote_average, vote_count,
             sync_status, last_checked_at, last_changed_at, next_check_at, created_at
           ) VALUES (?, 'movie', ?, ?, 2026, '2026-01-01', NULL, NULL, '[]', 7.0, 100, 'ok', ?, ?, ?, ?)`,
        ).bind(titleId, 900000 + i, `Bulk Title ${i}`, nowIso, nowIso, nowIso, nowIso),
        env.DB.prepare(
          `INSERT INTO watchlist_items (
             id, title_id, season_id, state, notes, added_at, updated_at
           ) VALUES (?, ?, NULL, 'queued', NULL, ?, ?)`,
        ).bind(wlId, titleId, nowIso, nowIso),
      );
    }
    await env.DB.batch(stmts);

    expect(await repo.findMissingWatchlistItemId(ids)).toBeNull();
    expect(await repo.findMissingWatchlistItemId([...ids, 'w-bulk-missing'])).toBe(
      'w-bulk-missing',
    );

    // Move item #11 to position #1
    const reordered = [ids[10]!, ...ids.slice(0, 10), ...ids.slice(11)];
    const saved = await repo.saveWatchlistOrder(reordered, nowIso);
    expect(saved).toEqual(reordered);

    const orderMap = await repo.getWatchlistOrder();
    expect(orderMap.get(ids[10]!)).toBe(0);
    expect(orderMap.get(ids[0]!)).toBe(1);
    expect(orderMap.get(ids[count - 1]!)).toBe(count - 1);

    // Swapping two adjacent items should only update those two rows' updated_at timestamps
    const swapIso = '2026-12-27T01:00:00Z';
    const swapped = [...reordered];
    [swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!];
    await repo.saveWatchlistOrder(swapped, swapIso);

    const { results: updatedRows } = await env.DB.prepare(
      'SELECT watchlist_item_id, position, updated_at FROM watchlist_order WHERE updated_at = ?',
    )
      .bind(swapIso)
      .all<{ watchlist_item_id: string; position: number; updated_at: string }>();
    expect(updatedRows).toHaveLength(2);
    expect(updatedRows.map((r) => r.watchlist_item_id).sort()).toEqual(
      [swapped[0]!, swapped[1]!].sort(),
    );

    // Saving the exact same order again should be a no-op (zero rows written)
    const noopIso = '2026-12-27T02:00:00Z';
    await repo.saveWatchlistOrder(swapped, noopIso);
    const { results: noopRows } = await env.DB.prepare(
      'SELECT watchlist_item_id FROM watchlist_order WHERE updated_at = ?',
    )
      .bind(noopIso)
      .all<{ watchlist_item_id: string }>();
    expect(noopRows).toHaveLength(0);
  });

  it('uses targeted indexes on hot watchlist, inbox, availability, and scoring queries', async () => {
    const explain = async (sql: string): Promise<string> => {
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).all<{
        detail: string;
      }>();
      return results.map((r) => r.detail).join(' | ');
    };

    const availTargetSeason = await explain(
      `SELECT a.*, p.canonical_name AS provider_name, p.is_addon AS provider_is_addon_int
       FROM availability a
       JOIN providers p ON p.id = a.provider_id
       WHERE a.title_id = 't1' AND a.season_id = 's1' AND a.region = 'US'`,
    );
    expect(availTargetSeason).toContain('idx_availability_title_season_region');

    const availTargetMovie = await explain(
      `SELECT a.*, p.canonical_name AS provider_name, p.is_addon AS provider_is_addon_int
       FROM availability a
       JOIN providers p ON p.id = a.provider_id
       WHERE a.title_id = 't1' AND a.season_id IS NULL AND a.region = 'US'`,
    );
    expect(availTargetMovie).toContain('idx_availability_title_season_region');

    const watchlistSeasons = await explain(
      `SELECT s.*
       FROM watchlist_items w
       JOIN seasons s ON s.title_id = w.title_id
       WHERE w.state IN ('queued', 'watching')
       ORDER BY s.title_id ASC, s.season_number DESC`,
    );
    expect(watchlistSeasons).toContain('idx_watchlist_items_state_added');
    expect(watchlistSeasons).not.toContain('SCAN w');

    const watchlistAvail = await explain(
      `SELECT a.*
       FROM watchlist_items w
       JOIN availability a ON a.title_id = w.title_id AND a.region = 'US'
       WHERE w.state IN ('queued', 'watching')`,
    );
    expect(watchlistAvail).toContain('idx_watchlist_items_state_added');
    expect(watchlistAvail).toContain('idx_availability_title_season_region');

    const inboxAvail = await explain(
      `SELECT DISTINCT a.*, p.canonical_name AS provider_name, p.is_addon AS provider_is_addon_int
       FROM source_mentions m
       JOIN availability a ON a.title_id = m.title_id AND a.region = 'US'
       JOIN providers p ON p.id = a.provider_id
       WHERE m.review_status = 'pending'`,
    );
    expect(inboxAvail).toContain('idx_mentions_status_pub');
    expect(inboxAvail).toContain('idx_availability_title_season_region');

    const highRated = await explain(
      `SELECT t.genres_json
       FROM watchlist_items w
       JOIN titles t ON t.id = w.title_id
       WHERE w.user_rating >= 4`,
    );
    expect(highRated).toContain('idx_watchlist_items_high_rating');

    const watchedSeasons = await explain(
      `SELECT s.*
       FROM watchlist_items w
       CROSS JOIN seasons s ON s.title_id = w.title_id
       WHERE w.state = 'completed'
       ORDER BY s.title_id ASC, s.season_number DESC`,
    );
    expect(watchedSeasons).toContain('idx_watchlist_items_state_added');
    expect(watchedSeasons).not.toContain('SCAN w');

    const visibleAvail = await explain(
      `SELECT a.*
       FROM watchlist_items w
       CROSS JOIN availability a ON a.title_id = w.title_id AND a.region = 'US'
       WHERE w.state IN ('queued', 'watching', 'completed')`,
    );
    expect(visibleAvail).toContain('idx_watchlist_items_state_added');
    expect(visibleAvail).toContain('idx_availability_title_season_region');
    expect(visibleAvail).not.toContain('SCAN w');

    const dismissed = await explain(
      `SELECT t.genres_json
       FROM watchlist_items w
       JOIN titles t ON t.id = w.title_id
       WHERE w.state = 'dismissed'`,
    );
    expect(dismissed).toContain('idx_watchlist_items_state_added');
  });
});

