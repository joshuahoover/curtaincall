import { Repository } from '../db/repository';
import {
  computeFeedBackoffNextCheck,
  computeNextCheckAt,
  deriveSeasonConfidence,
  getTodayNewYork,
} from '../domain/dates';
import {
  HydratedMovie,
  HydratedSeries,
  MAX_SUBREQUESTS_PER_RUN,
  MetadataAdapter,
  ProviderRecord,
  SourceAdapter,
  SubrequestBudget,
} from '../domain/types';
import { normalizeTitleForMatch } from '../adapters/rss';

export interface PollSourcesStats {
  feedsPolled: number;
  mentionsCreated: number;
  tmdbLookupsUsed: number;
}

export interface RefreshMediaStats {
  seasonsRefreshed: number;
  moviesRefreshed: number;
}

export interface FullRefreshResult {
  feedsPolled: number;
  mentionsCreated: number;
  mediaRefreshed: number;
  subrequestsUsed: number;
}

const FEED_SUCCESS_INTERVAL_HOURS = 6;

export async function hydrateAndSaveSeries(
  repo: Repository,
  series: HydratedSeries,
  now: Date,
  todayNy: string,
): Promise<{ titleId: string; seasonId: string | null }> {
  const nowIso = now.toISOString();
  const title = await repo.upsertTitle({
    mediaType: 'series',
    tmdbId: series.tmdbId,
    name: series.name,
    releaseYear: series.releaseYear,
    releaseDate: series.releaseDate,
    overviewShort: series.overviewShort,
    posterPath: series.posterPath,
    genres: series.genres,
    voteAverage: series.voteAverage,
    voteCount: series.voteCount,
    syncStatus: 'ok',
    lastCheckedAt: nowIso,
    nowIso,
  });

  let seasonId: string | null = null;
  if (series.latestSeason !== null) {
    const derived = deriveSeasonConfidence(
      series.latestSeason.episodeCount,
      series.latestSeason.episodes,
      todayNy,
    );
    const nextCheckAt = computeNextCheckAt(
      {
        mediaType: 'series',
        status: derived.status,
        dateConfidence: derived.dateConfidence,
        finaleDate: derived.finaleDate,
      },
      now,
      todayNy,
    );

    const { season } = await repo.upsertSeason({
      titleId: title.id,
      seasonNumber: series.latestSeason.seasonNumber,
      episodeCount: series.latestSeason.episodeCount,
      premiereDate: derived.premiereDate,
      finaleDate: derived.finaleDate,
      dateConfidence: derived.dateConfidence,
      partSummary: derived.partSummary,
      status: derived.status,
      syncStatus: 'ok',
      lastCheckedAt: nowIso,
      nextCheckAt,
    });
    seasonId = season.id;
  }

  if (series.providers.length > 0) {
    await repo.syncAvailabilityOk(title.id, seasonId, series.providers, nowIso);
  } else {
    await repo.syncAvailabilityOkEmpty(title.id, seasonId);
  }

  return { titleId: title.id, seasonId };
}

export async function hydrateAndSaveMovie(
  repo: Repository,
  movie: HydratedMovie,
  now: Date,
  todayNy: string,
): Promise<{ titleId: string }> {
  const nowIso = now.toISOString();
  const nextCheckAt = computeNextCheckAt({ mediaType: 'movie' }, now, todayNy);
  const title = await repo.upsertTitle({
    mediaType: 'movie',
    tmdbId: movie.tmdbId,
    name: movie.name,
    releaseYear: movie.releaseYear,
    releaseDate: movie.releaseDate,
    overviewShort: movie.overviewShort,
    posterPath: movie.posterPath,
    genres: movie.genres,
    voteAverage: movie.voteAverage,
    voteCount: movie.voteCount,
    syncStatus: 'ok',
    lastCheckedAt: nowIso,
    nextCheckAt,
    nowIso,
  });

  if (movie.providers.length > 0) {
    await repo.syncAvailabilityOk(title.id, null, movie.providers, nowIso);
  } else {
    await repo.syncAvailabilityOkEmpty(title.id, null);
  }

  return { titleId: title.id };
}

/**
 * Polls due configured RSS/Atom sources under strict per-run subrequest and lookup caps.
 */
