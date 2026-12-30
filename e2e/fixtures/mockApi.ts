import type { Page, Route } from '@playwright/test';
import { groupWatchlistItems } from '../../src/domain/grouping';
import {
  DEFAULT_WATCHLIST_VIEW_PREFERENCES,
  TMDB_GENRES,
  type AuthUser,
  type GroupByOption,
  type InboxItem,
  type MediaType,
  type SearchResult,
  type SortOption,
  type SourceRecord,
  type SourceType,
  type TitlePreview,
  type WatchlistItemView,
  type WatchlistState,
  type WatchlistViewPreferences,
} from '../../src/domain/types';
import type {
  PreferencesResponse,
  ProviderDto,
  RefreshStatsResponse,
} from '../../src/ui/api';

const FIXED_TODAY_NY = '2026-06-15';

export interface MockApiState {
  currentUser: AuthUser | null;
  accounts: Array<{ user: AuthUser; password: string }>;
  providers: ProviderDto[];
  preferredProviderIds: string[];
  viewPreferences: WatchlistViewPreferences;
  watchlistItems: WatchlistItemView[];
  customOrderIds: string[];
  inboxItems: InboxItem[];
  sources: SourceRecord[];
  preferences: PreferencesResponse;
  searchCatalog: SearchResult[];
  previews: Record<string, TitlePreview>;
  refreshStats: RefreshStatsResponse;
}

