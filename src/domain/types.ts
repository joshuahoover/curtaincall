// Core domain types, canonical enums, DTOs, and adapter contracts

export type MediaType = 'series' | 'movie';

export function getTmdbUrl(mediaType: MediaType, tmdbId: number): string {
  return `https://www.themoviedb.org/${mediaType === 'series' ? 'tv' : 'movie'}/${tmdbId}`;
}

export type DateConfidence =
  | 'confirmed'
  | 'estimated'
  | 'all_at_once_drop'
  | 'hiatus_tbd'
  | 'split_part_pending';

export type SeasonStatus = 'upcoming' | 'airing' | 'complete' | 'hiatus';

export type SyncStatus = 'ok' | 'stale' | 'removed';

export type MonetizationType =
  | 'subscription_base'
  | 'add_on_channel'
  | 'free_with_ads'
  | 'rent_buy_excluded';

export type AvailabilityScope = 'season' | 'series_fallback' | 'movie';

export type ReviewStatus = 'pending' | 'approved' | 'dismissed';

export type WatchlistState =
  | 'queued'
  | 'watching'
  | 'completed'
  | 'dropped'
  | 'dismissed';

export type PrefType = 'seed_title' | 'genre_like' | 'genre_avoid';

export type SourceType = 'podcast' | 'newsletter' | 'critic_rss' | 'web_page';

export type UserRole = 'admin' | 'member';

export type ApiErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UPSTREAM_ERROR'
  | 'INTERNAL_ERROR';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  hasPassword: boolean;
  createdAt: string;
}

export type WatchlistViewMode = 'watchlist' | 'watched';
export type GroupByOption = 'none' | 'service' | 'end_date';
export type SortOption = 'custom' | 'score' | 'end_date' | 'service';

export interface WatchlistViewPreferences {
  groupBy: GroupByOption;
  sort: SortOption;
  providerFilter: string;
  includeAddons: boolean;
}

export const DEFAULT_WATCHLIST_VIEW_PREFERENCES: WatchlistViewPreferences = {
  groupBy: 'none',
  sort: 'custom',
  providerFilter: '',
  includeAddons: false,
};

export type EndDateBucket =
  | 'Ready Now (Complete)'
  | 'Finishes Within 30 Days'
  | 'Finishes in 31–90 Days'
  | 'Later (90+ Days)'
  | 'Hiatus / Split / TBD';

export const UNAVAILABLE_SERVICE_GROUP = 'Unavailable / Not Streaming';
export const ALL_TITLES_GROUP_KEY = 'all';
export const ALL_TITLES_GROUP_LABEL = 'All Titles';

export const TMDB_GENRES = [
  'Action',
  'Action & Adventure',
  'Adventure',
  'Animation',
  'Comedy',
  'Crime',
  'Documentary',
  'Drama',
  'Family',
  'Fantasy',
  'History',
  'Horror',
  'Kids',
  'Music',
  'Mystery',
  'News',
  'Reality',
  'Romance',
  'Sci-Fi & Fantasy',
  'Science Fiction',
  'Soap',
  'Talk',
  'Thriller',
  'TV Movie',
  'War',
  'War & Politics',
  'Western',
] as const;

export type TmdbGenre = (typeof TMDB_GENRES)[number];

export const MISS_REMOVAL_THRESHOLD = 3;
export const MAX_SUBREQUESTS_PER_RUN = 60;

// --- Database Record Models ---

export interface TitleRecord {
  id: string;
  media_type: MediaType;
  tmdb_id: number;
  name: string;
  release_year: number | null;
  release_date: string | null;
  overview_short: string | null;
  poster_path: string | null;
  genres_json: string;
  vote_average: number | null;
  vote_count: number | null;
  sync_status: SyncStatus;
  last_checked_at: string | null;
  last_changed_at: string | null;
  next_check_at: string | null;
  created_at: string;
}

export interface SeasonRecord {
  id: string;
  title_id: string;
  season_number: number;
  episode_count: number | null;
  premiere_date: string | null;
  finale_date: string | null;
  date_confidence: DateConfidence;
  part_summary: string | null;
  status: SeasonStatus;
  sync_status: SyncStatus;
  last_checked_at: string;
  last_changed_at: string | null;
  next_check_at: string;
}

export interface ProviderRecord {
  id: string;
  tmdb_provider_id: number | null;
  canonical_name: string;
  is_addon: number; // 0 | 1 in SQLite
  logo_path?: string | null;
}

export interface AvailabilityRecord {
  id: string;
  title_id: string;
  season_id: string | null;
  provider_id: string;
  region: string;
  monetization_type: MonetizationType;
  availability_scope: AvailabilityScope;
  sync_status: SyncStatus;
  miss_count: number;
  last_verified_at: string;
}

