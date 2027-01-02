import {
  AdapterResult,
  AvailabilityAdapter,
  AvailabilityScope,
  EpisodeInfo,
  HydratedMovie,
  HydratedSeries,
  MetadataAdapter,
  MonetizationType,
  ProviderRecord,
  RawTmdbWatchProvidersUs,
  SearchResult,
  SubrequestBudget,
  UpstreamProvider,
} from '../domain/types';
import { selectLatestSeason } from '../domain/dates';
import { buildFallbackQueries, rankFuzzyResults } from '../domain/fuzzy';

const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const ADDON_NAME_REGEX = /(Amazon|Apple TV|Roku) Channel$/i;

interface TmdbSearchMultiItem {
  id?: number;
  media_type?: string;
  name?: string;
  title?: string;
  first_air_date?: string;
  release_date?: string;
  overview?: string;
  vote_average?: number;
}

interface TmdbGenreObj {
  id: number;
  name: string;
}

interface TmdbTvDetailResponse {
  id: number;
  name: string;
  first_air_date?: string | null;
  overview?: string | null;
  poster_path?: string | null;
  genres?: TmdbGenreObj[];
  vote_average?: number;
  vote_count?: number;
  seasons?: Array<{
    season_number: number;
    air_date?: string | null;
    episode_count?: number;
  }>;
  'watch/providers'?: {
    results?: {
      US?: RawTmdbWatchProvidersUs;
    };
  };
}

interface TmdbSeasonDetailResponse {
  season_number: number;
  episodes?: Array<{
    episode_number: number;
    air_date?: string | null;
  }>;
  'watch/providers'?: {
    results?: {
      US?: RawTmdbWatchProvidersUs;
    };
  };
}

interface TmdbMovieDetailResponse {
  id: number;
  title: string;
  release_date?: string | null;
  overview?: string | null;
  poster_path?: string | null;
  genres?: TmdbGenreObj[];
  vote_average?: number;
  vote_count?: number;
  'watch/providers'?: {
    results?: {
      US?: RawTmdbWatchProvidersUs;
    };
  };
}

function extractYear(dateStr: string | null | undefined): number | null {
  if (!dateStr || dateStr.length < 4) return null;
  const year = Number(dateStr.slice(0, 4));
  return Number.isFinite(year) && year > 1800 ? year : null;
}

function truncateOverview(overview: string | null | undefined): string | null {
  if (!overview) return null;
  const clean = overview.trim();
  if (!clean) return null;
  return clean.length > 320 ? `${clean.slice(0, 317)}...` : clean;
}

function normalizePosterPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const trimmed = path.trim();
  return trimmed.startsWith('/') ? trimmed : null;
}

