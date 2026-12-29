import { describe, expect, it } from 'vitest';
import {
  classifyEndDateBucket,
  countUniqueWatchlistItems,
  filterWatchlistGroups,
  filterWatchlistGroupsByProvider,
  getSelectableProviders,
  getWatchlistGenreOptions,
  getWatchlistProviderOptions,
  groupWatchlistItems,
  selectPreferredProviderId,
} from '../src/domain/grouping';
import {
  UNAVAILABLE_SERVICE_GROUP,
  WatchlistItemView,
} from '../src/domain/types';

function makeItem(overrides: Partial<WatchlistItemView>): WatchlistItemView {
  return {
    id: 'w-1',
    titleId: 't-1',
    tmdbId: 1,
    mediaType: 'series',
    name: 'Default Show',
    releaseYear: 2026,
    releaseDate: '2026-12-01',
    overviewShort: null,
    posterPath: null,
    genres: ['Drama'],
    voteAverage: 8.0,
    voteCount: 100,
    state: 'queued',
    userRating: null,
    providerOverrideId: null,
    providerOverrideName: null,
    notes: null,
    seasonId: 's-1',
    seasonNumber: 1,
    episodeCount: 8,
    premiereDate: '2026-12-01',
    finaleDate: '2026-12-20',
    dateConfidence: 'confirmed',
    partSummary: null,
    seasonStatus: 'complete',
    lastCheckedAt: '2026-12-26T00:00:00Z',
    lastChangedAt: null,
    availability: [
      {
        providerId: 'netflix',
        providerName: 'Netflix',
        monetizationType: 'subscription_base',
        availabilityScope: 'season',
        syncStatus: 'ok',
        lastVerifiedAt: '2026-12-26T00:00:00Z',
      },
    ],
    score: { score: 75, reasons: [], modelVersion: 'v1-det' },
    addedAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-20T00:00:00Z',
    ...overrides,
  };
}

