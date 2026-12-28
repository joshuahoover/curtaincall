import { Hono, type Context } from 'hono';
import {
  createInstrumentedD1,
  DEFAULT_HTTP_D1_THRESHOLDS,
  DEFAULT_JOB_D1_THRESHOLDS,
} from '../db/instrumented-db';
import { parseGenresJson, Repository } from '../db/repository';
import { deriveSeasonConfidence, getTodayNewYork } from '../domain/dates';
import { groupWatchlistItems, selectPreferredProviderId } from '../domain/grouping';
import {
  ApiErrorCode,
  ApiErrorEnvelope,
  GroupByOption,
  InboxItem,
  MediaType,
  MetadataAdapter,
  PrefType,
  ReviewStatus,
  SharedWatchlistItemView,
  SharedWatchlistResponse,
  SortOption,
  SourceAdapter,
  SourceType,
  TitlePreview,
  TMDB_GENRES,
  WatchlistItemView,
  WatchlistState,
} from '../domain/types';
import { Env } from '../worker-env';
import { computeDeterministicScore } from '../scoring/engine';
import { TmdbAdapter } from '../adapters/tmdb';
import { RssSourceAdapter } from '../adapters/rss';
import {
  hydrateAndSaveMovie,
  hydrateAndSaveSeries,
  runScheduledRefresh,
} from '../jobs/refresh';
import { createAuthMiddleware, defaultJwtVerifier, JwtVerifier } from './auth';

export interface AppDependencies {
  createTmdb?: (env: Env) => MetadataAdapter;
  createRss?: () => SourceAdapter;
  jwtVerifier?: JwtVerifier;
  now?: () => Date;
}

const VALID_WATCHLIST_STATES = new Set<WatchlistState>([
  'queued',
  'watching',
  'completed',
  'dropped',
  'dismissed',
]);

const VALID_SOURCE_TYPES = new Set<SourceType>([
  'podcast',
  'newsletter',
  'critic_rss',
  'web_page',
]);

const VALID_REVIEW_STATUSES = new Set<ReviewStatus>([
  'pending',
  'approved',
  'dismissed',
]);

const VALID_GROUP_BY_OPTIONS = new Set<GroupByOption>(['none', 'service', 'end_date']);
const VALID_SORT_OPTIONS = new Set<SortOption>(['custom', 'score', 'end_date', 'service']);

const CANONICAL_GENRE_SET = new Set<string>(TMDB_GENRES);

function apiError(error: string, code: ApiErrorCode): ApiErrorEnvelope {
  return { error, code };
}

function parseBoolParam(val: string | undefined, fallback = false): boolean {
  if (val === undefined) return fallback;
  return val === 'true' || val === '1';
}

const SHARE_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

function generateShareToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function resolveSharedProvider(
  item: WatchlistItemView,
): { providerName: string | null; providerLogoPath: string | null } {
  if (item.providerOverrideName) {
    return {
      providerName: item.providerOverrideName,
      providerLogoPath: item.providerOverrideLogoPath ?? null,
    };
  }

  const active = item.availability.filter(
    (a) => a.syncStatus !== 'removed' && a.monetizationType !== 'rent_buy_excluded',
  );
  const preferred =
    active.find(
      (a) => a.monetizationType === 'subscription_base' || a.monetizationType === 'free_with_ads',
    ) ?? active[0];

  if (!preferred) {
    return { providerName: null, providerLogoPath: null };
  }
  return {
    providerName: preferred.providerName,
    providerLogoPath: preferred.providerLogoPath ?? null,
  };
}

type AppEnv = {
  Bindings: Env;
  Variables: {
    db: D1Database;
  };
};

function getRepo(c: Context<AppEnv>): Repository {
  return new Repository(c.get('db'));
}