export class TmdbAdapter implements MetadataAdapter, AvailabilityAdapter {
  constructor(
    private readonly readToken: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async tmdbGet<T>(
    path: string,
    budget?: SubrequestBudget,
  ): Promise<AdapterResult<T>> {
    if (!this.readToken) {
      return { status: 'transient_error', error: 'TMDB_READ_TOKEN is not configured' };
    }
    if (budget && !budget.consume(1)) {
      return { status: 'rate_limited', error: 'Per-invocation subrequest budget exhausted' };
    }

    try {
      const response = await this.fetchImpl.call(globalThis, `${TMDB_BASE_URL}${path}`, {
        headers: {
          Authorization: `Bearer ${this.readToken}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(8000),
      });

      if (response.status === 429) {
        return { status: 'rate_limited', error: 'TMDB rate limit exceeded (HTTP 429)' };
      }
      if (response.status === 404) {
        return { status: 'ok_empty' };
      }
      if (!response.ok) {
        return {
          status: 'transient_error',
          error: `TMDB returned HTTP ${response.status}`,
        };
      }

      const data = (await response.json()) as T;
      return { status: 'ok', data };
    } catch (err) {
      return {
        status: 'transient_error',
        error: err instanceof Error ? err.message : 'TMDB network error',
      };
    }
  }

  mapUsProviders(
    rawUs: RawTmdbWatchProvidersUs | undefined,
    scope: AvailabilityScope,
    knownProviders: ProviderRecord[],
  ): UpstreamProvider[] {
    if (!rawUs) return [];
    const byTmdbId = new Map<number, ProviderRecord>();
    for (const p of knownProviders) {
      if (p.tmdb_provider_id !== null) {
        byTmdbId.set(p.tmdb_provider_id, p);
      }
    }

    const dedup = new Map<string, UpstreamProvider>();
    const addBucket = (
      entries: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }> | undefined,
      baseType: MonetizationType,
    ) => {
      if (!entries) return;
      for (const entry of entries) {
        if (typeof entry.provider_id !== 'number' || !entry.provider_name) continue;
        let monetization = baseType;
        if (baseType === 'subscription_base') {
          const known = byTmdbId.get(entry.provider_id);
          const isAddon =
            known !== undefined
              ? known.is_addon === 1
              : ADDON_NAME_REGEX.test(entry.provider_name.trim());
          monetization = isAddon ? 'add_on_channel' : 'subscription_base';
        }
        const key = `${entry.provider_id}|${monetization}`;
        if (!dedup.has(key)) {
          dedup.set(key, {
            tmdbProviderId: entry.provider_id,
            name: entry.provider_name.trim(),
            logoPath: entry.logo_path ?? null,
            monetizationType: monetization,
            availabilityScope: scope,
          });
        }
      }
    };

    addBucket(rawUs.flatrate, 'subscription_base');
    addBucket(rawUs.free, 'free_with_ads');
    addBucket(rawUs.ads, 'free_with_ads');
    addBucket(rawUs.rent, 'rent_buy_excluded');
    addBucket(rawUs.buy, 'rent_buy_excluded');

    return [...dedup.values()];
  }

  private async searchMultiOnce(
    query: string,
    budget?: SubrequestBudget,
  ): Promise<AdapterResult<SearchResult[]>> {
    let encoded: string;
    try {
      encoded = encodeURIComponent(query);
    } catch {
      return { status: 'schema_error', error: 'Invalid query encoding' };
    }
    const res = await this.tmdbGet<{ results?: TmdbSearchMultiItem[] }>(
      `/search/multi?query=${encoded}&include_adult=false&language=en-US&page=1`,
      budget,
    );
    if (res.status !== 'ok') return res;
    if (!Array.isArray(res.data.results)) {
      return { status: 'schema_error', error: 'TMDB search response missing results array' };
    }

    const mapped: SearchResult[] = [];
    for (const item of res.data.results) {
      if (typeof item.id !== 'number') continue;
      if (item.media_type !== 'tv' && item.media_type !== 'movie') continue;
      const mediaType = item.media_type === 'tv' ? 'series' : 'movie';
      const name = (mediaType === 'series' ? item.name : item.title)?.trim();
      if (!name) continue;
      const dateStr = mediaType === 'series' ? item.first_air_date : item.release_date;

      mapped.push({
        tmdbId: item.id,
        mediaType,
        name,
        releaseYear: extractYear(dateStr),
        overviewShort: truncateOverview(item.overview),
        voteAverage: typeof item.vote_average === 'number' ? item.vote_average : null,
      });
    }

    return mapped.length > 0 ? { status: 'ok', data: mapped } : { status: 'ok_empty' };
  }

  async searchTitles(
    query: string,
    budget?: SubrequestBudget,
  ): Promise<AdapterResult<SearchResult[]>> {
    const trimmed = query.trim();
    const primary = await this.searchMultiOnce(trimmed, budget);
    if (primary.status === 'ok') {
      return { status: 'ok', data: rankFuzzyResults(trimmed, primary.data) };
    }
    if (primary.status !== 'ok_empty') {
      return primary;
    }

    // Primary search returned empty (e.g. minor typo like "Mare of eastown").
    // Expand into bounded fallback sub-queries and re-rank against the original query.
    const fallbacks = buildFallbackQueries(trimmed);
    if (fallbacks.length === 0) {
      return { status: 'ok_empty' };
    }

    const fallbackResults: AdapterResult<SearchResult[]>[] = [];
    if (budget) {
      for (const fq of fallbacks) {
        if (budget.remaining <= 0) break;
        const r = await this.searchMultiOnce(fq, budget);
        fallbackResults.push(r);
        if (r.status === 'rate_limited') break;
      }
    } else {
      fallbackResults.push(...(await Promise.all(fallbacks.map((fq) => this.searchMultiOnce(fq)))));
    }

    const combined: SearchResult[] = [];
    let firstError: AdapterResult<SearchResult[]> | null = null;
    let hadEmptyOrOk = false;

    for (const r of fallbackResults) {
      if (r.status === 'ok') {
        hadEmptyOrOk = true;
        combined.push(...r.data);
      } else if (r.status === 'ok_empty') {
        hadEmptyOrOk = true;
      } else if (!firstError) {
        firstError = r;
      }
    }

    const ranked = rankFuzzyResults(trimmed, combined, { minScore: 0.45 });
    if (ranked.length > 0) {
      return { status: 'ok', data: ranked };
    }
    if (!hadEmptyOrOk && firstError) {
      return firstError;
    }
    return { status: 'ok_empty' };
  }

  async fetchSeriesWithLatestSeason(
    tmdbId: number,
    todayNy: string,
    knownProviders: ProviderRecord[],
    budget?: SubrequestBudget,
  ): Promise<AdapterResult<HydratedSeries>> {
    const tvRes = await this.tmdbGet<TmdbTvDetailResponse>(
      `/tv/${tmdbId}?append_to_response=watch/providers&language=en-US`,
      budget,
    );
    if (tvRes.status !== 'ok') return tvRes;

    const tv = tvRes.data;
    if (typeof tv.id !== 'number' || !tv.name) {
      return { status: 'schema_error', error: 'Invalid TMDB TV response payload' };
    }

    const latestCandidate = selectLatestSeason(
      (tv.seasons ?? []).map((s) => ({
        seasonNumber: s.season_number,
        airDate: s.air_date ?? null,
        episodeCount: s.episode_count ?? 0,
      })),
      todayNy,
    );

    let episodes: EpisodeInfo[] = [];
    let seasonProviders: UpstreamProvider[] = [];
    let episodeCount = latestCandidate?.episodeCount ?? 0;

    if (latestCandidate !== null) {
      const seasonRes = await this.tmdbGet<TmdbSeasonDetailResponse>(
        `/tv/${tmdbId}/season/${latestCandidate.seasonNumber}?append_to_response=watch/providers&language=en-US`,
        budget,
      );
      if (seasonRes.status === 'ok') {
        const rawEpisodes = seasonRes.data.episodes ?? [];
        episodes = rawEpisodes
          .filter((e) => typeof e.episode_number === 'number')
          .map((e) => ({
            episodeNumber: e.episode_number,
            airDate: e.air_date ?? null,
          }));
        episodeCount = Math.max(episodeCount, episodes.length);
        seasonProviders = this.mapUsProviders(
          seasonRes.data['watch/providers']?.results?.US,
          'season',
          knownProviders,
        );
      } else if (seasonRes.status !== 'ok_empty') {
        return seasonRes;
      }
    }

    // Fall back to series-level US watch providers when season-level providers are absent
    const providers =
      seasonProviders.length > 0
        ? seasonProviders
        : this.mapUsProviders(
            tv['watch/providers']?.results?.US,
            'series_fallback',
            knownProviders,
          );

    return {
      status: 'ok',
      data: {
        tmdbId: tv.id,
        mediaType: 'series',
        name: tv.name.trim(),
        releaseYear: extractYear(tv.first_air_date),
        releaseDate: tv.first_air_date ?? null,
        overviewShort: truncateOverview(tv.overview),
        posterPath: normalizePosterPath(tv.poster_path),
        genres: (tv.genres ?? []).map((g) => g.name).filter(Boolean),
        voteAverage: typeof tv.vote_average === 'number' ? tv.vote_average : null,
        voteCount: typeof tv.vote_count === 'number' ? tv.vote_count : null,
        latestSeason:
          latestCandidate !== null
            ? {
                seasonNumber: latestCandidate.seasonNumber,
                episodeCount,
                episodes,
              }
            : null,
        providers,
      },
    };
  }

  async fetchMovie(
    tmdbId: number,
    knownProviders: ProviderRecord[],
    budget?: SubrequestBudget,
  ): Promise<AdapterResult<HydratedMovie>> {
    const res = await this.tmdbGet<TmdbMovieDetailResponse>(
      `/movie/${tmdbId}?append_to_response=watch/providers&language=en-US`,
      budget,
    );
    if (res.status !== 'ok') return res;

    const movie = res.data;
    if (typeof movie.id !== 'number' || !movie.title) {
      return { status: 'schema_error', error: 'Invalid TMDB Movie response payload' };
    }

    const providers = this.mapUsProviders(
      movie['watch/providers']?.results?.US,
      'movie',
      knownProviders,
    );

    return {
      status: 'ok',
      data: {
        tmdbId: movie.id,
        mediaType: 'movie',
        name: movie.title.trim(),
        releaseYear: extractYear(movie.release_date),
        releaseDate: movie.release_date ?? null,
        overviewShort: truncateOverview(movie.overview),
        posterPath: normalizePosterPath(movie.poster_path),
        genres: (movie.genres ?? []).map((g) => g.name).filter(Boolean),
        voteAverage: typeof movie.vote_average === 'number' ? movie.vote_average : null,
        voteCount: typeof movie.vote_count === 'number' ? movie.vote_count : null,
        providers,
      },
    };
  }
}