export interface AvailabilityWithProvider extends AvailabilityRecord {
  provider_name: string;
  provider_is_addon: boolean;
  provider_logo_path?: string | null;
}

export interface SourceRecord {
  id: string;
  name: string;
  feed_url: string;
  source_type: SourceType;
  trust_weight: number;
  etag: string | null;
  enabled: number; // 0 | 1 in SQLite
  last_polled_at: string | null;
  next_check_at: string;
  consecutive_failures: number;
}

export interface SourceMentionRecord {
  id: string;
  source_id: string;
  title_id: string;
  season_id: string | null;
  item_guid: string;
  item_url: string;
  item_title: string;
  short_attribution: string;
  published_at: string | null;
  review_status: ReviewStatus;
}

export interface UserRecord {
  id: string;
  email: string;
  display_name: string;
  password_hash: string | null;
  role: UserRole;
  created_at: string;
  updated_at: string;
}

export interface SessionRecord {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  created_at: string;
  last_seen_at: string;
}

export interface EmailOtpCodeRecord {
  id: string;
  email: string;
  code_hash: string;
  display_name: string | null;
  attempts: number;
  expires_at: string;
  created_at: string;
}

export interface WatchlistItemRecord {
  id: string;
  user_id: string;
  title_id: string;
  season_id: string | null;
  state: WatchlistState;
  user_rating: number | null;
  provider_override_id: string | null;
  notes: string | null;
  added_at: string;
  updated_at: string;
}

export interface TastePreferenceRecord {
  id: string;
  user_id: string;
  pref_type: PrefType;
  value: string;
  created_at: string;
}

// --- Scoring & Grouping DTOs ---

export interface ScoreReason {
  factor: string;
  delta: number;
  detail: string;
}

export interface ScoreResult {
  score: number;
  reasons: ScoreReason[];
  modelVersion: 'v1-det';
}

export interface WatchlistItemView {
  id: string;
  titleId: string;
  tmdbId: number;
  mediaType: MediaType;
  name: string;
  releaseYear: number | null;
  releaseDate: string | null;
  overviewShort: string | null;
  posterPath: string | null;
  genres: string[];
  voteAverage: number | null;
  voteCount: number | null;
  state: WatchlistState;
  userRating: number | null;
  providerOverrideId: string | null;
  providerOverrideName: string | null;
  providerOverrideLogoPath?: string | null;
  notes: string | null;
  seasonId: string | null;
  seasonNumber: number | null;
  episodeCount: number | null;
  premiereDate: string | null;
  finaleDate: string | null;
  dateConfidence: DateConfidence | null;
  partSummary: string | null;
  seasonStatus: SeasonStatus | null;
  lastCheckedAt: string | null;
  lastChangedAt: string | null;
  availability: Array<{
    providerId: string;
    providerName: string;
    providerLogoPath?: string | null;
    monetizationType: MonetizationType;
    availabilityScope: AvailabilityScope;
    syncStatus: SyncStatus;
    lastVerifiedAt: string;
  }>;
  score: ScoreResult;
  globalRank?: number;
  addedAt: string;
  updatedAt: string;
}

export interface WatchlistGroup {
  key: string;
  label: string;
  items: WatchlistItemView[];
}

export interface WatchlistShareInfo {
  token: string;
  sharePath: string;
  createdAt: string;
}

export interface SharedWatchlistItemView {
  rank: number;
  tmdbId: number;
  mediaType: MediaType;
  name: string;
  releaseYear: number | null;
  posterPath: string | null;
  genres: string[];
  state: WatchlistState;
  userRating: number | null;
  notes: string | null;
  seasonNumber: number | null;
  seasonStatus: SeasonStatus | null;
  finaleDate: string | null;
  dateConfidence: DateConfidence | null;
  providerName: string | null;
  providerLogoPath: string | null;
}

export interface SharedWatchlistResponse {
  ownerDisplayName: string;
  watchlist: SharedWatchlistItemView[];
  watched: SharedWatchlistItemView[];
  updatedAt: string;
}

export interface SearchResult {
  tmdbId: number;
  mediaType: MediaType;
  name: string;
  releaseYear: number | null;
  overviewShort: string | null;
  voteAverage: number | null;
}

export interface TitlePreview {
  tmdbId: number;
  mediaType: MediaType;
  name: string;
  releaseYear: number | null;
  releaseDate: string | null;
  overviewShort: string | null;
  genres: string[];
  voteAverage: number | null;
  voteCount: number | null;
  season: {
    seasonNumber: number;
    episodeCount: number | null;
    premiereDate: string | null;
    finaleDate: string | null;
    dateConfidence: DateConfidence;
    partSummary: string | null;
    status: SeasonStatus;
  } | null;
  providers: Array<{
    tmdbProviderId: number;
    name: string;
    monetizationType: MonetizationType;
    availabilityScope: AvailabilityScope;
  }>;
}

