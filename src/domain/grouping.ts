import {
  ALL_TITLES_GROUP_KEY,
  ALL_TITLES_GROUP_LABEL,
  EndDateBucket,
  GroupByOption,
  MediaType,
  MonetizationType,
  SortOption,
  SyncStatus,
  UNAVAILABLE_SERVICE_GROUP,
  WatchlistGroup,
  WatchlistItemView,
} from './types';
import { addDays } from './dates';

export interface GroupingOptions {
  groupBy: GroupByOption;
  sort: SortOption;
  includeAddons: boolean;
  includeRentBuy: boolean;
  todayNy: string;
  customOrder?: Map<string, number>;
}

const END_DATE_BUCKET_ORDER: EndDateBucket[] = [
  'Ready Now (Complete)',
  'Finishes Within 30 Days',
  'Finishes in 31–90 Days',
  'Later (90+ Days)',
  'Hiatus / Split / TBD',
];

export function getQualifyingProviders(
  item: WatchlistItemView,
  includeAddons: boolean,
  includeRentBuy: boolean,
): Array<{ providerId: string; providerName: string; monetizationType: MonetizationType }> {
  // Explicit provider override replaces all upstream rows and bypasses filters
  if (item.providerOverrideId !== null && item.providerOverrideName !== null) {
    return [
      {
        providerId: item.providerOverrideId,
        providerName: item.providerOverrideName,
        monetizationType: 'subscription_base',
      },
    ];
  }

  const allowed = new Set<MonetizationType>(['subscription_base', 'free_with_ads']);
  if (includeAddons) allowed.add('add_on_channel');
  if (includeRentBuy) allowed.add('rent_buy_excluded');

  const seen = new Set<string>();
  const out: Array<{
    providerId: string;
    providerName: string;
    monetizationType: MonetizationType;
  }> = [];

  for (const avail of item.availability) {
    if (avail.syncStatus === 'removed') continue;
    if (!allowed.has(avail.monetizationType)) continue;
    if (seen.has(avail.providerId)) continue;
    seen.add(avail.providerId);
    out.push({
      providerId: avail.providerId,
      providerName: avail.providerName,
      monetizationType: avail.monetizationType,
    });
  }

  return out;
}

export function getSelectableProviders(
  item: WatchlistItemView,
): Array<{ providerId: string; providerName: string }> {
  const byId = new Map<string, string>();

  for (const avail of item.availability) {
    if (avail.syncStatus === 'removed') continue;
    if (!byId.has(avail.providerId)) {
      byId.set(avail.providerId, avail.providerName);
    }
  }

  // Keep an existing override selectable/visible even if TMDB no longer lists it
  if (
    item.providerOverrideId !== null &&
    item.providerOverrideName !== null &&
    !byId.has(item.providerOverrideId)
  ) {
    byId.set(item.providerOverrideId, item.providerOverrideName);
  }

  return [...byId.entries()]
    .map(([providerId, providerName]) => ({ providerId, providerName }))
    .sort((a, b) => a.providerName.localeCompare(b.providerName));
}

/**
 * Selects the highest-priority preferred provider present in active non-rent/buy
 * availability rows. Returns null when no preferred provider matches so the caller
 * falls back to existing default ("Auto provider") behavior.
 */
export function selectPreferredProviderId(
  availability: Array<{
    provider_id: string;
    monetization_type: MonetizationType;
    sync_status: SyncStatus;
  }>,
  preferredProviderIds: string[],
): string | null {
  if (preferredProviderIds.length === 0) return null;

  const availableIds = new Set<string>();
  for (const row of availability) {
    if (row.sync_status === 'removed') continue;
    if (row.monetization_type === 'rent_buy_excluded') continue;
    availableIds.add(row.provider_id);
  }

  for (const providerId of preferredProviderIds) {
    if (availableIds.has(providerId)) {
      return providerId;
    }
  }

  return null;
}

export function classifyEndDateBucket(
  item: WatchlistItemView,
  includeAddons: boolean,
  includeRentBuy: boolean,
  todayNy: string,
): EndDateBucket {
  if (item.mediaType === 'movie') {
    const qualifying = getQualifyingProviders(item, includeAddons, includeRentBuy);
    return qualifying.length > 0 ? 'Ready Now (Complete)' : 'Hiatus / Split / TBD';
  }

  if (
    item.dateConfidence === 'hiatus_tbd' ||
    item.dateConfidence === 'split_part_pending' ||
    item.finaleDate === null
  ) {
    return 'Hiatus / Split / TBD';
  }

  if (item.seasonStatus === 'complete' || item.finaleDate <= todayNy) {
    return 'Ready Now (Complete)';
  }

  const plus30 = addDays(todayNy, 30);
  if (item.finaleDate <= plus30) {
    return 'Finishes Within 30 Days';
  }

  const plus90 = addDays(todayNy, 90);
  if (item.finaleDate <= plus90) {
    return 'Finishes in 31–90 Days';
  }

  return 'Later (90+ Days)';
}