describe('groupWatchlistItems (by service)', () => {
  it('places multi-provider titles in each qualifying group and puts unavailable items last', () => {
    const multi = makeItem({
      id: 'w-multi',
      name: 'Dual Stream',
      availability: [
        {
          providerId: 'hulu',
          providerName: 'Hulu',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
        {
          providerId: 'disney_plus',
          providerName: 'Disney+',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });
    const addonOnly = makeItem({
      id: 'w-addon',
      name: 'Starz Exclusive',
      availability: [
        {
          providerId: 'starz_amazon',
          providerName: 'Starz (Prime Channel)',
          monetizationType: 'add_on_channel',
          availabilityScope: 'series_fallback',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });

    const groupsNoAddons = groupWatchlistItems([multi, addonOnly], {
      groupBy: 'service',
      sort: 'score',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
    });

    expect(groupsNoAddons.map((g) => g.label)).toEqual([
      'Disney+',
      'Hulu',
      UNAVAILABLE_SERVICE_GROUP,
    ]);

    const groupsWithAddons = groupWatchlistItems([multi, addonOnly], {
      groupBy: 'service',
      sort: 'score',
      includeAddons: true,
      includeRentBuy: false,
      todayNy: '2026-12-26',
    });
    expect(groupsWithAddons.map((g) => g.label)).toEqual([
      'Disney+',
      'Hulu',
      'Starz (Prime Channel)',
    ]);
  });

  it('honors providerOverrideId exclusively and bypasses includeAddons filter', () => {
    const overridden = makeItem({
      id: 'w-ovr',
      providerOverrideId: 'starz_amazon',
      providerOverrideName: 'Starz (Prime Channel)',
    });
    const groups = groupWatchlistItems([overridden], {
      groupBy: 'service',
      sort: 'score',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.label).toBe('Starz (Prime Channel)');
  });
});

describe('classifyEndDateBucket & end_date grouping', () => {
  const today = '2026-12-26';

  it('routes rolling date horizons without calendar boundary gaps', () => {
    // Jan 5 is next calendar month, only 10 days after Dec 26 -> Finishes Within 30 Days
    const jan5 = makeItem({
      seasonStatus: 'airing',
      finaleDate: '2027-01-05',
      dateConfidence: 'confirmed',
    });
    expect(classifyEndDateBucket(jan5, false, false, today)).toBe(
      'Finishes Within 30 Days',
    );

    const feb15 = makeItem({
      seasonStatus: 'airing',
      finaleDate: '2027-02-15',
      dateConfidence: 'confirmed',
    });
    expect(classifyEndDateBucket(feb15, false, false, today)).toBe(
      'Finishes in 31–90 Days',
    );

    const may1 = makeItem({
      seasonStatus: 'upcoming',
      finaleDate: '2027-05-01',
      dateConfidence: 'estimated',
    });
    expect(classifyEndDateBucket(may1, false, false, today)).toBe('Later (90+ Days)');
  });

  it('places split_part_pending in Hiatus / Split / TBD even with future Part 2 date', () => {
    const split = makeItem({
      seasonStatus: 'airing',
      finaleDate: '2027-01-10',
      dateConfidence: 'split_part_pending',
      partSummary: 'Part 1 ready / Part 2 ends 2027-01-10',
    });
    expect(classifyEndDateBucket(split, false, false, today)).toBe(
      'Hiatus / Split / TBD',
    );
  });

  it('buckets streaming movies into Ready Now and non-streaming movies into Hiatus / Split / TBD', () => {
    const streamingMovie = makeItem({
      mediaType: 'movie',
      seasonId: null,
      finaleDate: null,
      dateConfidence: null,
      seasonStatus: null,
    });
    expect(classifyEndDateBucket(streamingMovie, false, false, today)).toBe(
      'Ready Now (Complete)',
    );

    const rentOnlyMovie = makeItem({
      mediaType: 'movie',
      seasonId: null,
      finaleDate: null,
      dateConfidence: null,
      seasonStatus: null,
      availability: [
        {
          providerId: 'tmdb:10',
          providerName: 'Amazon Video',
          monetizationType: 'rent_buy_excluded',
          availabilityScope: 'movie',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });
    expect(classifyEndDateBucket(rentOnlyMovie, false, false, today)).toBe(
      'Hiatus / Split / TBD',
    );
  });
});

describe('getSelectableProviders', () => {
  it('returns only active TMDB providers for the title, deduplicated and sorted', () => {
    const item = makeItem({
      availability: [
        {
          providerId: 'tmdb:9',
          providerName: 'Amazon Prime Video',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
        {
          providerId: 'tmdb:9',
          providerName: 'Amazon Prime Video',
          monetizationType: 'rent_buy_excluded',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
        {
          providerId: 'tmdb:1796',
          providerName: 'Netflix Standard with Ads',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'removed',
          lastVerifiedAt: '2026-12-20T00:00:00Z',
        },
        {
          providerId: 'tmdb:582',
          providerName: 'Paramount+ Amazon Channel',
          monetizationType: 'add_on_channel',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
        {
          providerId: 'tmdb:10',
          providerName: 'Amazon Video',
          monetizationType: 'rent_buy_excluded',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });

    expect(getSelectableProviders(item)).toEqual([
      { providerId: 'tmdb:9', providerName: 'Amazon Prime Video' },
      { providerId: 'tmdb:10', providerName: 'Amazon Video' },
      { providerId: 'tmdb:582', providerName: 'Paramount+ Amazon Channel' },
    ]);
  });

  it('retains an existing provider override even if it is no longer in active availability', () => {
    const item = makeItem({
      providerOverrideId: 'tmdb:350',
      providerOverrideName: 'Apple TV+',
      availability: [
        {
          providerId: 'tmdb:8',
          providerName: 'Netflix',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });

    expect(getSelectableProviders(item)).toEqual([
      { providerId: 'tmdb:350', providerName: 'Apple TV+' },
      { providerId: 'tmdb:8', providerName: 'Netflix' },
    ]);
  });

  it('returns an empty list when the title has no active TMDB providers and no override', () => {
    const item = makeItem({
      availability: [
        {
          providerId: 'tmdb:8',
          providerName: 'Netflix',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'removed',
          lastVerifiedAt: '2026-12-20T00:00:00Z',
        },
      ],
    });

    expect(getSelectableProviders(item)).toEqual([]);
  });
});

describe('getWatchlistProviderOptions', () => {
  it('returns deduplicated qualifying providers sorted alphabetically with unavailable last', () => {
    const multi = makeItem({
      id: 'w-multi',
      availability: [
        {
          providerId: 'hulu',
          providerName: 'Hulu',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
        {
          providerId: 'disney_plus',
          providerName: 'Disney+',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });
    const addonOnly = makeItem({
      id: 'w-addon',
      availability: [
        {
          providerId: 'starz_amazon',
          providerName: 'Starz (Prime Channel)',
          monetizationType: 'add_on_channel',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });
    const overridden = makeItem({
      id: 'w-ovr',
      providerOverrideId: 'apple_tv_plus',
      providerOverrideName: 'Apple TV+',
    });

    const groupsNoAddons = groupWatchlistItems([multi, addonOnly, overridden], {
      groupBy: 'service',
      sort: 'score',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
    });

    expect(getWatchlistProviderOptions(groupsNoAddons, false)).toEqual([
      { id: 'apple_tv_plus', label: 'Apple TV+' },
      { id: 'disney_plus', label: 'Disney+' },
      { id: 'hulu', label: 'Hulu' },
      { id: UNAVAILABLE_SERVICE_GROUP, label: UNAVAILABLE_SERVICE_GROUP },
    ]);

    const groupsWithAddons = groupWatchlistItems([multi, addonOnly, overridden], {
      groupBy: 'end_date',
      sort: 'score',
      includeAddons: true,
      includeRentBuy: false,
      todayNy: '2026-12-26',
    });

    expect(getWatchlistProviderOptions(groupsWithAddons, true)).toEqual([
      { id: 'apple_tv_plus', label: 'Apple TV+' },
      { id: 'disney_plus', label: 'Disney+' },
      { id: 'hulu', label: 'Hulu' },
      { id: 'starz_amazon', label: 'Starz (Prime Channel)' },
    ]);
  });
});

describe('filterWatchlistGroupsByProvider', () => {
  it('returns all groups unchanged when providerId is empty', () => {
    const groups = groupWatchlistItems([makeItem({})], {
      groupBy: 'service',
      sort: 'score',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
    });

    expect(
      filterWatchlistGroupsByProvider(groups, '', {
        groupBy: 'service',
        includeAddons: false,
      }),
    ).toBe(groups);
  });

  it('filters to the matching group when grouped by service', () => {
    const netflix = makeItem({ id: 'w-n', name: 'Netflix Show' });
    const hulu = makeItem({
      id: 'w-h',
      name: 'Hulu Show',
      availability: [
        {
          providerId: 'hulu',
          providerName: 'Hulu',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });
    const groups = groupWatchlistItems([netflix, hulu], {
      groupBy: 'service',
      sort: 'score',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
    });

    const filtered = filterWatchlistGroupsByProvider(groups, 'hulu', {
      groupBy: 'service',
      includeAddons: false,
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.key).toBe('hulu');
    expect(filtered[0]?.items.map((i) => i.id)).toEqual(['w-h']);

    const empty = filterWatchlistGroupsByProvider(groups, 'missing', {
      groupBy: 'service',
      includeAddons: false,
    });
    expect(empty).toEqual([]);
  });

  it('filters items within buckets and drops empty buckets when grouped by end_date', () => {
    const netflixReady = makeItem({
      id: 'w-nr',
      seasonStatus: 'complete',
      finaleDate: '2026-12-20',
    });
    const huluAiring = makeItem({
      id: 'w-ha',
      seasonStatus: 'airing',
      finaleDate: '2027-01-10',
      availability: [
        {
          providerId: 'hulu',
          providerName: 'Hulu',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });
    const addonOnly = makeItem({
      id: 'w-addon',
      seasonStatus: 'complete',
      finaleDate: '2026-12-15',
      availability: [
        {
          providerId: 'starz_amazon',
          providerName: 'Starz (Prime Channel)',
          monetizationType: 'add_on_channel',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });

    const groups = groupWatchlistItems([netflixReady, huluAiring, addonOnly], {
      groupBy: 'end_date',
      sort: 'score',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
    });

    const onlyHulu = filterWatchlistGroupsByProvider(groups, 'hulu', {
      groupBy: 'end_date',
      includeAddons: false,
    });
    expect(onlyHulu.map((g) => g.key)).toEqual(['Finishes Within 30 Days']);
    expect(onlyHulu[0]?.items.map((i) => i.id)).toEqual(['w-ha']);

    const onlyUnavailable = filterWatchlistGroupsByProvider(
      groups,
      UNAVAILABLE_SERVICE_GROUP,
      { groupBy: 'end_date', includeAddons: false },
    );
    expect(onlyUnavailable.map((g) => g.key)).toEqual(['Ready Now (Complete)']);
    expect(onlyUnavailable[0]?.items.map((i) => i.id)).toEqual(['w-addon']);

    const starzNoAddons = filterWatchlistGroupsByProvider(groups, 'starz_amazon', {
      groupBy: 'end_date',
      includeAddons: false,
    });
    expect(starzNoAddons).toEqual([]);

    const starzWithAddons = filterWatchlistGroupsByProvider(groups, 'starz_amazon', {
      groupBy: 'end_date',
      includeAddons: true,
    });
    expect(starzWithAddons[0]?.items.map((i) => i.id)).toEqual(['w-addon']);
  });
});

describe('custom per-group sort order', () => {
  it('applies independent custom orders per service group and falls back to score for unordered items', () => {
    const dualAvail = [
      {
        providerId: 'disney_plus',
        providerName: 'Disney+',
        monetizationType: 'subscription_base' as const,
        availabilityScope: 'season' as const,
        syncStatus: 'ok' as const,
        lastVerifiedAt: '2026-12-26T00:00:00Z',
      },
      {
        providerId: 'hulu',
        providerName: 'Hulu',
        monetizationType: 'subscription_base' as const,
        availabilityScope: 'season' as const,
        syncStatus: 'ok' as const,
        lastVerifiedAt: '2026-12-26T00:00:00Z',
      },
    ];

    const a = makeItem({
      id: 'w-a',
      name: 'Alpha',
      score: { score: 90, reasons: [], modelVersion: 'v1-det' },
      availability: dualAvail,
    });
    const b = makeItem({
      id: 'w-b',
      name: 'Beta',
      score: { score: 70, reasons: [], modelVersion: 'v1-det' },
      availability: dualAvail,
    });
    const c = makeItem({
      id: 'w-c',
      name: 'Gamma',
      score: { score: 80, reasons: [], modelVersion: 'v1-det' },
      availability: dualAvail,
    });

    const customOrder = new Map<string, number>([
      ['w-b', 0],
      ['w-a', 1],
    ]);

    const serviceGroups = groupWatchlistItems([a, b, c], {
      groupBy: 'service',
      sort: 'custom',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
      customOrder,
    });

    // Global order applies across both service groups (unranked w-c follows by score)
    expect(serviceGroups.find((g) => g.key === 'disney_plus')?.items.map((i) => i.id)).toEqual([
      'w-b',
      'w-a',
      'w-c',
    ]);
    expect(serviceGroups.find((g) => g.key === 'hulu')?.items.map((i) => i.id)).toEqual([
      'w-b',
      'w-a',
      'w-c',
    ]);
    expect(
      serviceGroups.find((g) => g.key === 'disney_plus')?.items.map((i) => i.globalRank),
    ).toEqual([1, 2, 3]);

    // groupBy='none' produces one deduplicated All Titles group with the same global ranks
    const ungrouped = groupWatchlistItems([a, b, c], {
      groupBy: 'none',
      sort: 'custom',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
      customOrder,
    });
    expect(ungrouped).toHaveLength(1);
    expect(ungrouped[0]?.key).toBe('all');
    expect(ungrouped[0]?.label).toBe('All Titles');
    expect(ungrouped[0]?.items.map((i) => [i.id, i.globalRank])).toEqual([
      ['w-b', 1],
      ['w-a', 2],
      ['w-c', 3],
    ]);
  });

  it('preserves global rank numbers inside service groups and filters cleanly under groupBy=none', () => {
    const huluOnly = makeItem({
      id: 'w-hulu',
      name: 'Hulu Pick',
      score: { score: 90, reasons: [], modelVersion: 'v1-det' },
      availability: [
        {
          providerId: 'hulu',
          providerName: 'Hulu',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });
    const netflix1 = makeItem({
      id: 'w-nf-1',
      name: 'Netflix One',
      score: { score: 70, reasons: [], modelVersion: 'v1-det' },
    });
    const netflix2 = makeItem({
      id: 'w-nf-2',
      name: 'Netflix Two',
      score: { score: 60, reasons: [], modelVersion: 'v1-det' },
    });

    const customOrder = new Map<string, number>([
      ['w-nf-2', 0],
      ['w-hulu', 1],
      ['w-nf-1', 2],
    ]);

    const serviceGroups = groupWatchlistItems([huluOnly, netflix1, netflix2], {
      groupBy: 'service',
      sort: 'custom',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
      customOrder,
    });
    expect(serviceGroups.find((g) => g.key === 'netflix')?.items.map((i) => [i.id, i.globalRank])).toEqual([
      ['w-nf-2', 1],
      ['w-nf-1', 3],
    ]);
    expect(serviceGroups.find((g) => g.key === 'hulu')?.items.map((i) => [i.id, i.globalRank])).toEqual([
      ['w-hulu', 2],
    ]);

    const ungrouped = groupWatchlistItems([huluOnly, netflix1, netflix2], {
      groupBy: 'none',
      sort: 'custom',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
      customOrder,
    });
    const filtered = filterWatchlistGroupsByProvider(ungrouped, 'netflix', {
      groupBy: 'none',
      includeAddons: false,
    });
    expect(filtered[0]?.items.map((i) => [i.id, i.globalRank])).toEqual([
      ['w-nf-2', 1],
      ['w-nf-1', 3],
    ]);
  });

  it('falls back to score desc then name asc when no custom order exists', () => {
    const low = makeItem({
      id: 'w-low',
      name: 'Alpha',
      score: { score: 50, reasons: [], modelVersion: 'v1-det' },
    });
    const highB = makeItem({
      id: 'w-hb',
      name: 'Beta',
      score: { score: 85, reasons: [], modelVersion: 'v1-det' },
    });
    const highA = makeItem({
      id: 'w-ha',
      name: 'aardvark',
      score: { score: 85, reasons: [], modelVersion: 'v1-det' },
    });

    const groups = groupWatchlistItems([low, highB, highA], {
      groupBy: 'service',
      sort: 'custom',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
    });

    expect(groups[0]?.items.map((i) => [i.id, i.globalRank])).toEqual([
      ['w-ha', 1],
      ['w-hb', 2],
      ['w-low', 3],
    ]);
  });
});

describe('selectPreferredProviderId', () => {
  it('picks the first preferred provider present in active availability', () => {
    const availability = [
      { provider_id: 'hulu', monetization_type: 'subscription_base' as const, sync_status: 'ok' as const },
      { provider_id: 'netflix', monetization_type: 'subscription_base' as const, sync_status: 'ok' as const },
      { provider_id: 'max_amazon', monetization_type: 'add_on_channel' as const, sync_status: 'ok' as const },
    ];

    expect(selectPreferredProviderId(availability, ['apple_tv_plus', 'max_amazon', 'netflix'])).toBe('max_amazon');
    expect(selectPreferredProviderId(availability, ['netflix', 'hulu'])).toBe('netflix');
  });

  it('returns null when preferred list is empty or no preferred provider matches', () => {
    const availability = [
      { provider_id: 'hulu', monetization_type: 'subscription_base' as const, sync_status: 'ok' as const },
    ];

    expect(selectPreferredProviderId(availability, [])).toBeNull();
    expect(selectPreferredProviderId(availability, ['netflix', 'max'])).toBeNull();
  });

  it('ignores removed and rent_buy_excluded availability rows', () => {
    const availability = [
      { provider_id: 'netflix', monetization_type: 'subscription_base' as const, sync_status: 'removed' as const },
      { provider_id: 'prime_video', monetization_type: 'rent_buy_excluded' as const, sync_status: 'ok' as const },
      { provider_id: 'tubi', monetization_type: 'free_with_ads' as const, sync_status: 'ok' as const },
    ];

    expect(selectPreferredProviderId(availability, ['netflix', 'prime_video', 'tubi'])).toBe('tubi');
    expect(selectPreferredProviderId(availability, ['netflix', 'prime_video'])).toBeNull();
  });
});

describe('client-side watchlist filtering helpers', () => {
  it('extracts sorted unique genres and counts unique items across multi-service groups', () => {
    const shared = makeItem({
      id: 'w-shared',
      name: 'Shared Show',
      genres: ['Drama', 'Mystery'],
      availability: [
        {
          providerId: 'hulu',
          providerName: 'Hulu',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
        {
          providerId: 'netflix',
          providerName: 'Netflix',
          monetizationType: 'subscription_base',
          availabilityScope: 'season',
          syncStatus: 'ok',
          lastVerifiedAt: '2026-12-26T00:00:00Z',
        },
      ],
    });
    const movie = makeItem({
      id: 'w-movie',
      mediaType: 'movie',
      name: 'Cinema Film',
      genres: ['Comedy', 'Drama'],
      notes: 'Recommended by Chris',
    });

    const groups = groupWatchlistItems([shared, movie], {
      groupBy: 'service',
      sort: 'score',
      includeAddons: false,
      includeRentBuy: false,
      todayNy: '2026-12-26',
    });

    expect(getWatchlistGenreOptions(groups)).toEqual(['Comedy', 'Drama', 'Mystery']);
    expect(countUniqueWatchlistItems(groups)).toBe(2);

    const comedyMovies = filterWatchlistGroups(
      groups,
      { genre: 'Comedy', mediaType: 'movie', searchQuery: 'chris' },
      { groupBy: 'service', includeAddons: false },
    );
    expect(comedyMovies).toHaveLength(1);
    expect(comedyMovies[0]?.items.map((i) => i.id)).toEqual(['w-movie']);

    const byProviderAndGenre = filterWatchlistGroups(
      groups,
      { providerId: 'hulu', genre: 'Mystery' },
      { groupBy: 'service', includeAddons: false },
    );
    expect(byProviderAndGenre).toHaveLength(1);
    expect(byProviderAndGenre[0]?.key).toBe('hulu');
    expect(byProviderAndGenre[0]?.items.map((i) => i.id)).toEqual(['w-shared']);
  });
});