function createInitialState(): MockApiState {
  const providers: ProviderDto[] = [
    { id: 'prov-apple', tmdbProviderId: 350, canonicalName: 'Apple TV+', isAddon: false, logoPath: null },
    { id: 'prov-max', tmdbProviderId: 1899, canonicalName: 'Max', isAddon: false, logoPath: null },
    { id: 'prov-hulu', tmdbProviderId: 15, canonicalName: 'Hulu', isAddon: false, logoPath: null },
    { id: 'prov-netflix', tmdbProviderId: 8, canonicalName: 'Netflix', isAddon: false, logoPath: null },
    { id: 'prov-starz', tmdbProviderId: 43, canonicalName: 'Starz Amazon Channel', isAddon: true, logoPath: null },
  ];

  const watchlistItems: WatchlistItemView[] = [
    {
      id: 'wl-severance',
      titleId: 'title-severance',
      tmdbId: 95396,
      mediaType: 'series',
      name: 'Severance',
      releaseYear: 2022,
      releaseDate: '2022-02-18',
      overviewShort: 'Office employees undergo a surgical procedure dividing work and personal memories.',
      posterPath: null,
      genres: ['Drama', 'Mystery', 'Sci-Fi & Fantasy'],
      voteAverage: 8.4,
      voteCount: 1950,
      state: 'queued',
      userRating: 4.5,
      providerOverrideId: null,
      providerOverrideName: null,
      providerOverrideLogoPath: null,
      notes: 'Heard great things about season 2 finale.',
      seasonId: 'season-severance-2',
      seasonNumber: 2,
      episodeCount: 10,
      premiereDate: '2026-03-01',
      finaleDate: '2026-05-03',
      dateConfidence: 'confirmed',
      partSummary: null,
      seasonStatus: 'complete',
      lastCheckedAt: '2026-06-15T12:00:00Z',
      lastChangedAt: '2026-05-03T12:00:00Z',
      availability: [
        {
          providerId: 'prov-apple',
          providerName: 'Apple TV+',
          providerLogoPath: null,
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-06-15T12:00:00Z',
        },
      ],
      score: {
        score: 92,
        modelVersion: 'v1-det',
        reasons: [
          { factor: 'source_trust', delta: 14, detail: 'Mentioned by The Watch' },
          { factor: 'genre_match', delta: 18, detail: 'Matches Drama & Mystery' },
        ],
      },
      addedAt: '2026-05-10T10:00:00Z',
      updatedAt: '2026-05-10T10:00:00Z',
    },
    {
      id: 'wl-the-pitt',
      titleId: 'title-the-pitt',
      tmdbId: 250307,
      mediaType: 'series',
      name: 'The Pitt',
      releaseYear: 2025,
      releaseDate: '2025-01-09',
      overviewShort: 'Real-time medical drama set in a Pittsburgh emergency room.',
      posterPath: null,
      genres: ['Drama'],
      voteAverage: 8.6,
      voteCount: 620,
      state: 'watching',
      userRating: null,
      providerOverrideId: null,
      providerOverrideName: null,
      providerOverrideLogoPath: null,
      notes: null,
      seasonId: 'season-pitt-2',
      seasonNumber: 2,
      episodeCount: 15,
      premiereDate: '2026-04-02',
      finaleDate: '2026-07-02',
      dateConfidence: 'estimated',
      partSummary: null,
      seasonStatus: 'airing',
      lastCheckedAt: '2026-06-15T12:00:00Z',
      lastChangedAt: '2026-06-10T12:00:00Z',
      availability: [
        {
          providerId: 'prov-max',
          providerName: 'Max',
          providerLogoPath: null,
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-06-15T12:00:00Z',
        },
      ],
      score: {
        score: 86,
        modelVersion: 'v1-det',
        reasons: [{ factor: 'tmdb_rating', delta: 12, detail: 'Strong TMDB rating (8.6)' }],
      },
      addedAt: '2026-05-15T10:00:00Z',
      updatedAt: '2026-05-15T10:00:00Z',
    },
    {
      id: 'wl-the-bear',
      titleId: 'title-the-bear',
      tmdbId: 136315,
      mediaType: 'series',
      name: 'The Bear',
      releaseYear: 2022,
      releaseDate: '2022-06-23',
      overviewShort: 'A young fine-dining chef returns home to run his family sandwich shop.',
      posterPath: null,
      genres: ['Drama', 'Comedy'],
      voteAverage: 8.3,
      voteCount: 1450,
      state: 'queued',
      userRating: null,
      providerOverrideId: null,
      providerOverrideName: null,
      providerOverrideLogoPath: null,
      notes: 'Wait until the full season drops.',
      seasonId: 'season-bear-4',
      seasonNumber: 4,
      episodeCount: 10,
      premiereDate: '2026-06-25',
      finaleDate: '2026-06-25',
      dateConfidence: 'all_at_once_drop',
      partSummary: null,
      seasonStatus: 'upcoming',
      lastCheckedAt: '2026-06-15T12:00:00Z',
      lastChangedAt: '2026-06-12T12:00:00Z',
      availability: [
        {
          providerId: 'prov-hulu',
          providerName: 'Hulu',
          providerLogoPath: null,
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-06-15T12:00:00Z',
        },
      ],
      score: {
        score: 81,
        modelVersion: 'v1-det',
        reasons: [{ factor: 'genre_match', delta: 10, detail: 'Matches Drama' }],
      },
      addedAt: '2026-05-20T10:00:00Z',
      updatedAt: '2026-05-20T10:00:00Z',
    },
  ];

  const inboxItems: InboxItem[] = [
    {
      id: 'inbox-slow-horses',
      sourceId: 'src-the-watch',
      sourceName: 'The Watch',
      sourceType: 'podcast',
      trustWeight: 15,
      itemUrl: 'https://example.com/episodes/slow-horses-s5',
      itemTitle: 'Why "Slow Horses" Remains TV’s Sharpest Spy Thriller',
      shortAttribution: 'Praised as the tightest six-episode thriller of the summer.',
      publishedAt: '2026-06-12T14:00:00Z',
      reviewStatus: 'pending',
      title: {
        id: 'title-slow-horses',
        tmdbId: 95480,
        mediaType: 'series',
        name: 'Slow Horses',
        releaseYear: 2022,
        genres: ['Drama', 'Crime', 'Mystery'],
      },
      season: {
        seasonNumber: 5,
        finaleDate: '2026-06-10',
        dateConfidence: 'confirmed',
        partSummary: null,
        status: 'complete',
      },
      availability: [
        {
          providerId: 'prov-apple',
          providerName: 'Apple TV+',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
        },
      ],
      score: {
        score: 94,
        modelVersion: 'v1-det',
        reasons: [
          { factor: 'source_trust', delta: 15, detail: 'Trusted podcast: The Watch' },
          { factor: 'season_ready', delta: 12, detail: 'Season 5 is complete and ready to binge' },
        ],
      },
    },
    {
      id: 'inbox-andor',
      sourceId: 'src-vulture',
      sourceName: 'Vulture TV',
      sourceType: 'critic_rss',
      trustWeight: 12,
      itemUrl: 'https://example.com/articles/andor-final-arc',
      itemTitle: '"Andor" Wraps With a Masterpiece Finale',
      shortAttribution: 'Critics highlight the final three-episode arc.',
      publishedAt: '2026-06-11T18:00:00Z',
      reviewStatus: 'pending',
      title: {
        id: 'title-andor',
        tmdbId: 83867,
        mediaType: 'series',
        name: 'Andor',
        releaseYear: 2022,
        genres: ['Sci-Fi & Fantasy', 'Action & Adventure', 'Drama'],
      },
      season: {
        seasonNumber: 2,
        finaleDate: '2026-05-13',
        dateConfidence: 'confirmed',
        partSummary: '4 three-episode arcs',
        status: 'complete',
      },
      availability: [
        {
          providerId: 'prov-hulu',
          providerName: 'Hulu',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
        },
      ],
      score: {
        score: 88,
        modelVersion: 'v1-det',
        reasons: [{ factor: 'source_trust', delta: 12, detail: 'Trusted critic RSS: Vulture TV' }],
      },
    },
  ];

  const sources: SourceRecord[] = [
    {
      id: 'src-the-watch',
      name: 'The Watch',
      feed_url: 'https://example.com/feeds/the-watch.xml',
      source_type: 'podcast',
      trust_weight: 15,
      etag: null,
      enabled: 1,
      last_polled_at: '2026-06-15T10:00:00Z',
      next_check_at: '2026-06-16T10:00:00Z',
      consecutive_failures: 0,
    },
  ];

  const preferences: PreferencesResponse = {
    seedTitles: [
      {
        id: 'pref-seed-1',
        titleId: 'title-severance',
        name: 'Severance',
        mediaType: 'series',
        genres: ['Drama', 'Mystery'],
      },
    ],
    genreLikes: [{ id: 'pref-like-1', value: 'Drama' }],
    genreAvoids: [{ id: 'pref-avoid-1', value: 'Reality' }],
    canonicalGenres: [...TMDB_GENRES],
  };

  const searchCatalog: SearchResult[] = [
    {
      tmdbId: 114472,
      mediaType: 'series',
      name: 'Shōgun',
      releaseYear: 2024,
      overviewShort: 'A shipwrecked English navigator enters feudal Japan power struggles.',
      voteAverage: 8.5,
    },
    {
      tmdbId: 693134,
      mediaType: 'movie',
      name: 'Dune: Part Two',
      releaseYear: 2024,
      overviewShort: 'Paul Atreides unites with the Fremen on Arrakis.',
      voteAverage: 8.2,
    },
    {
      tmdbId: 136315,
      mediaType: 'series',
      name: 'The Bear',
      releaseYear: 2022,
      overviewShort: 'A young fine-dining chef returns home to run his family sandwich shop.',
      voteAverage: 8.3,
    },
  ];

  const previews: Record<string, TitlePreview> = {
    'series:114472': {
      tmdbId: 114472,
      mediaType: 'series',
      name: 'Shōgun',
      releaseYear: 2024,
      releaseDate: '2024-02-27',
      overviewShort: 'A shipwrecked English navigator enters feudal Japan power struggles.',
      genres: ['Drama', 'War & Politics'],
      voteAverage: 8.5,
      voteCount: 2300,
      season: {
        seasonNumber: 1,
        episodeCount: 10,
        premiereDate: '2024-02-27',
        finaleDate: '2024-04-23',
        dateConfidence: 'confirmed',
        partSummary: null,
        status: 'complete',
      },
      providers: [
        {
          tmdbProviderId: 15,
          name: 'Hulu',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
        },
      ],
    },
    'movie:693134': {
      tmdbId: 693134,
      mediaType: 'movie',
      name: 'Dune: Part Two',
      releaseYear: 2024,
      releaseDate: '2024-03-01',
      overviewShort: 'Paul Atreides unites with the Fremen on Arrakis.',
      genres: ['Science Fiction', 'Adventure'],
      voteAverage: 8.2,
      voteCount: 5100,
      season: null,
      providers: [
        {
          tmdbProviderId: 1899,
          name: 'Max',
          monetizationType: 'subscription_base',
          availabilityScope: 'movie',
        },
      ],
    },
    'series:136315': {
      tmdbId: 136315,
      mediaType: 'series',
      name: 'The Bear',
      releaseYear: 2022,
      releaseDate: '2022-06-23',
      overviewShort: 'A young fine-dining chef returns home to run his family sandwich shop.',
      genres: ['Drama', 'Comedy'],
      voteAverage: 8.3,
      voteCount: 1450,
      season: {
        seasonNumber: 4,
        episodeCount: 10,
        premiereDate: '2026-06-25',
        finaleDate: '2026-06-25',
        dateConfidence: 'all_at_once_drop',
        partSummary: null,
        status: 'upcoming',
      },
      providers: [
        {
          tmdbProviderId: 15,
          name: 'Hulu',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
        },
      ],
    },
  };

  const defaultAdmin: AuthUser = {
    id: 'owner-legacy',
    email: 'j@joshuahoover.com',
    displayName: 'Joshua',
    role: 'admin',
    hasPassword: true,
    createdAt: '2026-01-01T00:00:00Z',
  };

  return {
    currentUser: defaultAdmin,
    accounts: [{ user: defaultAdmin, password: 'password123' }],
    providers,
    preferredProviderIds: ['prov-apple', 'prov-max'],
    viewPreferences: { ...DEFAULT_WATCHLIST_VIEW_PREFERENCES },
    watchlistItems,
    customOrderIds: watchlistItems.map((i) => i.id),
    inboxItems,
    sources,
    preferences,
    searchCatalog,
    previews,
    refreshStats: {
      feedsPolled: 2,
      mentionsCreated: 3,
      mediaRefreshed: 4,
      subrequestsUsed: 7,
    },
  };
}

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