function primaryServiceSortName(
  item: WatchlistItemView,
  includeAddons: boolean,
  includeRentBuy: boolean,
): string {
  const qualifying = getQualifyingProviders(item, includeAddons, includeRentBuy);
  if (qualifying.length === 0) return '\uffff'; // sort Unavailable last
  return qualifying
    .map((p) => p.providerName.toLowerCase())
    .sort()[0]!;
}

export function sortItems(
  items: WatchlistItemView[],
  sort: SortOption,
  includeAddons: boolean,
  includeRentBuy: boolean,
  customPositions?: Map<string, number>,
): WatchlistItemView[] {
  return [...items].sort((a, b) => {
    if (sort === 'custom') {
      const aPos = customPositions?.get(a.id);
      const bPos = customPositions?.get(b.id);
      if (aPos !== undefined && bPos !== undefined && aPos !== bPos) {
        return aPos - bPos;
      }
      if (aPos !== undefined && bPos === undefined) return -1;
      if (aPos === undefined && bPos !== undefined) return 1;
      if (b.score.score !== a.score.score) return b.score.score - a.score.score;
      return a.name.localeCompare(b.name);
    }

    if (sort === 'score') {
      if (b.score.score !== a.score.score) return b.score.score - a.score.score;
      return a.name.localeCompare(b.name);
    }

    if (sort === 'end_date') {
      const aDate = a.finaleDate;
      const bDate = b.finaleDate;
      if (aDate === null && bDate !== null) return 1;
      if (aDate !== null && bDate === null) return -1;
      if (aDate !== null && bDate !== null && aDate !== bDate) {
        return aDate.localeCompare(bDate);
      }
      if (b.score.score !== a.score.score) return b.score.score - a.score.score;
      return a.name.localeCompare(b.name);
    }

    // sort === 'service'
    const aSvc = primaryServiceSortName(a, includeAddons, includeRentBuy);
    const bSvc = primaryServiceSortName(b, includeAddons, includeRentBuy);
    if (aSvc !== bSvc) return aSvc.localeCompare(bSvc);
    if (b.score.score !== a.score.score) return b.score.score - a.score.score;
    return a.name.localeCompare(b.name);
  });
}

function rankWatchlistItemsGlobally(
  items: WatchlistItemView[],
  options: Omit<GroupingOptions, 'groupBy'>,
): WatchlistItemView[] {
  const sorted = sortItems(
    items,
    options.sort,
    options.includeAddons,
    options.includeRentBuy,
    options.customOrder,
  );
  return sorted.map((item, idx) => ({
    ...item,
    globalRank: idx + 1,
  }));
}

export function groupByNone(
  items: WatchlistItemView[],
  options: Omit<GroupingOptions, 'groupBy'>,
): WatchlistGroup[] {
  const ranked = rankWatchlistItemsGlobally(items, options);
  if (ranked.length === 0) return [];
  return [
    {
      key: ALL_TITLES_GROUP_KEY,
      label: ALL_TITLES_GROUP_LABEL,
      items: ranked,
    },
  ];
}

export function groupByService(
  items: WatchlistItemView[],
  options: Omit<GroupingOptions, 'groupBy'>,
): WatchlistGroup[] {
  const ranked = rankWatchlistItemsGlobally(items, options);
  const map = new Map<string, { label: string; items: WatchlistItemView[] }>();

  for (const item of ranked) {
    const qualifying = getQualifyingProviders(
      item,
      options.includeAddons,
      options.includeRentBuy,
    );

    if (qualifying.length === 0) {
      const bucket = map.get(UNAVAILABLE_SERVICE_GROUP) ?? {
        label: UNAVAILABLE_SERVICE_GROUP,
        items: [],
      };
      bucket.items.push(item);
      map.set(UNAVAILABLE_SERVICE_GROUP, bucket);
      continue;
    }

    for (const provider of qualifying) {
      const bucket = map.get(provider.providerId) ?? {
        label: provider.providerName,
        items: [],
      };
      bucket.items.push(item);
      map.set(provider.providerId, bucket);
    }
  }

  return [...map.entries()]
    .sort(([aKey, aVal], [bKey, bVal]) => {
      if (aKey === UNAVAILABLE_SERVICE_GROUP) return 1;
      if (bKey === UNAVAILABLE_SERVICE_GROUP) return -1;
      return aVal.label.localeCompare(bVal.label);
    })
    .map(([key, val]) => ({
      key,
      label: val.label,
      items: val.items,
    }));
}

export function groupByEndDate(
  items: WatchlistItemView[],
  options: Omit<GroupingOptions, 'groupBy'>,
): WatchlistGroup[] {
  const ranked = rankWatchlistItemsGlobally(items, options);
  const map = new Map<EndDateBucket, WatchlistItemView[]>();

  for (const item of ranked) {
    const bucket = classifyEndDateBucket(
      item,
      options.includeAddons,
      options.includeRentBuy,
      options.todayNy,
    );
    const arr = map.get(bucket) ?? [];
    arr.push(item);
    map.set(bucket, arr);
  }

  return END_DATE_BUCKET_ORDER.filter((b) => (map.get(b)?.length ?? 0) > 0).map(
    (bucket) => ({
      key: bucket,
      label: bucket,
      items: map.get(bucket)!,
    }),
  );
}