export interface InboxItem {
  id: string;
  sourceId: string;
  sourceName: string;
  sourceType: SourceType;
  trustWeight: number;
  itemUrl: string;
  itemTitle: string;
  shortAttribution: string;
  publishedAt: string | null;
  reviewStatus: ReviewStatus;
  title: {
    id: string;
    tmdbId: number;
    mediaType: MediaType;
    name: string;
    releaseYear: number | null;
    genres: string[];
  };
  season: {
    seasonNumber: number;
    finaleDate: string | null;
    dateConfidence: DateConfidence;
    partSummary: string | null;
    status: SeasonStatus;
  } | null;
  availability: Array<{
    providerId: string;
    providerName: string;
    monetizationType: MonetizationType;
    availabilityScope: AvailabilityScope;
  }>;
  score: ScoreResult;
}

export interface ApiErrorEnvelope {
  error: string;
  code: ApiErrorCode;
}

// --- Adapter Result & Subrequest Budget ---

export type AdapterResult<T> =
  | { status: 'ok'; data: T }
  | { status: 'ok_empty' }
  | {
      status: 'transient_error' | 'rate_limited' | 'schema_error';
      error: string;
    };

export class SubrequestBudget {
  private used = 0;

  constructor(public readonly max: number = MAX_SUBREQUESTS_PER_RUN) {}

  get remaining(): number {
    return Math.max(0, this.max - this.used);
  }

  get count(): number {
    return this.used;
  }

  canSpend(n = 1): boolean {
    return this.used + n <= this.max;
  }

  consume(n = 1): boolean {
    if (!this.canSpend(n)) {
      return false;
    }
    this.used += n;
    return true;
  }
}

// --- External Adapter Contracts ---

export interface EpisodeInfo {
  episodeNumber: number;
  airDate: string | null;
}

export interface UpstreamProvider {
  tmdbProviderId: number;
  name: string;
  logoPath?: string | null;
  monetizationType: MonetizationType;
  availabilityScope: AvailabilityScope;
}

export interface HydratedSeries {
  tmdbId: number;
  mediaType: 'series';
  name: string;
  releaseYear: number | null;
  releaseDate: string | null;
  overviewShort: string | null;
  posterPath: string | null;
  genres: string[];
  voteAverage: number | null;
  voteCount: number | null;
  latestSeason: {
    seasonNumber: number;
    episodeCount: number;
    episodes: EpisodeInfo[];
  } | null;
  providers: UpstreamProvider[];
}

export interface HydratedMovie {
  tmdbId: number;
  mediaType: 'movie';
  name: string;
  releaseYear: number | null;
  releaseDate: string | null;
  overviewShort: string | null;
  posterPath: string | null;
  genres: string[];
  voteAverage: number | null;
  voteCount: number | null;
  providers: UpstreamProvider[];
}

export interface MetadataAdapter {
  searchTitles(
    query: string,
    budget?: SubrequestBudget,
  ): Promise<AdapterResult<SearchResult[]>>;
  fetchSeriesWithLatestSeason(
    tmdbId: number,
    todayNy: string,
    knownProviders: ProviderRecord[],
    budget?: SubrequestBudget,
  ): Promise<AdapterResult<HydratedSeries>>;
  fetchMovie(
    tmdbId: number,
    knownProviders: ProviderRecord[],
    budget?: SubrequestBudget,
  ): Promise<AdapterResult<HydratedMovie>>;
}

export interface AvailabilityAdapter {
  mapUsProviders(
    rawUs: RawTmdbWatchProvidersUs | undefined,
    scope: AvailabilityScope,
    knownProviders: ProviderRecord[],
  ): UpstreamProvider[];
}

export interface RawTmdbWatchProviderEntry {
  provider_id: number;
  provider_name: string;
  logo_path?: string | null;
}

export interface RawTmdbWatchProvidersUs {
  flatrate?: RawTmdbWatchProviderEntry[];
  free?: RawTmdbWatchProviderEntry[];
  ads?: RawTmdbWatchProviderEntry[];
  rent?: RawTmdbWatchProviderEntry[];
  buy?: RawTmdbWatchProviderEntry[];
}

export interface ParsedFeedItem {
  guid: string;
  url: string;
  title: string;
  shortAttribution: string;
  publishedAt: string | null;
  candidateTitles: string[];
}

export interface ParsedFeedResult {
  notModified: boolean;
  etag: string | null;
  items: ParsedFeedItem[];
}

export interface SourceAdapter {
  validateFeedUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string };
  fetchAndParseFeed(
    feedUrl: string,
    etag: string | null,
    budget?: SubrequestBudget,
    sourceType?: SourceType,
  ): Promise<AdapterResult<ParsedFeedResult>>;
}