export async function installMockApi(page: Page): Promise<MockApiState> {
  const state = createInitialState();
  let idCounter = 100;

  // Avoid any accidental live image requests during offline/CI test runs.
  await page.route('https://image.tmdb.org/**', (route) => route.abort());

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const pathname = url.pathname;

    // --- Auth & Account ---
    if (pathname === '/api/auth/me' && method === 'GET') {
      await fulfillJson(route, { user: state.currentUser, accessLoginEnabled: true });
      return;
    }

    if (pathname === '/api/auth/otp/request' && method === 'POST') {
      const body = request.postDataJSON() as { email: string };
      const email = body.email.trim().toLowerCase();
      await fulfillJson(route, {
        ok: true,
        email,
        expiresInSeconds: 600,
        cooldownSeconds: 60,
      });
      return;
    }

    if (pathname === '/api/auth/otp/verify' && method === 'POST') {
      const body = request.postDataJSON() as { email: string; code: string; display_name?: string };
      const email = body.email.trim().toLowerCase();
      if (body.code.trim() !== '123456') {
        await fulfillJson(
          route,
          { error: 'Invalid verification code. Please try again.', code: 'UNAUTHORIZED' },
          401,
        );
        return;
      }
      let existing = state.accounts.find((a) => a.user.email === email);
      let isNewUser = false;
      if (!existing) {
        isNewUser = true;
        const user: AuthUser = {
          id: `user-${++idCounter}`,
          email,
          displayName: body.display_name?.trim() || email.split('@')[0] || 'Member',
          role: 'member',
          hasPassword: false,
          createdAt: '2026-06-15T12:00:00Z',
        };
        existing = { user, password: '' };
        state.accounts.push(existing);
      }
      state.currentUser = existing.user;
      await fulfillJson(route, { user: existing.user, isNewUser });
      return;
    }

    if (pathname === '/api/auth/signup' && method === 'POST') {
      const body = request.postDataJSON() as {
        email: string;
        password: string;
        display_name?: string;
      };
      const email = body.email.trim().toLowerCase();
      if (state.accounts.some((a) => a.user.email === email)) {
        await fulfillJson(
          route,
          { error: 'An account with this email already exists', code: 'CONFLICT' },
          409,
        );
        return;
      }
      const user: AuthUser = {
        id: `user-${++idCounter}`,
        email,
        displayName: body.display_name?.trim() || email.split('@')[0] || 'Member',
        role: 'member',
        hasPassword: true,
        createdAt: '2026-06-15T12:00:00Z',
      };
      state.accounts.push({ user, password: body.password });
      state.currentUser = user;
      await fulfillJson(route, { user }, 201);
      return;
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = request.postDataJSON() as { email: string; password: string };
      const email = body.email.trim().toLowerCase();
      const match = state.accounts.find((a) => a.user.email === email && a.password === body.password);
      if (!match) {
        await fulfillJson(
          route,
          { error: 'Invalid email or password', code: 'UNAUTHORIZED' },
          401,
        );
        return;
      }
      state.currentUser = match.user;
      await fulfillJson(route, { user: match.user });
      return;
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      state.currentUser = null;
      await route.fulfill({ status: 204 });
      return;
    }

    if (pathname === '/api/auth/profile' && method === 'PATCH') {
      if (!state.currentUser) {
        await fulfillJson(route, { error: 'Authentication required', code: 'UNAUTHORIZED' }, 401);
        return;
      }
      const body = request.postDataJSON() as { display_name: string };
      state.currentUser = { ...state.currentUser, displayName: body.display_name.trim() };
      const acc = state.accounts.find((a) => a.user.id === state.currentUser?.id);
      if (acc) acc.user = state.currentUser;
      await fulfillJson(route, { user: state.currentUser });
      return;
    }

    if (pathname === '/api/auth/password' && method === 'POST') {
      if (!state.currentUser) {
        await fulfillJson(route, { error: 'Authentication required', code: 'UNAUTHORIZED' }, 401);
        return;
      }
      const body = request.postDataJSON() as { current_password?: string; new_password: string };
      const acc = state.accounts.find((a) => a.user.id === state.currentUser?.id);
      if (acc && state.currentUser.hasPassword && body.current_password !== acc.password) {
        await fulfillJson(route, { error: 'Current password is incorrect', code: 'UNAUTHORIZED' }, 401);
        return;
      }
      if (acc) {
        acc.password = body.new_password;
        acc.user = { ...acc.user, hasPassword: true };
        state.currentUser = acc.user;
      }
      await fulfillJson(route, { user: state.currentUser });
      return;
    }

    // --- Providers ---
    if (pathname === '/api/providers' && method === 'GET') {
      await fulfillJson(route, { providers: state.providers });
      return;
    }

    if (pathname === '/api/preferred-providers' && method === 'GET') {
      const preferredProviders = state.preferredProviderIds
        .map((id) => state.providers.find((p) => p.id === id))
        .filter((p): p is ProviderDto => Boolean(p));
      await fulfillJson(route, { preferredProviders });
      return;
    }

    if (pathname === '/api/preferred-providers' && method === 'PUT') {
      const body = request.postDataJSON() as { provider_ids?: string[] };
      state.preferredProviderIds = Array.isArray(body.provider_ids) ? body.provider_ids : [];
      await fulfillJson(route, { provider_ids: state.preferredProviderIds });
      return;
    }

    // --- Watchlist Preferences ---
    if (pathname === '/api/watchlist/preferences' && method === 'GET') {
      await fulfillJson(route, { preferences: state.viewPreferences });
      return;
    }

    if (pathname === '/api/watchlist/preferences' && method === 'PUT') {
      const patch = request.postDataJSON() as Partial<WatchlistViewPreferences>;
      state.viewPreferences = { ...state.viewPreferences, ...patch };
      await fulfillJson(route, { preferences: state.viewPreferences });
      return;
    }

    // --- Watchlist Order ---
    if (pathname === '/api/watchlist/order' && method === 'PUT') {
      const body = request.postDataJSON() as { item_ids?: string[] };
      state.customOrderIds = Array.isArray(body.item_ids) ? body.item_ids : [];
      await fulfillJson(route, { item_ids: state.customOrderIds });
      return;
    }

    // --- Watchlist Share ---
    const SHARE_TOKEN = 'mock_share_token_1234567890abcdefghijklmnop';
    if (pathname === '/api/watchlist/share' && method === 'POST') {
      await fulfillJson(route, {
        token: SHARE_TOKEN,
        sharePath: `/share/${SHARE_TOKEN}`,
        createdAt: '2026-06-15T12:00:00Z',
      });
      return;
    }

    const sharedMatch = pathname.match(/^\/api\/shared\/watchlist\/([^/]+)$/);
    if (sharedMatch && method === 'GET') {
      const token = decodeURIComponent(sharedMatch[1]!);
      if (token !== SHARE_TOKEN) {
        await fulfillJson(route, { error: 'Shared watchlist not found', code: 'NOT_FOUND' }, 404);
        return;
      }

      const customOrder = new Map<string, number>();
      state.customOrderIds.forEach((id, idx) => customOrder.set(id, idx));

      const toShared = (items: WatchlistItemView[]) => {
        const ranked =
          groupWatchlistItems(items, {
            groupBy: 'none',
            sort: 'custom',
            includeAddons: true,
            includeRentBuy: false,
            todayNy: FIXED_TODAY_NY,
            customOrder,
          })[0]?.items ?? [];

        return ranked.map((item, idx) => {
          const providerName =
            item.providerOverrideName ??
            item.availability.find((a) => a.syncStatus !== 'removed')?.providerName ??
            null;
          const providerLogoPath =
            item.providerOverrideLogoPath ??
            item.availability.find((a) => a.syncStatus !== 'removed')?.providerLogoPath ??
            null;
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
      };

      const watchlist = toShared(
        state.watchlistItems.filter((item) => item.state === 'queued' || item.state === 'watching'),
      );
      const watched = toShared(state.watchlistItems.filter((item) => item.state === 'completed'));

      await fulfillJson(route, {
        ownerDisplayName: state.currentUser?.displayName ?? 'Joshua',
        watchlist,
        watched,
        updatedAt: '2026-06-15T12:00:00Z',
      });
      return;
    }

    // --- Watchlist Collection ---
    if (pathname === '/api/watchlist' && method === 'GET') {
      const view = url.searchParams.get('view') ?? 'watchlist';
      const groupBy = (url.searchParams.get('groupBy') ?? 'none') as GroupByOption;
      const sort = (url.searchParams.get('sort') ?? 'custom') as SortOption;
      const includeAddons = url.searchParams.get('includeAddons') === 'true';

      const filtered =
        view === 'watched'
          ? state.watchlistItems.filter((item) => item.state === 'completed')
          : state.watchlistItems.filter(
              (item) => item.state === 'queued' || item.state === 'watching',
            );

      const customOrder = new Map<string, number>();
      state.customOrderIds.forEach((id, idx) => customOrder.set(id, idx));

      const groups = groupWatchlistItems(filtered, {
        groupBy,
        sort,
        includeAddons,
        includeRentBuy: false,
        todayNy: FIXED_TODAY_NY,
        customOrder,
      });

      await fulfillJson(route, { groups });
      return;
    }

    if (pathname === '/api/watchlist' && method === 'POST') {
      const body = request.postDataJSON() as {
        tmdb_id: number;
        media_type: MediaType;
        notes?: string;
      };
      const existing = state.watchlistItems.find(
        (item) => item.tmdbId === body.tmdb_id && item.mediaType === body.media_type,
      );
      if (existing) {
        if (existing.state === 'dropped' || existing.state === 'dismissed') {
          existing.state = 'queued';
          if (body.notes) {
            existing.notes = body.notes;
          }
          await fulfillJson(route, { item: { id: existing.id } }, 200);
          return;
        }
        const message =
          existing.state === 'completed'
            ? 'Title is already in your watched list'
            : 'Title is already on your watchlist';
        await fulfillJson(route, { error: message, code: 'CONFLICT' }, 409);
        return;
      }

      const preview = state.previews[`${body.media_type}:${body.tmdb_id}`];
      const newId = `wl-${++idCounter}`;
      const availability = (preview?.providers ?? []).map((p) => {
        const matched = state.providers.find((prov) => prov.tmdbProviderId === p.tmdbProviderId);
        return {
          providerId: matched?.id ?? `prov-${p.tmdbProviderId}`,
          providerName: matched?.canonicalName ?? p.name,
          providerLogoPath: null,
          monetizationType: p.monetizationType,
          availabilityScope: p.availabilityScope,
          syncStatus: 'ok' as const,
          lastVerifiedAt: '2026-06-15T12:00:00Z',
        };
      });

      const created: WatchlistItemView = {
        id: newId,
        titleId: `title-${body.tmdb_id}`,
        tmdbId: body.tmdb_id,
        mediaType: body.media_type,
        name: preview?.name ?? `Title #${body.tmdb_id}`,
        releaseYear: preview?.releaseYear ?? 2025,
        releaseDate: preview?.releaseDate ?? '2025-01-01',
        overviewShort: preview?.overviewShort ?? null,
        posterPath: null,
        genres: preview?.genres ?? ['Drama'],
        voteAverage: preview?.voteAverage ?? 8.0,
        voteCount: preview?.voteCount ?? 1000,
        state: 'queued',
        userRating: null,
        providerOverrideId: null,
        providerOverrideName: null,
        providerOverrideLogoPath: null,
        notes: body.notes ?? null,
        seasonId: preview?.season ? `season-${body.tmdb_id}-${preview.season.seasonNumber}` : null,
        seasonNumber: preview?.season?.seasonNumber ?? null,
        episodeCount: preview?.season?.episodeCount ?? null,
        premiereDate: preview?.season?.premiereDate ?? null,
        finaleDate: preview?.season?.finaleDate ?? null,
        dateConfidence: preview?.season?.dateConfidence ?? null,
        partSummary: preview?.season?.partSummary ?? null,
        seasonStatus: preview?.season?.status ?? null,
        lastCheckedAt: '2026-06-15T12:00:00Z',
        lastChangedAt: '2026-06-15T12:00:00Z',
        availability,
        score: {
          score: 84,
          modelVersion: 'v1-det',
          reasons: [{ factor: 'manual_add', delta: 10, detail: 'Quick-added to watchlist' }],
        },
        addedAt: '2026-06-15T12:00:00Z',
        updatedAt: '2026-06-15T12:00:00Z',
      };

      state.watchlistItems.push(created);
      state.customOrderIds.push(newId);
      await fulfillJson(route, { item: { id: newId } }, 201);
      return;
    }

    // --- Watchlist Item Mutations ---
    const watchlistItemMatch = pathname.match(/^\/api\/watchlist\/([^/]+)$/);
    if (watchlistItemMatch) {
      const itemId = decodeURIComponent(watchlistItemMatch[1]!);
      const item = state.watchlistItems.find((i) => i.id === itemId);
      if (!item) {
        await fulfillJson(route, { error: 'Not found', code: 'NOT_FOUND' }, 404);
        return;
      }

      if (method === 'PATCH') {
        const patch = request.postDataJSON() as {
          state?: WatchlistState;
          user_rating?: number | null;
          notes?: string | null;
          provider_override_id?: string | null;
        };
        if (patch.state !== undefined) item.state = patch.state;
        if (patch.user_rating !== undefined) item.userRating = patch.user_rating;
        if (patch.notes !== undefined) item.notes = patch.notes;
        if (patch.provider_override_id !== undefined) {
          item.providerOverrideId = patch.provider_override_id;
          const provider = state.providers.find((p) => p.id === patch.provider_override_id);
          item.providerOverrideName = provider?.canonicalName ?? null;
        }
        await fulfillJson(route, { item: { id: item.id } });
        return;
      }

      if (method === 'DELETE') {
        state.watchlistItems = state.watchlistItems.filter((i) => i.id !== itemId);
        state.customOrderIds = state.customOrderIds.filter((id) => id !== itemId);
        await route.fulfill({ status: 204 });
        return;
      }
    }

    // --- Search & Preview ---
    if (pathname === '/api/titles/search' && method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const results = state.searchCatalog.filter((entry) =>
        entry.name
          .normalize('NFD')
          .replace(/\p{Diacritic}/gu, '')
          .toLowerCase()
          .includes(q.normalize('NFD').replace(/\p{Diacritic}/gu, '')),
      );
      await fulfillJson(route, { results });
      return;
    }

    const previewMatch = pathname.match(/^\/api\/titles\/(series|movie)\/(\d+)\/preview$/);
    if (previewMatch && method === 'GET') {
      const key = `${previewMatch[1]}:${previewMatch[2]}`;
      const preview = state.previews[key];
      if (!preview) {
        await fulfillJson(route, { error: 'Title preview not found', code: 'NOT_FOUND' }, 404);
        return;
      }
      await fulfillJson(route, { preview });
      return;
    }

    // --- Inbox ---
    if (pathname === '/api/inbox' && method === 'GET') {
      const status = url.searchParams.get('status') ?? 'pending';
      const items = state.inboxItems.filter((i) => i.reviewStatus === status);
      await fulfillJson(route, { items });
      return;
    }

    const inboxDecisionMatch = pathname.match(/^\/api\/inbox\/([^/]+)\/decision$/);
    if (inboxDecisionMatch && method === 'POST') {
      const mentionId = decodeURIComponent(inboxDecisionMatch[1]!);
      const body = request.postDataJSON() as { decision: 'approved' | 'dismissed' };
      const mention = state.inboxItems.find((i) => i.id === mentionId);
      if (!mention) {
        await fulfillJson(route, { error: 'Inbox item not found', code: 'NOT_FOUND' }, 404);
        return;
      }
      mention.reviewStatus = body.decision;

      if (body.decision === 'approved') {
        const newId = `wl-${++idCounter}`;
        state.watchlistItems.push({
          id: newId,
          titleId: mention.title.id,
          tmdbId: mention.title.tmdbId,
          mediaType: mention.title.mediaType,
          name: mention.title.name,
          releaseYear: mention.title.releaseYear,
          releaseDate: null,
          overviewShort: null,
          posterPath: null,
          genres: mention.title.genres,
          voteAverage: 8.4,
          voteCount: 1200,
          state: 'queued',
          userRating: null,
          providerOverrideId: null,
          providerOverrideName: null,
          providerOverrideLogoPath: null,
          notes: `Approved from ${mention.sourceName}`,
          seasonId: mention.season ? `season-${mention.title.tmdbId}` : null,
          seasonNumber: mention.season?.seasonNumber ?? null,
          episodeCount: null,
          premiereDate: null,
          finaleDate: mention.season?.finaleDate ?? null,
          dateConfidence: mention.season?.dateConfidence ?? null,
          partSummary: mention.season?.partSummary ?? null,
          seasonStatus: mention.season?.status ?? null,
          lastCheckedAt: '2026-06-15T12:00:00Z',
          lastChangedAt: '2026-06-15T12:00:00Z',
          availability: mention.availability.map((a) => ({
            ...a,
            providerLogoPath: null,
            syncStatus: 'ok' as const,
            lastVerifiedAt: '2026-06-15T12:00:00Z',
          })),
          score: mention.score,
          addedAt: '2026-06-15T12:00:00Z',
          updatedAt: '2026-06-15T12:00:00Z',
        });
        state.customOrderIds.push(newId);
      }

      await fulfillJson(route, { mention: { id: mentionId } });
      return;
    }

    // --- Sources ---
    if (pathname === '/api/sources' && method === 'GET') {
      await fulfillJson(route, { sources: state.sources });
      return;
    }

    if (pathname === '/api/sources' && method === 'POST') {
      const body = request.postDataJSON() as {
        name: string;
        feed_url: string;
        source_type: SourceType;
        trust_weight: number;
      };
      const source: SourceRecord = {
        id: `src-${++idCounter}`,
        name: body.name,
        feed_url: body.feed_url,
        source_type: body.source_type,
        trust_weight: body.trust_weight,
        etag: null,
        enabled: 1,
        last_polled_at: null,
        next_check_at: '2026-06-16T10:00:00Z',
        consecutive_failures: 0,
      };
      state.sources.push(source);
      await fulfillJson(route, { source }, 201);
      return;
    }

    const sourceMatch = pathname.match(/^\/api\/sources\/([^/]+)$/);
    if (sourceMatch) {
      const sourceId = decodeURIComponent(sourceMatch[1]!);
      const source = state.sources.find((s) => s.id === sourceId);
      if (!source) {
        await fulfillJson(route, { error: 'Source not found', code: 'NOT_FOUND' }, 404);
        return;
      }

      if (method === 'PATCH') {
        const patch = request.postDataJSON() as {
          name?: string;
          trust_weight?: number;
          enabled?: boolean;
        };
        if (patch.name !== undefined) source.name = patch.name;
        if (patch.trust_weight !== undefined) source.trust_weight = patch.trust_weight;
        if (patch.enabled !== undefined) source.enabled = patch.enabled ? 1 : 0;
        await fulfillJson(route, { source });
        return;
      }

      if (method === 'DELETE') {
        state.sources = state.sources.filter((s) => s.id !== sourceId);
        await route.fulfill({ status: 204 });
        return;
      }
    }

    // --- Preferences ---
    if (pathname === '/api/preferences' && method === 'GET') {
      await fulfillJson(route, state.preferences);
      return;
    }

    if (pathname === '/api/preferences' && method === 'POST') {
      const body = request.postDataJSON() as
        | { pref_type: 'genre_like' | 'genre_avoid'; value: string }
        | { pref_type: 'seed_title'; tmdb_id: number; media_type: MediaType };
      const id = `pref-${++idCounter}`;

      if (body.pref_type === 'genre_like') {
        state.preferences.genreLikes.push({ id, value: body.value });
      } else if (body.pref_type === 'genre_avoid') {
        state.preferences.genreAvoids.push({ id, value: body.value });
      } else if (body.pref_type === 'seed_title') {
        const match = state.searchCatalog.find((s) => s.tmdbId === body.tmdb_id);
        state.preferences.seedTitles.push({
          id,
          titleId: `title-${body.tmdb_id}`,
          name: match?.name ?? `Title #${body.tmdb_id}`,
          mediaType: body.media_type,
          genres: ['Drama'],
        });
      }

      await fulfillJson(route, { id }, 201);
      return;
    }

    const prefMatch = pathname.match(/^\/api\/preferences\/([^/]+)$/);
    if (prefMatch && method === 'DELETE') {
      const prefId = decodeURIComponent(prefMatch[1]!);
      state.preferences.seedTitles = state.preferences.seedTitles.filter((p) => p.id !== prefId);
      state.preferences.genreLikes = state.preferences.genreLikes.filter((p) => p.id !== prefId);
      state.preferences.genreAvoids = state.preferences.genreAvoids.filter((p) => p.id !== prefId);
      await route.fulfill({ status: 204 });
      return;
    }

    // --- Manual Refresh ---
    if (pathname === '/api/admin/refresh' && method === 'POST') {
      await fulfillJson(route, state.refreshStats);
      return;
    }

    await fulfillJson(
      route,
      { error: `Unhandled mocked API route: ${method} ${pathname}`, code: 'NOT_FOUND' },
      404,
    );
  });

  return state;
}