export function groupWatchlistItems(
  items: WatchlistItemView[],
  options: GroupingOptions,
): WatchlistGroup[] {
  if (options.groupBy === 'none') {
    return groupByNone(items, options);
  }
  if (options.groupBy === 'service') {
    return groupByService(items, options);
  }
  return groupByEndDate(items, options);
}

export interface WatchlistProviderOption {
  id: string;
  label: string;
}

export function getWatchlistProviderOptions(
  groups: WatchlistGroup[],
  includeAddons: boolean,
  includeRentBuy = false,
): WatchlistProviderOption[] {
  const byId = new Map<string, string>();
  const seenItemIds = new Set<string>();

  for (const group of groups) {
    for (const item of group.items) {
      if (seenItemIds.has(item.id)) continue;
      seenItemIds.add(item.id);

      const qualifying = getQualifyingProviders(item, includeAddons, includeRentBuy);
      if (qualifying.length === 0) {
        if (!byId.has(UNAVAILABLE_SERVICE_GROUP)) {
          byId.set(UNAVAILABLE_SERVICE_GROUP, UNAVAILABLE_SERVICE_GROUP);
        }
        continue;
      }

      for (const provider of qualifying) {
        if (!byId.has(provider.providerId)) {
          byId.set(provider.providerId, provider.providerName);
        }
      }
    }
  }

  return [...byId.entries()]
    .sort(([aKey, aLabel], [bKey, bLabel]) => {
      if (aKey === UNAVAILABLE_SERVICE_GROUP) return 1;
      if (bKey === UNAVAILABLE_SERVICE_GROUP) return -1;
      return aLabel.localeCompare(bLabel);
    })
    .map(([id, label]) => ({ id, label }));
}

export function filterWatchlistGroupsByProvider(
  groups: WatchlistGroup[],
  providerId: string,
  options: {
    groupBy: GroupByOption;
    includeAddons: boolean;
    includeRentBuy?: boolean;
  },
): WatchlistGroup[] {
  if (!providerId) return groups;

  if (options.groupBy === 'service') {
    return groups.filter((group) => group.key === providerId);
  }

  const includeRentBuy = options.includeRentBuy ?? false;

  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        const qualifying = getQualifyingProviders(
          item,
          options.includeAddons,
          includeRentBuy,
        );
        if (providerId === UNAVAILABLE_SERVICE_GROUP) {
          return qualifying.length === 0;
        }
        return qualifying.some((p) => p.providerId === providerId);
      }),
    }))
    .filter((group) => group.items.length > 0);
}

export function getWatchlistGenreOptions(groups: WatchlistGroup[]): string[] {
  const genres = new Set<string>();
  const seenItemIds = new Set<string>();

  for (const group of groups) {
    for (const item of group.items) {
      if (seenItemIds.has(item.id)) continue;
      seenItemIds.add(item.id);
      for (const genre of item.genres) {
        const trimmed = genre.trim();
        if (trimmed) genres.add(trimmed);
      }
    }
  }

  return [...genres].sort((a, b) => a.localeCompare(b));
}

export interface WatchlistClientFilters {
  providerId?: string;
  genre?: string;
  mediaType?: '' | MediaType;
  searchQuery?: string;
}

export function filterWatchlistGroups(
  groups: WatchlistGroup[],
  filters: WatchlistClientFilters,
  options: {
    groupBy: GroupByOption;
    includeAddons: boolean;
    includeRentBuy?: boolean;
  },
): WatchlistGroup[] {
  let result = filters.providerId
    ? filterWatchlistGroupsByProvider(groups, filters.providerId, options)
    : groups;

  const genre = filters.genre?.trim() ?? '';
  const mediaType = filters.mediaType ?? '';
  const query = filters.searchQuery?.trim().toLowerCase() ?? '';

  if (!genre && !mediaType && !query) {
    return result;
  }

  result = result
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (genre && !item.genres.includes(genre)) {
          return false;
        }
        if (mediaType && item.mediaType !== mediaType) {
          return false;
        }
        if (query) {
          const matchesName = item.name.toLowerCase().includes(query);
          const matchesNotes = item.notes?.toLowerCase().includes(query) ?? false;
          if (!matchesName && !matchesNotes) {
            return false;
          }
        }
        return true;
      }),
    }))
    .filter((group) => group.items.length > 0);

  return result;
}

export function countUniqueWatchlistItems(groups: WatchlistGroup[]): number {
  const seen = new Set<string>();
  for (const group of groups) {
    for (const item of group.items) {
      seen.add(item.id);
    }
  }
  return seen.size;
}