export async function pollSourcesBatch(
  repo: Repository,
  rss: SourceAdapter,
  tmdb: MetadataAdapter,
  options: {
    limit?: number;
    maxItemsPerFeed?: number;
    maxTmdbLookups?: number;
    budget?: SubrequestBudget;
    now?: Date;
  } = {},
): Promise<PollSourcesStats> {
  const limit = options.limit ?? 3;
  const maxItemsPerFeed = options.maxItemsPerFeed ?? 10;
  const maxTmdbLookups = options.maxTmdbLookups ?? 5;
  const budget = options.budget ?? new SubrequestBudget(MAX_SUBREQUESTS_PER_RUN);
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const todayNy = getTodayNewYork(now);

  const dueSources = await repo.listDueSources(nowIso, limit);
  if (dueSources.length === 0) {
    return { feedsPolled: 0, mentionsCreated: 0, tmdbLookupsUsed: 0 };
  }

  let knownProviders: ProviderRecord[] | null = null;
  let titleByNormName: Map<string, { id: string; mediaType: 'series' | 'movie' }> | null = null;
  const latestSeasonIdCache = new Map<string, string | null>();

  const ensureTitleIndexLoaded = async (): Promise<
    Map<string, { id: string; mediaType: 'series' | 'movie' }>
  > => {
    if (titleByNormName === null) {
      const existingTitles = await repo.listTitleMatchIndex();
      titleByNormName = new Map();
      for (const t of existingTitles) {
        const norm = normalizeTitleForMatch(t.name);
        if (norm) titleByNormName.set(norm, { id: t.id, mediaType: t.media_type });
      }
    }
    return titleByNormName;
  };

  const ensureProvidersLoaded = async (): Promise<ProviderRecord[]> => {
    if (knownProviders === null) {
      knownProviders = await repo.listProviders();
    }
    return knownProviders;
  };

  let feedsPolled = 0;
  let mentionsCreated = 0;
  let tmdbLookupsUsed = 0;

  for (const source of dueSources) {
    if (!budget.canSpend(1)) break;

    let feedRes: Awaited<ReturnType<SourceAdapter['fetchAndParseFeed']>>;
    try {
      feedRes = await rss.fetchAndParseFeed(
        source.feed_url,
        source.etag,
        budget,
        source.source_type,
      );
    } catch (err) {
      feedRes = {
        status: 'transient_error',
        error: err instanceof Error ? err.message : 'Unexpected feed polling error',
      };
    }
    feedsPolled++;

    if (feedRes.status !== 'ok') {
      const failures = source.consecutive_failures + 1;
      await repo.recordSourcePollFailure(
        source.id,
        failures,
        nowIso,
        computeFeedBackoffNextCheck(failures, now),
      );
      continue;
    }

    const nextCheckSuccess = new Date(
      now.getTime() + FEED_SUCCESS_INTERVAL_HOURS * 60 * 60 * 1000,
    ).toISOString();
    await repo.recordSourcePollSuccess(
      source.id,
      feedRes.data.etag,
      nowIso,
      nextCheckSuccess,
    );

    if (feedRes.data.notModified) continue;

    const items = feedRes.data.items.slice(0, maxItemsPerFeed);
    if (items.length === 0) continue;

    const titleIndex = await ensureTitleIndexLoaded();
    for (const item of items) {
      for (const rawCandidate of item.candidateTitles) {
        const norm = normalizeTitleForMatch(rawCandidate);
        if (!norm) continue;

        let matchedTitleId: string | null = null;
        let matchedSeasonId: string | null = null;

        const existing = titleIndex.get(norm);
        if (existing) {
          matchedTitleId = existing.id;
          if (existing.mediaType === 'series') {
            if (latestSeasonIdCache.has(existing.id)) {
              matchedSeasonId = latestSeasonIdCache.get(existing.id) ?? null;
            } else {
              const latest = await repo.getLatestSeasonForTitle(existing.id);
              matchedSeasonId = latest?.id ?? null;
              latestSeasonIdCache.set(existing.id, matchedSeasonId);
            }
          }
        } else if (tmdbLookupsUsed < maxTmdbLookups && budget.canSpend(2)) {
          // Live TMDB exact normalized match + hydration (counts as 1 lookup slot, 2-3 subrequests max)
          tmdbLookupsUsed++;
          const searchRes = await tmdb.searchTitles(rawCandidate, budget);
          if (searchRes.status === 'ok') {
            const exact = searchRes.data.find(
              (r) => normalizeTitleForMatch(r.name) === norm,
            );
            if (exact) {
              const providers = await ensureProvidersLoaded();
              if (exact.mediaType === 'series' && budget.canSpend(2)) {
                const hydrated = await tmdb.fetchSeriesWithLatestSeason(
                  exact.tmdbId,
                  todayNy,
                  providers,
                  budget,
                );
                if (hydrated.status === 'ok') {
                  const saved = await hydrateAndSaveSeries(repo, hydrated.data, now, todayNy);
                  matchedTitleId = saved.titleId;
                  matchedSeasonId = saved.seasonId;
                  titleIndex.set(norm, { id: saved.titleId, mediaType: 'series' });
                  latestSeasonIdCache.set(saved.titleId, saved.seasonId);
                }
              } else if (exact.mediaType === 'movie' && budget.canSpend(1)) {
                const hydrated = await tmdb.fetchMovie(exact.tmdbId, providers, budget);
                if (hydrated.status === 'ok') {
                  const saved = await hydrateAndSaveMovie(repo, hydrated.data, now, todayNy);
                  matchedTitleId = saved.titleId;
                  titleIndex.set(norm, { id: saved.titleId, mediaType: 'movie' });
                }
              }
            }
          }
        }

        if (matchedTitleId) {
          const inserted = await repo.insertSourceMentionIfNew({
            sourceId: source.id,
            titleId: matchedTitleId,
            seasonId: matchedSeasonId,
            itemGuid: item.guid,
            itemUrl: item.url,
            itemTitle: item.title,
            shortAttribution: item.shortAttribution,
            publishedAt: item.publishedAt,
          });
          if (inserted) mentionsCreated++;
        }
      }
    }
  }

  return { feedsPolled, mentionsCreated, tmdbLookupsUsed };
}