export function createApp(deps: AppDependencies = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const getTmdb = (env: Env) =>
    deps.createTmdb ? deps.createTmdb(env) : new TmdbAdapter(env.TMDB_READ_TOKEN);
  const getRss = () => (deps.createRss ? deps.createRss() : new RssSourceAdapter());
  const getNow = () => (deps.now ? deps.now() : new Date());

  // Request-scoped D1 performance instrumentation (zero extra queries; logs structured warning if budgets are breached)
  app.use('/api/*', async (c, next) => {
    const instrumented = createInstrumentedD1(c.env.DB);
    c.set('db', instrumented.db);
    try {
      await next();
    } finally {
      const thresholds =
        c.req.path === '/api/admin/refresh'
          ? DEFAULT_JOB_D1_THRESHOLDS
          : DEFAULT_HTTP_D1_THRESHOLDS;
      const logPath = c.req.path.startsWith('/api/shared/watchlist/')
        ? '/api/shared/watchlist/:token'
        : c.req.path;
      instrumented.warnIfExceeded(
        {
          method: c.req.method,
          path: logPath,
          status: c.res.status,
        },
        thresholds,
      );
    }
  });

  // Unauthenticated health probe
  app.get('/health', (c) => c.json({ ok: true }));

  // Unauthenticated read-only shared watchlist endpoint (token-gated)
  app.get('/api/shared/watchlist/:token', async (c) => {
    const token = c.req.param('token');
    c.header('Cache-Control', 'no-store');
    c.header('X-Robots-Tag', 'noindex, nofollow');

    if (!SHARE_TOKEN_REGEX.test(token)) {
      return c.json(apiError('Shared watchlist not found', 'NOT_FOUND'), 404);
    }

    const repo = getRepo(c);
    const share = await repo.getWatchlistShare();
    if (!share || share.token !== token) {
      return c.json(apiError('Shared watchlist not found', 'NOT_FOUND'), 404);
    }

    const [rows, scoringCtx, customOrder] = await Promise.all([
      repo.listWatchlistJoined(true),
      repo.getScoringContext(),
      repo.getWatchlistOrder(),
    ]);

    const itemViews: WatchlistItemView[] = rows.map((row) => {
      const genres = parseGenresJson(row.title.genres_json);
      const score = computeDeterministicScore({
        genres,
        voteAverage: row.title.vote_average,
        voteCount: row.title.vote_count,
        positiveGenres: scoringCtx.positiveGenres,
        explicitAvoidGenres: scoringCtx.explicitAvoidGenres,
        dismissedGenreCounts: scoringCtx.dismissedGenreCounts,
        citingSource: scoringCtx.sourceTrustByTitleId.get(row.title.id) ?? null,
      });

      return {
        id: row.watchlist.id,
        titleId: row.title.id,
        tmdbId: row.title.tmdb_id,
        mediaType: row.title.media_type,
        name: row.title.name,
        releaseYear: row.title.release_year,
        releaseDate: row.title.release_date,
        overviewShort: row.title.overview_short,
        posterPath: row.title.poster_path,
        genres,
        voteAverage: row.title.vote_average,
        voteCount: row.title.vote_count,
        state: row.watchlist.state,
        userRating: row.watchlist.user_rating,
        providerOverrideId: row.watchlist.provider_override_id,
        providerOverrideName: row.providerOverrideName,
        providerOverrideLogoPath: row.providerOverrideLogoPath,
        notes: row.watchlist.notes,
        seasonId: row.season?.id ?? null,
        seasonNumber: row.season?.season_number ?? null,
        episodeCount: row.season?.episode_count ?? null,
        premiereDate: row.season?.premiere_date ?? null,
        finaleDate: row.season?.finale_date ?? null,
        dateConfidence: row.season?.date_confidence ?? null,
        partSummary: row.season?.part_summary ?? null,
        seasonStatus: row.season?.status ?? null,
        lastCheckedAt: row.season?.last_checked_at ?? row.title.last_checked_at,
        lastChangedAt: row.season?.last_changed_at ?? row.title.last_changed_at,
        availability: row.availability.map((a) => ({
          providerId: a.provider_id,
          providerName: a.provider_name,
          providerLogoPath: a.provider_logo_path ?? null,
          monetizationType: a.monetization_type,
          availabilityScope: a.availability_scope,
          syncStatus: a.sync_status,
          lastVerifiedAt: a.last_verified_at,
        })),
        score,
        addedAt: row.watchlist.added_at,
        updatedAt: row.watchlist.updated_at,
      };
    });

    const groups = groupWatchlistItems(itemViews, {
      groupBy: 'none',
      sort: 'custom',
      includeAddons: true,
      includeRentBuy: false,
      todayNy: getTodayNewYork(getNow()),
      customOrder,
    });

    const ranked = groups[0]?.items ?? [];
    let updatedAt = share.createdAt;
    for (const item of ranked) {
      if (item.updatedAt > updatedAt) {
        updatedAt = item.updatedAt;
      }
    }

    const items: SharedWatchlistItemView[] = ranked.map((item, idx) => {
      const { providerName, providerLogoPath } = resolveSharedProvider(item);
      return {
        rank: item.globalRank ?? idx + 1,
        tmdbId: item.tmdbId,
        mediaType: item.mediaType,
        name: item.name,
        releaseYear: item.releaseYear,
        posterPath: item.posterPath,
        genres: item.genres,
        state: item.state,
        userRating: item.userRating,
        notes: item.notes,
        seasonNumber: item.seasonNumber,
        seasonStatus: item.seasonStatus,
        finaleDate: item.finaleDate,
        dateConfidence: item.dateConfidence,
        providerName,
        providerLogoPath,
      };
    });

    const payload: SharedWatchlistResponse = { items, updatedAt };
    return c.json(payload);
  });

  // Auth + CSRF middleware on all other /api/* routes
  app.use('/api/*', createAuthMiddleware(deps.jwtVerifier ?? defaultJwtVerifier));

  // GET /api/providers
  app.get('/api/providers', async (c) => {
    const repo = getRepo(c);
    const providers = await repo.listProviders();
    return c.json({
      providers: providers.map((p) => ({
        id: p.id,
        tmdbProviderId: p.tmdb_provider_id,
        canonicalName: p.canonical_name,
        isAddon: p.is_addon === 1,
        logoPath: p.logo_path ?? null,
      })),
    });
  });

  // GET /api/preferred-providers
  app.get('/api/preferred-providers', async (c) => {
    const repo = getRepo(c);
    const preferred = await repo.listPreferredProviders();
    return c.json({
      preferredProviders: preferred.map((p) => ({
        id: p.id,
        tmdbProviderId: p.tmdb_provider_id,
        canonicalName: p.canonical_name,
        isAddon: p.is_addon === 1,
        logoPath: p.logo_path ?? null,
      })),
    });
  });

  // PUT /api/preferred-providers
  app.put('/api/preferred-providers', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    if (
      !Array.isArray(body.provider_ids) ||
      body.provider_ids.some((id) => typeof id !== 'string' || id.trim() === '')
    ) {
      return c.json(
        apiError('provider_ids must be an array of non-empty provider IDs', 'VALIDATION_ERROR'),
        400,
      );
    }

    const providerIds = body.provider_ids.map((id) => (id as string).trim());
    const repo = getRepo(c);
    const missingId = await repo.findMissingProviderId(providerIds);
    if (missingId !== null) {
      return c.json(apiError(`Unknown provider ID: ${missingId}`, 'VALIDATION_ERROR'), 400);
    }

    const savedIds = await repo.savePreferredProviders(providerIds, getNow().toISOString());
    return c.json({ provider_ids: savedIds });
  });

  // GET /api/watchlist (pure DB read, zero external calls)
  app.get('/api/watchlist', async (c) => {
    const groupByRaw = c.req.query('groupBy') ?? 'none';
    const sortRaw = c.req.query('sort') ?? 'custom';
    if (groupByRaw !== 'none' && groupByRaw !== 'service' && groupByRaw !== 'end_date') {
      return c.json(apiError('Invalid groupBy parameter', 'VALIDATION_ERROR'), 400);
    }
    if (
      sortRaw !== 'custom' &&
      sortRaw !== 'score' &&
      sortRaw !== 'end_date' &&
      sortRaw !== 'service'
    ) {
      return c.json(apiError('Invalid sort parameter', 'VALIDATION_ERROR'), 400);
    }

    const groupBy: GroupByOption = groupByRaw;
    const sort: SortOption = sortRaw;
    const includeAddons = parseBoolParam(c.req.query('includeAddons'), false);
    const includeRentBuy = parseBoolParam(c.req.query('includeRentBuy'), false);
    const includeInactive = parseBoolParam(c.req.query('includeInactive'), false);

    const repo = getRepo(c);
    const [rows, scoringCtx, customOrder] = await Promise.all([
      repo.listWatchlistJoined(includeInactive),
      repo.getScoringContext(),
      sort === 'custom' ? repo.getWatchlistOrder() : Promise.resolve(undefined),
    ]);

    const itemViews: WatchlistItemView[] = rows.map((row) => {
      const genres = parseGenresJson(row.title.genres_json);
      const score = computeDeterministicScore({
        genres,
        voteAverage: row.title.vote_average,
        voteCount: row.title.vote_count,
        positiveGenres: scoringCtx.positiveGenres,
        explicitAvoidGenres: scoringCtx.explicitAvoidGenres,
        dismissedGenreCounts: scoringCtx.dismissedGenreCounts,
        citingSource: scoringCtx.sourceTrustByTitleId.get(row.title.id) ?? null,
      });

      return {
        id: row.watchlist.id,
        titleId: row.title.id,
        tmdbId: row.title.tmdb_id,
        mediaType: row.title.media_type,
        name: row.title.name,
        releaseYear: row.title.release_year,
        releaseDate: row.title.release_date,
        overviewShort: row.title.overview_short,
        posterPath: row.title.poster_path,
        genres,
        voteAverage: row.title.vote_average,
        voteCount: row.title.vote_count,
        state: row.watchlist.state,
        userRating: row.watchlist.user_rating,
        providerOverrideId: row.watchlist.provider_override_id,
        providerOverrideName: row.providerOverrideName,
        providerOverrideLogoPath: row.providerOverrideLogoPath,
        notes: row.watchlist.notes,
        seasonId: row.season?.id ?? null,
        seasonNumber: row.season?.season_number ?? null,
        episodeCount: row.season?.episode_count ?? null,
        premiereDate: row.season?.premiere_date ?? null,
        finaleDate: row.season?.finale_date ?? null,
        dateConfidence: row.season?.date_confidence ?? null,
        partSummary: row.season?.part_summary ?? null,
        seasonStatus: row.season?.status ?? null,
        lastCheckedAt: row.season?.last_checked_at ?? row.title.last_checked_at,
        lastChangedAt: row.season?.last_changed_at ?? row.title.last_changed_at,
        availability: row.availability.map((a) => ({
          providerId: a.provider_id,
          providerName: a.provider_name,
          providerLogoPath: a.provider_logo_path ?? null,
          monetizationType: a.monetization_type,
          availabilityScope: a.availability_scope,
          syncStatus: a.sync_status,
          lastVerifiedAt: a.last_verified_at,
        })),
        score,
        addedAt: row.watchlist.added_at,
        updatedAt: row.watchlist.updated_at,
      };
    });

    const groups = groupWatchlistItems(itemViews, {
      groupBy,
      sort,
      includeAddons,
      includeRentBuy,
      todayNy: getTodayNewYork(getNow()),
      customOrder,
    });

    return c.json({ groups });
  });

  // GET /api/titles/search?q=<query>
  app.get('/api/titles/search', async (c) => {
    const q = (c.req.query('q') ?? '').trim();
    if (q.length < 2) {
      return c.json(
        apiError('Query parameter q must be at least 2 characters', 'VALIDATION_ERROR'),
        400,
      );
    }

    const tmdb = getTmdb(c.env);
    const res = await tmdb.searchTitles(q);
    if (res.status === 'ok') return c.json({ results: res.data });
    if (res.status === 'ok_empty') return c.json({ results: [] });
    return c.json(apiError(res.error, 'UPSTREAM_ERROR'), 502);
  });

  // GET /api/titles/:mediaType/:tmdbId/preview (read-only preview without writing D1)
  app.get('/api/titles/:mediaType/:tmdbId/preview', async (c) => {
    const mediaType = c.req.param('mediaType');
    const tmdbId = Number(c.req.param('tmdbId'));
    if ((mediaType !== 'series' && mediaType !== 'movie') || !Number.isInteger(tmdbId) || tmdbId <= 0) {
      return c.json(apiError('Invalid mediaType or tmdbId', 'VALIDATION_ERROR'), 400);
    }

    const repo = getRepo(c);
    const knownProviders = await repo.listProviders();
    const tmdb = getTmdb(c.env);
    const todayNy = getTodayNewYork(getNow());

    if (mediaType === 'series') {
      const res = await tmdb.fetchSeriesWithLatestSeason(tmdbId, todayNy, knownProviders);
      if (res.status === 'ok_empty') {
        return c.json(apiError('Title not found on TMDB', 'NOT_FOUND'), 404);
      }
      if (res.status !== 'ok') {
        return c.json(apiError(res.error, 'UPSTREAM_ERROR'), 502);
      }

      let seasonPreview: TitlePreview['season'] = null;
      if (res.data.latestSeason) {
        const derived = deriveSeasonConfidence(
          res.data.latestSeason.episodeCount,
          res.data.latestSeason.episodes,
          todayNy,
        );
        seasonPreview = {
          seasonNumber: res.data.latestSeason.seasonNumber,
          episodeCount: res.data.latestSeason.episodeCount,
          premiereDate: derived.premiereDate,
          finaleDate: derived.finaleDate,
          dateConfidence: derived.dateConfidence,
          partSummary: derived.partSummary,
          status: derived.status,
        };
      }

      const preview: TitlePreview = {
        tmdbId: res.data.tmdbId,
        mediaType: 'series',
        name: res.data.name,
        releaseYear: res.data.releaseYear,
        releaseDate: res.data.releaseDate,
        overviewShort: res.data.overviewShort,
        genres: res.data.genres,
        voteAverage: res.data.voteAverage,
        voteCount: res.data.voteCount,
        season: seasonPreview,
        providers: res.data.providers,
      };
      return c.json({ preview });
    }

    const res = await tmdb.fetchMovie(tmdbId, knownProviders);
    if (res.status === 'ok_empty') {
      return c.json(apiError('Movie not found on TMDB', 'NOT_FOUND'), 404);
    }
    if (res.status !== 'ok') {
      return c.json(apiError(res.error, 'UPSTREAM_ERROR'), 502);
    }

    const preview: TitlePreview = {
      tmdbId: res.data.tmdbId,
      mediaType: 'movie',
      name: res.data.name,
      releaseYear: res.data.releaseYear,
      releaseDate: res.data.releaseDate,
      overviewShort: res.data.overviewShort,
      genres: res.data.genres,
      voteAverage: res.data.voteAverage,
      voteCount: res.data.voteCount,
      season: null,
      providers: res.data.providers,
    };
    return c.json({ preview });
  });

  // POST /api/watchlist
  app.post('/api/watchlist', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const tmdbId = Number(body.tmdb_id);
    const mediaType = body.media_type;
    const notes = typeof body.notes === 'string' ? body.notes.trim() || null : null;

    if (
      !Number.isInteger(tmdbId) ||
      tmdbId <= 0 ||
      (mediaType !== 'series' && mediaType !== 'movie')
    ) {
      return c.json(
        apiError('tmdb_id (positive integer) and media_type (series|movie) are required', 'VALIDATION_ERROR'),
        400,
      );
    }

    const repo = getRepo(c);
    const knownProviders = await repo.listProviders();
    const tmdb = getTmdb(c.env);
    const now = getNow();
    const nowIso = now.toISOString();
    const todayNy = getTodayNewYork(now);

    let titleId: string;
    let seasonId: string | null = null;

    if (mediaType === 'series') {
      const res = await tmdb.fetchSeriesWithLatestSeason(tmdbId, todayNy, knownProviders);
      if (res.status === 'ok_empty') {
        return c.json(apiError('Series not found on TMDB', 'NOT_FOUND'), 404);
      }
      if (res.status !== 'ok') {
        return c.json(apiError(res.error, 'UPSTREAM_ERROR'), 502);
      }
      const saved = await hydrateAndSaveSeries(repo, res.data, now, todayNy);
      titleId = saved.titleId;
      seasonId = saved.seasonId;
    } else {
      const res = await tmdb.fetchMovie(tmdbId, knownProviders);
      if (res.status === 'ok_empty') {
        return c.json(apiError('Movie not found on TMDB', 'NOT_FOUND'), 404);
      }
      if (res.status !== 'ok') {
        return c.json(apiError(res.error, 'UPSTREAM_ERROR'), 502);
      }
      const saved = await hydrateAndSaveMovie(repo, res.data, now, todayNy);
      titleId = saved.titleId;
    }

    const [preferredProviderIds, availability] = await Promise.all([
      repo.listPreferredProviderIds(),
      repo.listAvailabilityForTarget(titleId, seasonId),
    ]);
    const providerOverrideId = selectPreferredProviderId(availability, preferredProviderIds);

    const result = await repo.addOrReactivateWatchlistItem({
      titleId,
      seasonId,
      notes,
      providerOverrideId,
      nowIso,
    });

    if (result.status === 'conflict') {
      return c.json(apiError('Title is already on your watchlist', 'CONFLICT'), 409);
    }

    return c.json({ item: result.item }, result.status === 'created' ? 201 : 200);
  });

  // PUT /api/watchlist/order
  app.put('/api/watchlist/order', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    if (
      !Array.isArray(body.item_ids) ||
      body.item_ids.some((id) => typeof id !== 'string' || id.trim() === '')
    ) {
      return c.json(
        apiError('item_ids must be an array of non-empty watchlist item IDs', 'VALIDATION_ERROR'),
        400,
      );
    }

    const itemIds = body.item_ids.map((id) => (id as string).trim());
    const repo = getRepo(c);
    const missingId = await repo.findMissingWatchlistItemId(itemIds);
    if (missingId !== null) {
      return c.json(
        apiError(`Unknown watchlist item ID: ${missingId}`, 'VALIDATION_ERROR'),
        400,
      );
    }

    const savedIds = await repo.saveWatchlistOrder(itemIds, getNow().toISOString());

    return c.json({
      item_ids: savedIds,
    });
  });

  // GET /api/watchlist/preferences
  app.get('/api/watchlist/preferences', async (c) => {
    const repo = getRepo(c);
    const preferences = await repo.getWatchlistViewPreferences();
    return c.json({ preferences });
  });

  // PUT /api/watchlist/preferences
  app.put('/api/watchlist/preferences', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const repo = getRepo(c);
    const current = await repo.getWatchlistViewPreferences();

    let groupBy = current.groupBy;
    if (body.groupBy !== undefined) {
      if (
        typeof body.groupBy !== 'string' ||
        !VALID_GROUP_BY_OPTIONS.has(body.groupBy as GroupByOption)
      ) {
        return c.json(apiError('Invalid groupBy preference', 'VALIDATION_ERROR'), 400);
      }
      groupBy = body.groupBy as GroupByOption;
    }

    let sort = current.sort;
    if (body.sort !== undefined) {
      if (typeof body.sort !== 'string' || !VALID_SORT_OPTIONS.has(body.sort as SortOption)) {
        return c.json(apiError('Invalid sort preference', 'VALIDATION_ERROR'), 400);
      }
      sort = body.sort as SortOption;
    }

    let providerFilter = current.providerFilter;
    if (body.providerFilter !== undefined) {
      if (typeof body.providerFilter !== 'string') {
        return c.json(
          apiError('providerFilter must be a string', 'VALIDATION_ERROR'),
          400,
        );
      }
      providerFilter = body.providerFilter;
    }

    let includeAddons = current.includeAddons;
    if (body.includeAddons !== undefined) {
      if (typeof body.includeAddons !== 'boolean') {
        return c.json(
          apiError('includeAddons must be a boolean', 'VALIDATION_ERROR'),
          400,
        );
      }
      includeAddons = body.includeAddons;
    }

    let includeInactive = current.includeInactive;
    if (body.includeInactive !== undefined) {
      if (typeof body.includeInactive !== 'boolean') {
        return c.json(
          apiError('includeInactive must be a boolean', 'VALIDATION_ERROR'),
          400,
        );
      }
      includeInactive = body.includeInactive;
    }

    const preferences = await repo.saveWatchlistViewPreferences(
      { groupBy, sort, providerFilter, includeAddons, includeInactive },
      getNow().toISOString(),
    );

    return c.json({ preferences });
  });

  // POST /api/watchlist/share (idempotent: returns existing token or creates a new one)
  app.post('/api/watchlist/share', async (c) => {
    const repo = getRepo(c);
    const share = await repo.getOrCreateWatchlistShare(
      generateShareToken(),
      getNow().toISOString(),
    );
    return c.json(share);
  });

  // PATCH /api/watchlist/:id
  app.patch('/api/watchlist/:id', async (c) => {
    const id = c.req.param('id');
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    let state: WatchlistState | undefined;
    if (body.state !== undefined) {
      if (typeof body.state !== 'string' || !VALID_WATCHLIST_STATES.has(body.state as WatchlistState)) {
        return c.json(apiError('Invalid watchlist state', 'VALIDATION_ERROR'), 400);
      }
      state = body.state as WatchlistState;
    }

    let userRating: number | null | undefined;
    if (body.user_rating !== undefined) {
      if (body.user_rating === null) {
        userRating = null;
      } else if (
        typeof body.user_rating === 'number' &&
        Number.isFinite(body.user_rating) &&
        Number.isInteger(body.user_rating * 2) &&
        body.user_rating >= 0.5 &&
        body.user_rating <= 5
      ) {
        userRating = body.user_rating;
      } else {
        return c.json(
          apiError('user_rating must be between 0.5 and 5 in 0.5 increments, or null', 'VALIDATION_ERROR'),
          400,
        );
      }
    }

    let notes: string | null | undefined;
    if (body.notes !== undefined) {
      if (body.notes !== null && typeof body.notes !== 'string') {
        return c.json(apiError('notes must be a string or null', 'VALIDATION_ERROR'), 400);
      }
      notes = typeof body.notes === 'string' ? body.notes : null;
    }

    const repo = getRepo(c);
    let providerOverrideId: string | null | undefined;
    if (body.provider_override_id !== undefined) {
      if (body.provider_override_id === null || body.provider_override_id === '') {
        providerOverrideId = null;
      } else if (typeof body.provider_override_id === 'string') {
        const provider = await repo.getProviderById(body.provider_override_id);
        if (!provider) {
          return c.json(apiError('Unknown provider_override_id', 'VALIDATION_ERROR'), 400);
        }
        providerOverrideId = provider.id;
      } else {
        return c.json(apiError('Invalid provider_override_id', 'VALIDATION_ERROR'), 400);
      }
    }

    const updated = await repo.updateWatchlistItem(id, {
      state,
      userRating,
      notes,
      providerOverrideId,
      nowIso: getNow().toISOString(),
    });
    if (!updated) {
      return c.json(apiError('Watchlist item not found', 'NOT_FOUND'), 404);
    }
    return c.json({ item: updated });
  });

  // DELETE /api/watchlist/:id
  app.delete('/api/watchlist/:id', async (c) => {
    const repo = getRepo(c);
    const deleted = await repo.deleteWatchlistItem(c.req.param('id'));
    if (!deleted) {
      return c.json(apiError('Watchlist item not found', 'NOT_FOUND'), 404);
    }
    return c.body(null, 204);
  });

  // GET /api/inbox?status=pending
  app.get('/api/inbox', async (c) => {
    const statusRaw = c.req.query('status') ?? 'pending';
    if (!VALID_REVIEW_STATUSES.has(statusRaw as ReviewStatus)) {
      return c.json(apiError('Invalid inbox status parameter', 'VALIDATION_ERROR'), 400);
    }

    const repo = getRepo(c);
    const [rows, scoringCtx] = await Promise.all([
      repo.listInboxJoined(statusRaw as ReviewStatus),
      repo.getScoringContext(),
    ]);

    const items: InboxItem[] = rows.map((row) => {
      const genres = parseGenresJson(row.title.genres_json);
      const score = computeDeterministicScore({
        genres,
        voteAverage: row.title.vote_average,
        voteCount: row.title.vote_count,
        positiveGenres: scoringCtx.positiveGenres,
        explicitAvoidGenres: scoringCtx.explicitAvoidGenres,
        dismissedGenreCounts: scoringCtx.dismissedGenreCounts,
        citingSource:
          scoringCtx.sourceTrustByTitleId.get(row.title.id) ??
          (row.source.enabled === 1
            ? { sourceName: row.source.name, trustWeight: row.source.trust_weight }
            : null),
      });

      return {
        id: row.mention.id,
        sourceId: row.source.id,
        sourceName: row.source.name,
        sourceType: row.source.source_type,
        trustWeight: row.source.trust_weight,
        itemUrl: row.mention.item_url,
        itemTitle: row.mention.item_title,
        shortAttribution: row.mention.short_attribution,
        publishedAt: row.mention.published_at,
        reviewStatus: row.mention.review_status,
        title: {
          id: row.title.id,
          tmdbId: row.title.tmdb_id,
          mediaType: row.title.media_type,
          name: row.title.name,
          releaseYear: row.title.release_year,
          genres,
        },
        season: row.season
          ? {
              seasonNumber: row.season.season_number,
              finaleDate: row.season.finale_date,
              dateConfidence: row.season.date_confidence,
              partSummary: row.season.part_summary,
              status: row.season.status,
            }
          : null,
        availability: row.availability
          .filter((a) => a.sync_status !== 'removed')
          .map((a) => ({
            providerId: a.provider_id,
            providerName: a.provider_name,
            monetizationType: a.monetization_type,
            availabilityScope: a.availability_scope,
          })),
        score,
      };
    });

    return c.json({ items });
  });

  // POST /api/inbox/:id/decision
  app.post('/api/inbox/:id/decision', async (c) => {
    const id = c.req.param('id');
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const decision = body.decision;
    if (decision !== 'approved' && decision !== 'dismissed') {
      return c.json(
        apiError("decision must be 'approved' or 'dismissed'", 'VALIDATION_ERROR'),
        400,
      );
    }

    const repo = getRepo(c);
    const updated = await repo.setSourceMentionStatus(id, decision);
    if (!updated) {
      return c.json(apiError('Inbox mention not found', 'NOT_FOUND'), 404);
    }

    if (decision === 'approved') {
      const seasonId =
        updated.season_id ??
        (await repo.getLatestSeasonForTitle(updated.title_id))?.id ??
        null;
      const [preferredProviderIds, availability] = await Promise.all([
        repo.listPreferredProviderIds(),
        repo.listAvailabilityForTarget(updated.title_id, seasonId),
      ]);
      const providerOverrideId = selectPreferredProviderId(availability, preferredProviderIds);
      await repo.addOrReactivateWatchlistItem({
        titleId: updated.title_id,
        seasonId,
        notes: null,
        providerOverrideId,
        nowIso: getNow().toISOString(),
      });
    }

    return c.json({ mention: updated });
  });

  // GET /api/sources
  app.get('/api/sources', async (c) => {
    const repo = getRepo(c);
    const sources = await repo.listSources();
    return c.json({ sources });
  });

  // POST /api/sources
  app.post('/api/sources', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const feedUrl = typeof body.feed_url === 'string' ? body.feed_url.trim() : '';
    const sourceType = body.source_type;
    const trustWeight =
      body.trust_weight === undefined ? 10 : Number(body.trust_weight);

    if (!name || !feedUrl) {
      return c.json(apiError('name and feed_url are required', 'VALIDATION_ERROR'), 400);
    }
    if (typeof sourceType !== 'string' || !VALID_SOURCE_TYPES.has(sourceType as SourceType)) {
      return c.json(apiError('Invalid source_type', 'VALIDATION_ERROR'), 400);
    }
    if (!Number.isInteger(trustWeight) || trustWeight < 0 || trustWeight > 20) {
      return c.json(apiError('trust_weight must be an integer 0..20', 'VALIDATION_ERROR'), 400);
    }

    const rss = getRss();
    const urlCheck = rss.validateFeedUrl(feedUrl);
    if (!urlCheck.ok) {
      return c.json(apiError(urlCheck.error, 'VALIDATION_ERROR'), 400);
    }

    const repo = getRepo(c);
    const existing = await repo.getSourceByUrl(urlCheck.url.toString());
    if (existing) {
      return c.json(apiError('A source with this feed_url already exists', 'CONFLICT'), 409);
    }

    const source = await repo.createSource({
      name,
      feedUrl: urlCheck.url.toString(),
      sourceType: sourceType as SourceType,
      trustWeight,
      nowIso: getNow().toISOString(),
    });
    return c.json({ source }, 201);
  });

  // PATCH /api/sources/:id
  app.patch('/api/sources/:id', async (c) => {
    const id = c.req.param('id');
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    let name: string | undefined;
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return c.json(apiError('name must be a non-empty string', 'VALIDATION_ERROR'), 400);
      }
      name = body.name.trim();
    }

    let trustWeight: number | undefined;
    if (body.trust_weight !== undefined) {
      const n = Number(body.trust_weight);
      if (!Number.isInteger(n) || n < 0 || n > 20) {
        return c.json(apiError('trust_weight must be an integer 0..20', 'VALIDATION_ERROR'), 400);
      }
      trustWeight = n;
    }

    let enabled: boolean | undefined;
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') {
        return c.json(apiError('enabled must be a boolean', 'VALIDATION_ERROR'), 400);
      }
      enabled = body.enabled;
    }

    const repo = getRepo(c);
    const source = await repo.updateSource(id, { name, trustWeight, enabled });
    if (!source) {
      return c.json(apiError('Source not found', 'NOT_FOUND'), 404);
    }
    return c.json({ source });
  });

  // DELETE /api/sources/:id
  app.delete('/api/sources/:id', async (c) => {
    const repo = getRepo(c);
    const deleted = await repo.deleteSource(c.req.param('id'));
    if (!deleted) {
      return c.json(apiError('Source not found', 'NOT_FOUND'), 404);
    }
    return c.body(null, 204);
  });

  // GET /api/preferences
  app.get('/api/preferences', async (c) => {
    const repo = getRepo(c);
    const [prefs, seedTitleMap] = await Promise.all([
      repo.listPreferences(),
      repo.listSeedPreferenceTitles(),
    ]);

    const seedTitles: Array<{
      id: string;
      titleId: string;
      name: string;
      mediaType: MediaType;
      genres: string[];
    }> = [];
    const genreLikes: Array<{ id: string; value: string }> = [];
    const genreAvoids: Array<{ id: string; value: string }> = [];

    for (const p of prefs) {
      if (p.pref_type === 'seed_title') {
        const title = seedTitleMap.get(p.value);
        if (title) {
          seedTitles.push({
            id: p.id,
            titleId: title.id,
            name: title.name,
            mediaType: title.media_type,
            genres: parseGenresJson(title.genres_json),
          });
        }
      } else if (p.pref_type === 'genre_like') {
        genreLikes.push({ id: p.id, value: p.value });
      } else if (p.pref_type === 'genre_avoid') {
        genreAvoids.push({ id: p.id, value: p.value });
      }
    }

    return c.json({
      seedTitles,
      genreLikes,
      genreAvoids,
      canonicalGenres: [...TMDB_GENRES],
    });
  });

  // POST /api/preferences
  app.post('/api/preferences', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const prefType = body.pref_type as PrefType | undefined;
    if (prefType !== 'seed_title' && prefType !== 'genre_like' && prefType !== 'genre_avoid') {
      return c.json(apiError('Invalid pref_type', 'VALIDATION_ERROR'), 400);
    }

    const repo = getRepo(c);
    const now = getNow();
    const nowIso = now.toISOString();

    if (prefType === 'genre_like' || prefType === 'genre_avoid') {
      const value = typeof body.value === 'string' ? body.value.trim() : '';
      if (!CANONICAL_GENRE_SET.has(value)) {
        return c.json(
          apiError('Genre must be one of the canonical TMDB genres', 'VALIDATION_ERROR'),
          400,
        );
      }
      const pref = await repo.addPreference(prefType, value, nowIso);
      return c.json({ preference: pref }, 201);
    }

    // prefType === 'seed_title': hydrate/upsert into titles so GET /api/watchlist stays pure-DB
    const tmdbId = Number(body.tmdb_id);
    const mediaType = body.media_type;
    if (
      !Number.isInteger(tmdbId) ||
      tmdbId <= 0 ||
      (mediaType !== 'series' && mediaType !== 'movie')
    ) {
      return c.json(
        apiError('seed_title requires tmdb_id and media_type (series|movie)', 'VALIDATION_ERROR'),
        400,
      );
    }

    let existingTitle = await repo.getTitleByTmdb(mediaType, tmdbId);
    if (!existingTitle) {
      const knownProviders = await repo.listProviders();
      const tmdb = getTmdb(c.env);
      const todayNy = getTodayNewYork(now);

      if (mediaType === 'series') {
        const res = await tmdb.fetchSeriesWithLatestSeason(tmdbId, todayNy, knownProviders);
        if (res.status !== 'ok') {
          return c.json(
            apiError(
              res.status === 'ok_empty' ? 'Series not found on TMDB' : res.error,
              res.status === 'ok_empty' ? 'NOT_FOUND' : 'UPSTREAM_ERROR',
            ),
            res.status === 'ok_empty' ? 404 : 502,
          );
        }
        const saved = await hydrateAndSaveSeries(repo, res.data, now, todayNy);
        existingTitle = await repo.getTitleById(saved.titleId);
      } else {
        const res = await tmdb.fetchMovie(tmdbId, knownProviders);
        if (res.status !== 'ok') {
          return c.json(
            apiError(
              res.status === 'ok_empty' ? 'Movie not found on TMDB' : res.error,
              res.status === 'ok_empty' ? 'NOT_FOUND' : 'UPSTREAM_ERROR',
            ),
            res.status === 'ok_empty' ? 404 : 502,
          );
        }
        const saved = await hydrateAndSaveMovie(repo, res.data, now, todayNy);
        existingTitle = await repo.getTitleById(saved.titleId);
      }
    }

    if (!existingTitle) {
      return c.json(apiError('Failed to persist seed title', 'INTERNAL_ERROR'), 500);
    }

    const pref = await repo.addPreference('seed_title', existingTitle.id, nowIso);
    return c.json({ preference: pref, title: existingTitle }, 201);
  });

  // DELETE /api/preferences/:id
  app.delete('/api/preferences/:id', async (c) => {
    const repo = getRepo(c);
    const deleted = await repo.deletePreference(c.req.param('id'));
    if (!deleted) {
      return c.json(apiError('Preference not found', 'NOT_FOUND'), 404);
    }
    return c.body(null, 204);
  });

  // POST /api/admin/refresh
  app.post('/api/admin/refresh', async (c) => {
    const repo = getRepo(c);
    const stats = await runScheduledRefresh(repo, getRss(), getTmdb(c.env), getNow());
    return c.json(stats);
  });

  return app;
}
