import type {
  AuthUser,
  GroupByOption,
  InboxItem,
  MediaType,
  ReviewStatus,
  SearchResult,
  SharedWatchlistResponse,
  SortOption,
  SourceRecord,
  SourceType,
  TitlePreview,
  WatchlistGroup,
  WatchlistShareInfo,
  WatchlistState,
  WatchlistViewMode,
  WatchlistViewPreferences,
} from '../domain/types';

export interface ProviderDto {
  id: string;
  tmdbProviderId: number | null;
  canonicalName: string;
  isAddon: boolean;
  logoPath: string | null;
}

export interface PreferencesResponse {
  seedTitles: Array<{
    id: string;
    titleId: string;
    name: string;
    mediaType: MediaType;
    genres: string[];
  }>;
  genreLikes: Array<{ id: string; value: string }>;
  genreAvoids: Array<{ id: string; value: string }>;
  canonicalGenres: string[];
}

export interface RefreshStatsResponse {
  feedsPolled: number;
  mentionsCreated: number;
  mediaRefreshed: number;
  subrequestsUsed: number;
}

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
  if (res.status === 204) {
    return undefined as T;
  }

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg =
      typeof data.error === 'string' ? data.error : `Request failed (HTTP ${res.status})`;
    const code = typeof data.code === 'string' ? data.code : undefined;
    throw new ApiRequestError(msg, res.status, code);
  }
  return data as T;
}