/**
 * Refreshes due seasons and saved movies under the shared SubrequestBudget.
 */
export async function refreshMediaBatch(
  repo: Repository,
  tmdb: MetadataAdapter,
  options: {
    limit?: number;
    budget?: SubrequestBudget;
    now?: Date;
  } = {},
): Promise<RefreshMediaStats> {
  const limit = options.limit ?? 6;
  const budget = options.budget ?? new SubrequestBudget(MAX_SUBREQUESTS_PER_RUN);
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const todayNy = getTodayNewYork(now);

  const knownProviders = await repo.listProviders();
  const dueSeasons = await repo.listDueSeasons(nowIso, limit);
  const remainingSlots = Math.max(0, limit - dueSeasons.length);
  const dueMovies =
    remainingSlots > 0 ? await repo.listDueMovies(nowIso, remainingSlots) : [];

  let seasonsRefreshed = 0;
  let moviesRefreshed = 0;

  for (const { season, title } of dueSeasons) {
    if (!budget.canSpend(2)) break;

    const res = await tmdb.fetchSeriesWithLatestSeason(
      title.tmdb_id,
      todayNy,
      knownProviders,
      budget,
    );
    seasonsRefreshed++;

    if (res.status === 'ok') {
      await hydrateAndSaveSeries(repo, res.data, now, todayNy);
    } else if (res.status === 'ok_empty') {
      await repo.syncAvailabilityOkEmpty(title.id, season.id);
      const nextCheck = computeNextCheckAt(
        {
          mediaType: 'series',
          status: season.status,
          dateConfidence: season.date_confidence,
          finaleDate: season.finale_date,
        },
        now,
        todayNy,
      );
      await repo.upsertSeason({
        titleId: title.id,
        seasonNumber: season.season_number,
        episodeCount: season.episode_count,
        premiereDate: season.premiere_date,
        finaleDate: season.finale_date,
        dateConfidence: season.date_confidence,
        partSummary: season.part_summary,
        status: season.status,
        syncStatus: 'ok',
        lastCheckedAt: nowIso,
        nextCheckAt: nextCheck,
      });
    } else {
      // Transient error / rate limit / schema error: mark stale WITHOUT incrementing miss_count
      await repo.markAvailabilityStale(title.id, season.id);
      const retryAt = new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString();
      await repo.markSeasonStale(season.id, retryAt);
    }
  }

  for (const movie of dueMovies) {
    if (!budget.canSpend(1)) break;

    const res = await tmdb.fetchMovie(movie.tmdb_id, knownProviders, budget);
    moviesRefreshed++;

    if (res.status === 'ok') {
      await hydrateAndSaveMovie(repo, res.data, now, todayNy);
    } else if (res.status === 'ok_empty') {
      await repo.syncAvailabilityOkEmpty(movie.id, null);
      const nextCheckAt = computeNextCheckAt({ mediaType: 'movie' }, now, todayNy);
      await repo.upsertTitle({
        mediaType: 'movie',
        tmdbId: movie.tmdb_id,
        name: movie.name,
        releaseYear: movie.release_year,
        releaseDate: movie.release_date,
        overviewShort: movie.overview_short,
        genres: JSON.parse(movie.genres_json) as string[],
        voteAverage: movie.vote_average,
        voteCount: movie.vote_count,
        syncStatus: 'ok',
        lastCheckedAt: nowIso,
        nextCheckAt,
        nowIso,
      });
    } else {
      await repo.markAvailabilityStale(movie.id, null);
      const retryAt = new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString();
      await repo.markTitleStale(movie.id, retryAt);
    }
  }

  return { seasonsRefreshed, moviesRefreshed };
}

export async function runScheduledRefresh(
  repo: Repository,
  rss: SourceAdapter,
  tmdb: MetadataAdapter,
  now: Date = new Date(),
): Promise<FullRefreshResult> {
  const budget = new SubrequestBudget(MAX_SUBREQUESTS_PER_RUN);
  const nowIso = now.toISOString();
  await repo.deleteExpiredSessions(nowIso);
  await repo.deleteExpiredEmailOtps(nowIso);
  const mediaStats = await refreshMediaBatch(repo, tmdb, {
    limit: 15,
    budget,
    now,
  });
  const sourceStats = await pollSourcesBatch(repo, rss, tmdb, {
    limit: 6,
    maxItemsPerFeed: 10,
    maxTmdbLookups: 10,
    budget,
    now,
  });

  return {
    feedsPolled: sourceStats.feedsPolled,
    mentionsCreated: sourceStats.mentionsCreated,
    mediaRefreshed: mediaStats.seasonsRefreshed + mediaStats.moviesRefreshed,
    subrequestsUsed: budget.count,
  };
}