export const api = {
  // --- Auth & Account ---

  getCurrentUser(): Promise<{ user: AuthUser | null; accessLoginEnabled?: boolean }> {
    return requestJson('/api/auth/me');
  },

  requestEmailOtp(body: {
    email: string;
    display_name?: string;
  }): Promise<{
    ok: boolean;
    email: string;
    expiresInSeconds: number;
    cooldownSeconds: number;
  }> {
    return requestJson('/api/auth/otp/request', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  verifyEmailOtp(body: {
    email: string;
    code: string;
    display_name?: string;
  }): Promise<{ user: AuthUser; isNewUser: boolean }> {
    return requestJson('/api/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  signup(body: {
    email: string;
    password: string;
    display_name?: string;
  }): Promise<{ user: AuthUser }> {
    return requestJson('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  login(body: { email: string; password: string }): Promise<{ user: AuthUser }> {
    return requestJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  logout(): Promise<void> {
    return requestJson('/api/auth/logout', { method: 'POST' });
  },

  updateProfile(displayName: string): Promise<{ user: AuthUser }> {
    return requestJson('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify({ display_name: displayName }),
    });
  },

  updatePassword(body: {
    current_password?: string;
    new_password: string;
  }): Promise<{ user: AuthUser }> {
    return requestJson('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  // --- Providers & Watchlist ---

  getProviders(): Promise<{ providers: ProviderDto[] }> {
    return requestJson('/api/providers');
  },

  getPreferredProviders(): Promise<{ preferredProviders: ProviderDto[] }> {
    return requestJson('/api/preferred-providers');
  },

  savePreferredProviders(providerIds: string[]): Promise<{ provider_ids: string[] }> {
    return requestJson('/api/preferred-providers', {
      method: 'PUT',
      body: JSON.stringify({ provider_ids: providerIds }),
    });
  },

  getWatchlist(params: {
    view?: WatchlistViewMode;
    groupBy: GroupByOption;
    sort: SortOption;
    includeAddons: boolean;
  }): Promise<{ groups: WatchlistGroup[] }> {
    const q = new URLSearchParams({
      view: params.view ?? 'watchlist',
      groupBy: params.groupBy,
      sort: params.sort,
      includeAddons: String(params.includeAddons),
    });
    return requestJson(`/api/watchlist?${q.toString()}`);
  },

  searchTitles(query: string, signal?: AbortSignal): Promise<{ results: SearchResult[] }> {
    return requestJson(`/api/titles/search?q=${encodeURIComponent(query)}`, { signal });
  },

  previewTitle(
    mediaType: MediaType,
    tmdbId: number,
  ): Promise<{ preview: TitlePreview }> {
    return requestJson(`/api/titles/${mediaType}/${tmdbId}/preview`);
  },

  addToWatchlist(body: {
    tmdb_id: number;
    media_type: MediaType;
    notes?: string;
  }): Promise<{ item: { id: string } }> {
    return requestJson('/api/watchlist', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateWatchlistItem(
    id: string,
    patch: {
      state?: WatchlistState;
      user_rating?: number | null;
      notes?: string | null;
      provider_override_id?: string | null;
    },
  ): Promise<{ item: { id: string } }> {
    return requestJson(`/api/watchlist/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deleteWatchlistItem(id: string): Promise<void> {
    return requestJson(`/api/watchlist/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  saveWatchlistOrder(itemIds: string[]): Promise<{ item_ids: string[] }> {
    return requestJson('/api/watchlist/order', {
      method: 'PUT',
      body: JSON.stringify({ item_ids: itemIds }),
    });
  },

  getWatchlistPreferences(): Promise<{ preferences: WatchlistViewPreferences }> {
    return requestJson('/api/watchlist/preferences');
  },

  saveWatchlistPreferences(
    preferences: Partial<WatchlistViewPreferences>,
  ): Promise<{ preferences: WatchlistViewPreferences }> {
    return requestJson('/api/watchlist/preferences', {
      method: 'PUT',
      body: JSON.stringify(preferences),
    });
  },

  getOrCreateWatchlistShare(options?: { rotate?: boolean }): Promise<WatchlistShareInfo> {
    return requestJson('/api/watchlist/share', {
      method: 'POST',
      body: options?.rotate ? JSON.stringify({ rotate: true }) : undefined,
    });
  },

  revokeWatchlistShare(): Promise<void> {
    return requestJson('/api/watchlist/share', {
      method: 'DELETE',
    });
  },

  getSharedWatchlist(token: string): Promise<SharedWatchlistResponse> {
    return requestJson(`/api/shared/watchlist/${encodeURIComponent(token)}`);
  },

  getInbox(status: ReviewStatus = 'pending'): Promise<{ items: InboxItem[] }> {
    return requestJson(`/api/inbox?status=${encodeURIComponent(status)}`);
  },

  decideInbox(
    id: string,
    decision: 'approved' | 'dismissed',
  ): Promise<{ mention: { id: string } }> {
    return requestJson(`/api/inbox/${encodeURIComponent(id)}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    });
  },

  getSources(): Promise<{ sources: SourceRecord[] }> {
    return requestJson('/api/sources');
  },

  createSource(body: {
    name: string;
    feed_url: string;
    source_type: SourceType;
    trust_weight: number;
  }): Promise<{ source: SourceRecord }> {
    return requestJson('/api/sources', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateSource(
    id: string,
    patch: { name?: string; trust_weight?: number; enabled?: boolean },
  ): Promise<{ source: SourceRecord }> {
    return requestJson(`/api/sources/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deleteSource(id: string): Promise<void> {
    return requestJson(`/api/sources/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getPreferences(): Promise<PreferencesResponse> {
    return requestJson('/api/preferences');
  },

  addGenrePreference(
    pref_type: 'genre_like' | 'genre_avoid',
    value: string,
  ): Promise<unknown> {
    return requestJson('/api/preferences', {
      method: 'POST',
      body: JSON.stringify({ pref_type, value }),
    });
  },

  addSeedTitlePreference(tmdb_id: number, media_type: MediaType): Promise<unknown> {
    return requestJson('/api/preferences', {
      method: 'POST',
      body: JSON.stringify({ pref_type: 'seed_title', tmdb_id, media_type }),
    });
  },

  deletePreference(id: string): Promise<void> {
    return requestJson(`/api/preferences/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  triggerRefresh(): Promise<RefreshStatsResponse> {
    return requestJson('/api/admin/refresh', { method: 'POST' });
  },
};
