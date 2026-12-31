import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_WATCHLIST_VIEW_PREFERENCES,
  UNAVAILABLE_SERVICE_GROUP,
  type DateConfidence,
  type GroupByOption,
  type MediaType,
  type SortOption,
  type WatchlistGroup,
  type WatchlistItemView,
  type WatchlistState,
  type WatchlistViewMode,
  type WatchlistViewPreferences,
} from '../domain/types';
import { formatFinaleVerb } from '../domain/dates';
import {
  countUniqueWatchlistItems,
  filterWatchlistGroups,
  getSelectableProviders,
  getWatchlistGenreOptions,
  getWatchlistProviderOptions,
} from '../domain/grouping';
import {
  computeEdgeAutoScrollDelta,
  extractGlobalOrderedIds,
  mergeReorderedSubset,
  moveItemToEdge,
  projectGroupsWithGlobalOrder,
  reorderArray,
} from '../domain/ordering';
import { api, ProviderDto } from './api';
import { StarRating } from './StarRating';
import { TmdbTitleLink } from './TmdbTitleLink';
import { WatchlistReorderModal } from './WatchlistReorderModal';

interface WatchlistViewProps {
  mode: WatchlistViewMode;
  refreshSignal: number;
  onOpenQuickAdd: () => void;
  onGoToWatchlist?: () => void;
  cachedProviders?: ProviderDto[];
  cachedProvidersSignal?: number | null;
  onProvidersLoaded?: (providers: ProviderDto[], signal: number) => void;
  searchOpen: boolean;
  searchQuery: string;
  searchFocusTick: number;
  onSearchQueryChange: (query: string) => void;
  onCloseSearch: () => void;
}

function formatConfidenceLabel(conf: DateConfidence | null): string {
  switch (conf) {
    case 'confirmed':
      return 'Confirmed';
    case 'estimated':
      return 'Estimated';
    case 'all_at_once_drop':
      return 'All-at-once drop';
    case 'split_part_pending':
      return 'Split season';
    case 'hiatus_tbd':
      return 'Hiatus / TBD';
    default:
      return '';
  }
}

function confidenceBadgeClass(conf: DateConfidence | null): string {
  if (conf === 'confirmed' || conf === 'all_at_once_drop') return 'badge badge-ok';
  if (conf === 'estimated' || conf === 'split_part_pending') return 'badge badge-warn';
  return 'badge';
}

const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p';

function TitleThumbnail({
  name,
  posterPath,
}: {
  name: string;
  posterPath: string | null;
}) {
  const [failed, setFailed] = useState(false);

  if (!posterPath || failed) {
    const initial = name.trim().charAt(0).toUpperCase() || '?';
    return (
      <div className="card-thumb card-thumb-fallback" aria-hidden="true">
        <span>{initial}</span>
      </div>
    );
  }

  return (
    <img
      className="card-thumb"
      src={`${TMDB_IMAGE_BASE}/w92${posterPath}`}
      srcSet={`${TMDB_IMAGE_BASE}/w92${posterPath} 92w, ${TMDB_IMAGE_BASE}/w185${posterPath} 185w`}
      sizes="48px"
      width={48}
      height={72}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

function serviceInitials(name: string): string {
  const words = name
    .replace(/\([^)]*\)/g, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]!.charAt(0)}${words[1]!.charAt(0)}`.toUpperCase();
}

function ServiceIcon({
  name,
  logoPath,
}: {
  name: string;
  logoPath: string | null | undefined;
}) {
  const [failed, setFailed] = useState(false);

  if (!logoPath || failed) {
    return (
      <span
        className="service-icon service-icon-fallback"
        role="img"
        aria-label={name}
        title={name}
      >
        {serviceInitials(name)}
      </span>
    );
  }

  return (
    <img
      className="service-icon"
      src={`${TMDB_IMAGE_BASE}/w45${logoPath}`}
      srcSet={`${TMDB_IMAGE_BASE}/w45${logoPath} 45w, ${TMDB_IMAGE_BASE}/w92${logoPath} 92w`}
      sizes="22px"
      width={22}
      height={22}
      alt={name}
      title={name}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

function resolveSelectedService(
  item: WatchlistItemView,
  groupBy: GroupByOption,
  group: WatchlistGroup,
  providers: ProviderDto[],
  includeAddons: boolean,
  providerFilter?: string,
): { name: string; logoPath: string | null } | null {
  if (groupBy === 'service') {
    if (group.key === UNAVAILABLE_SERVICE_GROUP) {
      return null;
    }
    const logoPath =
      item.providerOverrideId === group.key
        ? (item.providerOverrideLogoPath ??
          providers.find((p) => p.id === group.key)?.logoPath ??
          null)
        : (item.availability.find((a) => a.providerId === group.key)?.providerLogoPath ??
          providers.find((p) => p.id === group.key)?.logoPath ??
          null);
    return { name: group.label, logoPath };
  }

  if (providerFilter === UNAVAILABLE_SERVICE_GROUP) {
    return null;
  }

  if (item.providerOverrideId && item.providerOverrideName) {
    const logoPath =
      item.providerOverrideLogoPath ??
      providers.find((p) => p.id === item.providerOverrideId)?.logoPath ??
      null;
    return { name: item.providerOverrideName, logoPath };
  }

  const qualifying = item.availability.find(
    (a) =>
      a.syncStatus !== 'removed' &&
      (a.monetizationType === 'subscription_base' ||
        a.monetizationType === 'free_with_ads' ||
        (includeAddons && a.monetizationType === 'add_on_channel')) &&
      (!providerFilter || a.providerId === providerFilter),
  );
  if (!qualifying) return null;

  return {
    name: qualifying.providerName,
    logoPath:
      qualifying.providerLogoPath ??
      providers.find((p) => p.id === qualifying.providerId)?.logoPath ??
      null,
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

interface SnapshotRect {
  itemId: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface ActivePointerDrag {
  pointerId: number;
  groupKey: string;
  groupLabel: string;
  itemId: string;
  itemName: string;
  sourceIndex: number;
  visibleItemIds: string[];
  handleEl: HTMLButtonElement;
  cardEl: HTMLElement;
  gridEl: HTMLElement;
  startClientX: number;
  startClientY: number;
  startScrollX: number;
  startScrollY: number;
  lastClientX: number;
  lastClientY: number;
  hasMovedPointer: boolean;
  rects: SnapshotRect[];
  dropIndex: number | null;
  dropIndicatorEl: HTMLElement | null;
}

interface KeyboardGrabState {
  groupKey: string;
  groupLabel: string;
  itemId: string;
  itemName: string;
  initialItemIds: string[];
  hasMoved: boolean;
}

function computeDropTargetFromPointer(
  rects: SnapshotRect[],
  scrollDeltaX: number,
  scrollDeltaY: number,
  clientX: number,
  clientY: number,
  sourceIndex: number,
): { targetIndex: number; indicatorIndex: number; side: 'before' | 'after' } | null {
  if (rects.length < 2) return null;

  const adjusted = rects.map((r) => ({
    left: r.left - scrollDeltaX,
    top: r.top - scrollDeltaY,
    right: r.right - scrollDeltaX,
    bottom: r.bottom - scrollDeltaY,
    centerX: (r.left + r.right) / 2 - scrollDeltaX,
    centerY: (r.top + r.bottom) / 2 - scrollDeltaY,
  }));

  let insertBeforeIdx = adjusted.length;

  // Group items into visual rows by vertical overlap so both 1-col and multi-col grids work
  const rowTolerance = 24;
  const rows: number[][] = [];
  for (let i = 0; i < adjusted.length; i++) {
    const r = adjusted[i]!;
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(adjusted[lastRow[0]!]!.centerY - r.centerY) <= rowTolerance) {
      lastRow.push(i);
    } else {
      rows.push([i]);
    }
  }

  for (const row of rows) {
    const rowTop = Math.min(...row.map((idx) => adjusted[idx]!.top));
    const rowBottom = Math.max(...row.map((idx) => adjusted[idx]!.bottom));
    if (clientY < rowTop) {
      insertBeforeIdx = row[0]!;
      break;
    }
    if (clientY <= rowBottom) {
      let foundInRow = false;
      for (const idx of row) {
        if (clientX < adjusted[idx]!.centerX) {
          insertBeforeIdx = idx;
          foundInRow = true;
          break;
        }
      }
      if (!foundInRow) {
        insertBeforeIdx = row[row.length - 1]! + 1;
      }
      break;
    }
  }

  // Convert insertion index (0..length) to final array index after removing sourceIndex
  const targetIndex =
    insertBeforeIdx > sourceIndex ? insertBeforeIdx - 1 : insertBeforeIdx;

  // Skip no-op drops
  if (targetIndex === sourceIndex) return null;

  if (insertBeforeIdx < adjusted.length) {
    return { targetIndex, indicatorIndex: insertBeforeIdx, side: 'before' };
  }
  return { targetIndex, indicatorIndex: adjusted.length - 1, side: 'after' };
}

function animateFlip(
  gridEl: HTMLElement | null,
  previousRects: Map<string, DOMRect>,
  releasedCardEl?: HTMLElement | null,
) {
  if (!gridEl || prefersReducedMotion()) return;
  const cards = gridEl.querySelectorAll<HTMLElement>('[data-item-id]');
  if (cards.length > 80) return;
  const viewportHeight = window.innerHeight;
  for (const card of cards) {
    const id = card.dataset.itemId;
    if (!id) continue;
    const prev = previousRects.get(id);
    if (!prev) continue;
    const next = card.getBoundingClientRect();
    const prevOffscreen = prev.bottom < 0 || prev.top > viewportHeight;
    const nextOffscreen = next.bottom < 0 || next.top > viewportHeight;
    if (prevOffscreen && nextOffscreen) continue;
    const dx = prev.left - next.left;
    const dy = prev.top - next.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    const isReleased = card === releasedCardEl;
    card.animate(
      [
        { transform: isReleased ? `translate(${dx}px, ${dy}px) scale(1.02)` : `translate(${dx}px, ${dy}px)` },
        { transform: 'translate(0, 0) scale(1)' },
      ],
      {
        duration: 180,
        easing: 'cubic-bezier(0.2, 0, 0, 1)',
      },
    );
  }
}

export function WatchlistView({
  mode,
  refreshSignal,
  onOpenQuickAdd,
  onGoToWatchlist,
  cachedProviders,
  cachedProvidersSignal,
  onProvidersLoaded,
  searchOpen,
  searchQuery,
  searchFocusTick,
  onSearchQueryChange,
  onCloseSearch,
}: WatchlistViewProps) {
  const isWatched = mode === 'watched';
  const [groupBy, setGroupBy] = useState<GroupByOption>(
    DEFAULT_WATCHLIST_VIEW_PREFERENCES.groupBy,
  );
  const [sort, setSort] = useState<SortOption>(DEFAULT_WATCHLIST_VIEW_PREFERENCES.sort);
  const [providerFilter, setProviderFilter] = useState<string>(
    DEFAULT_WATCHLIST_VIEW_PREFERENCES.providerFilter,
  );
  const [genreFilter, setGenreFilter] = useState<string>('');
  const [mediaTypeFilter, setMediaTypeFilter] = useState<'' | MediaType>('');
  const [includeAddons, setIncludeAddons] = useState(
    DEFAULT_WATCHLIST_VIEW_PREFERENCES.includeAddons,
  );
  const [prefsLoaded, setPrefsLoaded] = useState(isWatched);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);

  const [groups, setGroups] = useState<WatchlistGroup[]>([]);
  const [providers, setProviders] = useState<ProviderDto[]>(() => cachedProviders ?? []);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState('');
  const [keyboardGrab, setKeyboardGrab] = useState<KeyboardGrabState | null>(null);
  const [reorderModalState, setReorderModalState] = useState<{
    groupKey: string;
    focusItemId: string | null;
  } | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareCopied, setShareCopied] = useState(false);

  const filterMenuId = useId();
  const filterTriggerRef = useRef<HTMLButtonElement | null>(null);
  const filterPopoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const hasLoadedRef = useRef(false);
  const providersLoadedForSignalRef = useRef<number | null>(
    cachedProviders && cachedProviders.length > 0 ? (cachedProvidersSignal ?? null) : null,
  );
  const requestSeqRef = useRef(0);
  const skipNextLoadRef = useRef(false);
  const groupsRef = useRef<WatchlistGroup[]>(groups);
  const prefsRef = useRef<WatchlistViewPreferences>({
    ...DEFAULT_WATCHLIST_VIEW_PREFERENCES,
  });
  const activeDragRef = useRef<ActivePointerDrag | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const lastAutoScrollTsRef = useRef<number>(0);
  const gridRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const announceTimerRef = useRef<number | null>(null);
  const shareTimerRef = useRef<number | null>(null);
  const ignoringBlurRef = useRef(false);
  const ratingSeqRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);

  useEffect(() => {
    prefsRef.current = { groupBy, sort, providerFilter, includeAddons };
  }, [groupBy, sort, providerFilter, includeAddons]);

  const persistViewPrefs = useCallback(
    (patch: Partial<WatchlistViewPreferences>) => {
      const next: WatchlistViewPreferences = { ...prefsRef.current, ...patch };
      prefsRef.current = next;
      if (isWatched) return;
      void api.saveWatchlistPreferences(next).catch(() => {
        // Keep UI responsive; transient preference save failures should not block viewing
      });
    },
    [isWatched],
  );

  const updateGroupBy = useCallback(
    (next: GroupByOption) => {
      setGroupBy(next);
      persistViewPrefs({ groupBy: next });
    },
    [persistViewPrefs],
  );

  const updateSort = useCallback(
    (next: SortOption) => {
      setSort(next);
      persistViewPrefs({ sort: next });
    },
    [persistViewPrefs],
  );

  const updateProviderFilter = useCallback(
    (next: string) => {
      setProviderFilter(next);
      persistViewPrefs({ providerFilter: next });
    },
    [persistViewPrefs],
  );

  const updateIncludeAddons = useCallback(
    (next: boolean) => {
      setIncludeAddons(next);
      persistViewPrefs({ includeAddons: next });
    },
    [persistViewPrefs],
  );

  useEffect(() => {
    if (isWatched) {
      setPrefsLoaded(true);
      return;
    }
    let cancelled = false;
    api
      .getWatchlistPreferences()
      .then((res) => {
        if (cancelled) return;
        const p = res.preferences;
        prefsRef.current = p;
        setGroupBy(p.groupBy);
        setSort(p.sort);
        setProviderFilter(p.providerFilter);
        setIncludeAddons(p.includeAddons);
      })
      .catch(() => {
        // Fall back to default view preferences if loading preferences fails
      })
      .finally(() => {
        if (!cancelled) {
          setPrefsLoaded(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isWatched]);

  const announce = useCallback((message: string) => {
    setLiveStatus('');
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
    }
    announceTimerRef.current = window.setTimeout(() => {
      setLiveStatus(message);
      announceTimerRef.current = null;
    }, 30);
  }, []);

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) {
      window.cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
      }
      stopAutoScroll();
      document.documentElement.classList.remove('is-dragging-watchlist');
    };
  }, [stopAutoScroll]);

  const loadData = useCallback(
    async (options?: { skipProviders?: boolean; providersSignal?: number }) => {
      const requestId = ++requestSeqRef.current;
      if (!hasLoadedRef.current) {
        setLoading(true);
      }
      setError(null);
      try {
        if (options?.skipProviders) {
          const wlRes = await api.getWatchlist({
            view: mode,
            groupBy,
            sort,
            includeAddons,
          });
          if (requestId !== requestSeqRef.current) return;
          setGroups(wlRes.groups);
        } else {
          const [wlRes, provRes] = await Promise.all([
            api.getWatchlist({ view: mode, groupBy, sort, includeAddons }),
            api.getProviders(),
          ]);
          if (requestId !== requestSeqRef.current) return;
          setGroups(wlRes.groups);
          setProviders(provRes.providers);
          if (options?.providersSignal !== undefined) {
            providersLoadedForSignalRef.current = options.providersSignal;
            onProvidersLoaded?.(provRes.providers, options.providersSignal);
          }
        }
        hasLoadedRef.current = true;
      } catch (err) {
        if (requestId !== requestSeqRef.current) return;
        setError(
          err instanceof Error
            ? err.message
            : isWatched
              ? 'Failed to load watched titles'
              : 'Failed to load watchlist',
        );
      } finally {
        if (requestId === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [mode, isWatched, groupBy, sort, includeAddons, onProvidersLoaded],
  );

  useEffect(() => {
    if (!prefsLoaded) return;
    if (skipNextLoadRef.current) {
      skipNextLoadRef.current = false;
      return;
    }
    const skipProviders = providersLoadedForSignalRef.current === refreshSignal;
    void loadData({ skipProviders, providersSignal: refreshSignal });
  }, [loadData, prefsLoaded, refreshSignal]);

  const persistGlobalOrder = useCallback(
    async (
      orderedGlobalIds: string[],
      previousGroups: WatchlistGroup[],
      switchToCustomSort: boolean,
    ): Promise<string | null> => {
      const previousSort = sort;
      setError(null);
      if (switchToCustomSort) {
        skipNextLoadRef.current = true;
        setSort('custom');
        persistViewPrefs({ sort: 'custom' });
      }
      try {
        await api.saveWatchlistOrder(orderedGlobalIds);
        return null;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to save custom order';
        groupsRef.current = previousGroups;
        setGroups(previousGroups);
        if (switchToCustomSort) {
          skipNextLoadRef.current = true;
          setSort(previousSort);
          persistViewPrefs({ sort: previousSort });
        }
        setError(message);
        return message;
      }
    },
    [persistViewPrefs, sort],
  );

  const commitGlobalOrderIds = useCallback(
    (
      nextGlobalIds: string[],
      announcement: string,
      options?: { groupKey?: string; releasedCardEl?: HTMLElement | null },
    ): Promise<string | null> => {
      const previousGroups = groupsRef.current;
      const currentGlobalIds = extractGlobalOrderedIds(previousGroups);
      const orderChanged =
        nextGlobalIds.length !== currentGlobalIds.length ||
        nextGlobalIds.some((id, idx) => id !== currentGlobalIds[idx]);
      if (!orderChanged) return Promise.resolve(null);

      const gridEl = options?.groupKey
        ? (gridRefs.current.get(options.groupKey) ?? null)
        : null;
      const previousRects = new Map<string, DOMRect>();
      if (gridEl && !prefersReducedMotion()) {
        const cards = gridEl.querySelectorAll<HTMLElement>('[data-item-id]');
        if (cards.length <= 80) {
          for (const card of cards) {
            const id = card.dataset.itemId;
            if (id) previousRects.set(id, card.getBoundingClientRect());
          }
        }
      }

      const nextGroups = projectGroupsWithGlobalOrder(previousGroups, nextGlobalIds);
      groupsRef.current = nextGroups;
      setGroups(nextGroups);

      if (gridEl && previousRects.size > 0) {
        window.requestAnimationFrame(() => {
          animateFlip(gridEl, previousRects, options?.releasedCardEl);
        });
      }

      announce(announcement);

      return persistGlobalOrder(nextGlobalIds, previousGroups, sort !== 'custom');
    },
    [announce, persistGlobalOrder, sort],
  );

  const commitGroupReorder = useCallback(
    (
      groupKey: string,
      groupLabel: string,
      visibleItemIds: string[],
      fromIndex: number,
      toIndex: number,
      movedItemName: string,
      releasedCardEl?: HTMLElement | null,
    ) => {
      if (fromIndex === toIndex) return;
      const currentGlobalIds = extractGlobalOrderedIds(groupsRef.current);
      const nextVisibleIds = reorderArray(visibleItemIds, fromIndex, toIndex);
      const nextGlobalIds = mergeReorderedSubset(currentGlobalIds, nextVisibleIds);
      const movedId = visibleItemIds[fromIndex];
      const newGlobalRank = movedId ? nextGlobalIds.indexOf(movedId) + 1 : toIndex + 1;
      void commitGlobalOrderIds(
        nextGlobalIds,
        `Moved ${movedItemName} to global rank #${newGlobalRank} in ${groupLabel}.`,
        { groupKey, releasedCardEl },
      );
    },
    [commitGlobalOrderIds],
  );

  const handleQuickMoveEdge = useCallback(
    (
      group: WatchlistGroup,
      item: WatchlistItemView,
      itemIndex: number,
      edge: 'top' | 'bottom',
    ) => {
      if (group.items.length < 2) return;
      if (edge === 'top' && itemIndex === 0) return;
      if (edge === 'bottom' && itemIndex === group.items.length - 1) return;

      const currentGlobalIds = extractGlobalOrderedIds(groupsRef.current);
      const nextVisibleIds = moveItemToEdge(
        group.items.map((i) => i.id),
        itemIndex,
        edge,
      );
      const nextGlobalIds = mergeReorderedSubset(currentGlobalIds, nextVisibleIds);
      const newGlobalRank = nextGlobalIds.indexOf(item.id) + 1;
      void commitGlobalOrderIds(
        nextGlobalIds,
        `Moved ${item.name} to ${edge === 'top' ? 'top' : 'bottom'} of ${group.label} (global rank #${newGlobalRank}).`,
        { groupKey: group.key },
      );
    },
    [commitGlobalOrderIds],
  );

  const handleApplyBatchOrder = useCallback(
    (groupLabel: string, orderedGlobalIds: string[]): Promise<string | null> => {
      return commitGlobalOrderIds(
        orderedGlobalIds,
        `Updated global watchlist order from ${groupLabel}.`,
      );
    },
    [commitGlobalOrderIds],
  );

  const clearPointerDragIndicator = (drag: ActivePointerDrag) => {
    if (drag.dropIndicatorEl) {
      delete drag.dropIndicatorEl.dataset.dropSide;
      drag.dropIndicatorEl = null;
    }
  };

  const updatePointerDragVisuals = useCallback((drag: ActivePointerDrag) => {
    const scrollDeltaX = window.scrollX - drag.startScrollX;
    const scrollDeltaY = window.scrollY - drag.startScrollY;
    const dx = drag.lastClientX - drag.startClientX + scrollDeltaX;
    const dy = drag.lastClientY - drag.startClientY + scrollDeltaY;
    drag.cardEl.style.transform = `translate(${dx}px, ${dy}px) scale(1.02)`;

    const target = computeDropTargetFromPointer(
      drag.rects,
      scrollDeltaX,
      scrollDeltaY,
      drag.lastClientX,
      drag.lastClientY,
      drag.sourceIndex,
    );

    clearPointerDragIndicator(drag);
    if (target) {
      drag.dropIndex = target.targetIndex;
      const indicatorRect = drag.rects[target.indicatorIndex];
      if (indicatorRect) {
        const indicatorCard = drag.gridEl.querySelector<HTMLElement>(
          `[data-item-id="${CSS.escape(indicatorRect.itemId)}"]`,
        );
        if (indicatorCard) {
          indicatorCard.dataset.dropSide = target.side;
          drag.dropIndicatorEl = indicatorCard;
        }
      }
    } else {
      drag.dropIndex = null;
    }
  }, []);

  const startAutoScrollLoop = useCallback(() => {
    stopAutoScroll();
    lastAutoScrollTsRef.current = window.performance.now();

    const tick = (now: number) => {
      const drag = activeDragRef.current;
      if (!drag) {
        autoScrollRafRef.current = null;
        return;
      }

      const dtSeconds = Math.min((now - lastAutoScrollTsRef.current) / 1000, 0.05);
      lastAutoScrollTsRef.current = now;

      if (drag.hasMovedPointer) {
        const deltaY = computeEdgeAutoScrollDelta(
          drag.lastClientY,
          window.innerHeight,
          dtSeconds,
        );
        if (deltaY !== 0) {
          const prevScrollY = window.scrollY;
          window.scrollBy(0, deltaY);
          if (window.scrollY !== prevScrollY) {
            updatePointerDragVisuals(drag);
          }
        }
      }

      autoScrollRafRef.current = window.requestAnimationFrame(tick);
    };

    autoScrollRafRef.current = window.requestAnimationFrame(tick);
  }, [stopAutoScroll, updatePointerDragVisuals]);

  const endPointerDrag = useCallback(
    (cancel: boolean) => {
      const drag = activeDragRef.current;
      if (!drag) return;
      activeDragRef.current = null;
      stopAutoScroll();

      document.documentElement.classList.remove('is-dragging-watchlist');
      clearPointerDragIndicator(drag);

      drag.cardEl.classList.remove('is-dragging');
      drag.cardEl.style.transform = '';

      if (drag.handleEl.hasPointerCapture(drag.pointerId)) {
        try {
          drag.handleEl.releasePointerCapture(drag.pointerId);
        } catch {
          // Ignore if capture was already released
        }
      }

      if (cancel) {
        announce(`Cancelled reordering ${drag.itemName}.`);
        return;
      }

      if (drag.dropIndex !== null && drag.dropIndex !== drag.sourceIndex) {
        commitGroupReorder(
          drag.groupKey,
          drag.groupLabel,
          drag.visibleItemIds,
          drag.sourceIndex,
          drag.dropIndex,
          drag.itemName,
          drag.cardEl,
        );
      }
    },
    [announce, commitGroupReorder, stopAutoScroll],
  );

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = activeDragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;

      drag.lastClientX = e.clientX;
      drag.lastClientY = e.clientY;
      if (
        !drag.hasMovedPointer &&
        Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) >= 6
      ) {
        drag.hasMovedPointer = true;
      }

      updatePointerDragVisuals(drag);
    };

    const onPointerUp = (e: PointerEvent) => {
      const drag = activeDragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      endPointerDrag(false);
    };

    const onPointerCancel = (e: PointerEvent) => {
      const drag = activeDragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      endPointerDrag(true);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && activeDragRef.current) {
        e.preventDefault();
        endPointerDrag(true);
      }
    };

    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerCancel);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerCancel);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [endPointerDrag, updatePointerDragVisuals]);

  const handleDragHandlePointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    group: WatchlistGroup,
    item: WatchlistItemView,
    sourceIndex: number,
  ) => {
    if (e.button !== 0 || activeDragRef.current || group.items.length < 2) return;
    const handleEl = e.currentTarget;
    const cardEl = handleEl.closest<HTMLElement>('[data-item-id]');
    const gridEl = gridRefs.current.get(group.key);
    if (!cardEl || !gridEl) return;

    e.preventDefault();

    const rects: SnapshotRect[] = group.items
      .map((gItem) => {
        const el = gridEl.querySelector<HTMLElement>(
          `[data-item-id="${CSS.escape(gItem.id)}"]`,
        );
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          itemId: gItem.id,
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
        };
      })
      .filter((r): r is SnapshotRect => r !== null);

    try {
      handleEl.setPointerCapture(e.pointerId);
    } catch {
      // Fallback safely if pointer capture is unavailable
    }

    document.documentElement.classList.add('is-dragging-watchlist');
    cardEl.classList.add('is-dragging');
    cardEl.style.transform = 'translate(0px, 0px) scale(1.02)';

    activeDragRef.current = {
      pointerId: e.pointerId,
      groupKey: group.key,
      groupLabel: group.label,
      itemId: item.id,
      itemName: item.name,
      sourceIndex,
      visibleItemIds: group.items.map((gItem) => gItem.id),
      handleEl,
      cardEl,
      gridEl,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startScrollX: window.scrollX,
      startScrollY: window.scrollY,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      hasMovedPointer: false,
      rects,
      dropIndex: null,
      dropIndicatorEl: null,
    };

    startAutoScrollLoop();
  };

  const handleDragHandleKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    group: WatchlistGroup,
    item: WatchlistItemView,
    currentIndex: number,
  ) => {
    if (group.items.length < 2) return;
    const isGrabbed =
      keyboardGrab !== null &&
      keyboardGrab.groupKey === group.key &&
      keyboardGrab.itemId === item.id;

    if (!isGrabbed) {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        const initialGlobalIds = extractGlobalOrderedIds(groupsRef.current);
        setKeyboardGrab({
          groupKey: group.key,
          groupLabel: group.label,
          itemId: item.id,
          itemName: item.name,
          initialItemIds: initialGlobalIds,
          hasMoved: false,
        });
        const displayRank = item.globalRank ?? currentIndex + 1;
        announce(
          `Grabbed ${item.name}, global rank #${displayRank} in ${group.label}. Use arrow keys to move, Space to drop, Escape to cancel.`,
        );
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      const restoredGroups = projectGroupsWithGlobalOrder(
        groupsRef.current,
        keyboardGrab.initialItemIds,
      );
      groupsRef.current = restoredGroups;
      setGroups(restoredGroups);
      setKeyboardGrab(null);
      announce(`Cancelled reordering ${item.name}. Restored original order.`);
      return;
    }

    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      const moved = keyboardGrab.hasMoved;
      const initialIds = keyboardGrab.initialItemIds;
      setKeyboardGrab(null);
      if (moved) {
        const latestGlobalIds = extractGlobalOrderedIds(groupsRef.current);
        const previousGroups = projectGroupsWithGlobalOrder(groupsRef.current, initialIds);
        void persistGlobalOrder(latestGlobalIds, previousGroups, sort !== 'custom');
        const finalRank = latestGlobalIds.indexOf(item.id) + 1;
        announce(`Dropped ${item.name} at global rank #${finalRank} in ${group.label}.`);
      } else {
        announce(`Dropped ${item.name} without changing its position.`);
      }
      return;
    }

    let nextIndex: number;
    if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      nextIndex = currentIndex - 1;
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      nextIndex = currentIndex + 1;
    } else {
      return;
    }

    e.preventDefault();
    if (nextIndex < 0 || nextIndex >= group.items.length) return;

    const handleEl = e.currentTarget;
    const gridEl = gridRefs.current.get(group.key) ?? null;
    const previousRects = new Map<string, DOMRect>();
    if (gridEl && !prefersReducedMotion()) {
      const cards = gridEl.querySelectorAll<HTMLElement>('[data-item-id]');
      if (cards.length <= 80) {
        for (const card of cards) {
          const id = card.dataset.itemId;
          if (id) previousRects.set(id, card.getBoundingClientRect());
        }
      }
    }

    ignoringBlurRef.current = true;
    const currentGlobalIds = extractGlobalOrderedIds(groupsRef.current);
    const nextVisibleIds = reorderArray(
      group.items.map((i) => i.id),
      currentIndex,
      nextIndex,
    );
    const nextGlobalIds = mergeReorderedSubset(currentGlobalIds, nextVisibleIds);
    const nextGroups = projectGroupsWithGlobalOrder(groupsRef.current, nextGlobalIds);
    groupsRef.current = nextGroups;
    setGroups(nextGroups);
    setKeyboardGrab((prev) => (prev ? { ...prev, hasMoved: true } : prev));

    window.requestAnimationFrame(() => {
      const cardEl = handleEl.closest<HTMLElement>('[data-item-id]');
      cardEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      handleEl.focus({ preventScroll: true });
      ignoringBlurRef.current = false;
      if (previousRects.size > 0) {
        animateFlip(gridEl, previousRects);
      }
    });

    const newRank = nextGlobalIds.indexOf(item.id) + 1;
    announce(`Moved ${item.name} to global rank #${newRank} in ${group.label}.`);
  };

  const handleDragHandleBlur = (groupKey: string, itemId: string) => {
    if (ignoringBlurRef.current) return;
    if (!keyboardGrab || keyboardGrab.groupKey !== groupKey || keyboardGrab.itemId !== itemId) {
      return;
    }
    const moved = keyboardGrab.hasMoved;
    const initialIds = keyboardGrab.initialItemIds;
    setKeyboardGrab(null);
    if (moved) {
      const latestGlobalIds = extractGlobalOrderedIds(groupsRef.current);
      const previousGroups = projectGroupsWithGlobalOrder(groupsRef.current, initialIds);
      void persistGlobalOrder(latestGlobalIds, previousGroups, sort !== 'custom');
    }
  };

  const updateItemRatingLocally = useCallback((itemId: string, nextRating: number | null) => {
    const nextGroups = groupsRef.current.map((group) => {
      if (!group.items.some((gItem) => gItem.id === itemId)) {
        return group;
      }
      return {
        ...group,
        items: group.items.map((gItem) =>
          gItem.id === itemId ? { ...gItem, userRating: nextRating } : gItem,
        ),
      };
    });
    groupsRef.current = nextGroups;
    setGroups(nextGroups);
  }, []);

  const handlePatch = async (
    item: WatchlistItemView,
    patch: {
      state?: WatchlistState;
      user_rating?: number | null;
      provider_override_id?: string | null;
    },
  ) => {
    const isRatingOnly =
      patch.user_rating !== undefined &&
      patch.state === undefined &&
      patch.provider_override_id === undefined;

    if (isRatingOnly) {
      const previousRating = item.userRating;
      const nextRating = patch.user_rating ?? null;
      const seq = (ratingSeqRef.current.get(item.id) ?? 0) + 1;
      ratingSeqRef.current.set(item.id, seq);

      setError(null);
      updateItemRatingLocally(item.id, nextRating);

      try {
        await api.updateWatchlistItem(item.id, patch);
        const crossedTasteThreshold =
          (previousRating !== null && previousRating >= 4) !==
          (nextRating !== null && nextRating >= 4);
        if (crossedTasteThreshold && ratingSeqRef.current.get(item.id) === seq) {
          void loadData({ skipProviders: true });
        }
      } catch (err) {
        if (ratingSeqRef.current.get(item.id) === seq) {
          updateItemRatingLocally(item.id, previousRating);
          setError(err instanceof Error ? err.message : 'Update failed');
        }
      }
      return;
    }

    setBusyId(item.id);
    setError(null);
    try {
      await api.updateWatchlistItem(item.id, patch);
      if (patch.state !== undefined && patch.state !== item.state) {
        if (!isWatched && patch.state === 'completed') {
          announce(`Moved ${item.name} to Watched.`);
        } else if (isWatched && (patch.state === 'queued' || patch.state === 'watching')) {
          announce(`Moved ${item.name} back to Watchlist.`);
        } else if (patch.state === 'dropped' || patch.state === 'dismissed') {
          announce(
            `Removed ${item.name} from ${isWatched ? 'Watched' : 'Watchlist'}. Re-add it anytime to bring it back.`,
          );
        }
      }
      await loadData({ skipProviders: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await api.deleteWatchlistItem(id);
      await loadData({ skipProviders: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusyId(null);
    }
  };

  const providerOptions = useMemo(() => {
    const derived = getWatchlistProviderOptions(groups, includeAddons);
    if (!providerFilter || derived.some((opt) => opt.id === providerFilter)) {
      return derived;
    }
    const fallbackLabel =
      providerFilter === UNAVAILABLE_SERVICE_GROUP
        ? UNAVAILABLE_SERVICE_GROUP
        : (providers.find((p) => p.id === providerFilter)?.canonicalName ?? providerFilter);
    return [...derived, { id: providerFilter, label: fallbackLabel }].sort((a, b) => {
      if (a.id === UNAVAILABLE_SERVICE_GROUP) return 1;
      if (b.id === UNAVAILABLE_SERVICE_GROUP) return -1;
      return a.label.localeCompare(b.label);
    });
  }, [groups, includeAddons, providerFilter, providers]);

  const genreOptions = useMemo(() => {
    const derived = getWatchlistGenreOptions(groups);
    if (!genreFilter || derived.includes(genreFilter)) {
      return derived;
    }
    return [...derived, genreFilter].sort((a, b) => a.localeCompare(b));
  }, [groups, genreFilter]);

  const selectedProviderLabel = useMemo(() => {
    if (!providerFilter) return '';
    return (
      providerOptions.find((opt) => opt.id === providerFilter)?.label ?? providerFilter
    );
  }, [providerFilter, providerOptions]);

  const globalOrderedIds = useMemo(() => extractGlobalOrderedIds(groups), [groups]);
  const totalGlobalCount = globalOrderedIds.length;

  const visibleGroups = useMemo(
    () =>
      filterWatchlistGroups(
        groups,
        {
          providerId: providerFilter,
          genre: genreFilter,
          mediaType: mediaTypeFilter,
          searchQuery,
        },
        {
          groupBy,
          includeAddons,
        },
      ),
    [groups, providerFilter, genreFilter, mediaTypeFilter, searchQuery, groupBy, includeAddons],
  );

  const visibleUniqueCount = useMemo(
    () => countUniqueWatchlistItems(visibleGroups),
    [visibleGroups],
  );

  const hasClientFilters = Boolean(
    providerFilter || genreFilter || mediaTypeFilter || searchQuery.trim(),
  );

  const activeControlCount = useMemo(() => {
    let count = 0;
    if (groupBy !== DEFAULT_WATCHLIST_VIEW_PREFERENCES.groupBy) count += 1;
    if (sort !== DEFAULT_WATCHLIST_VIEW_PREFERENCES.sort) count += 1;
    if (providerFilter) count += 1;
    if (genreFilter) count += 1;
    if (mediaTypeFilter) count += 1;
    if (includeAddons !== DEFAULT_WATCHLIST_VIEW_PREFERENCES.includeAddons) count += 1;
    return count;
  }, [groupBy, sort, providerFilter, genreFilter, mediaTypeFilter, includeAddons]);

  const clearClientFilters = useCallback(() => {
    if (providerFilter) updateProviderFilter('');
    setGenreFilter('');
    setMediaTypeFilter('');
    if (searchQuery) onSearchQueryChange('');
  }, [providerFilter, updateProviderFilter, searchQuery, onSearchQueryChange]);

  const resetAllViewControls = useCallback(() => {
    const nextPrefs: WatchlistViewPreferences = { ...DEFAULT_WATCHLIST_VIEW_PREFERENCES };
    setGroupBy(nextPrefs.groupBy);
    setSort(nextPrefs.sort);
    setProviderFilter(nextPrefs.providerFilter);
    setIncludeAddons(nextPrefs.includeAddons);
    setGenreFilter('');
    setMediaTypeFilter('');
    if (searchQuery) onSearchQueryChange('');
    persistViewPrefs(nextPrefs);
  }, [persistViewPrefs, searchQuery, onSearchQueryChange]);

  useEffect(() => {
    if (searchOpen && searchFocusTick > 0) {
      window.requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
    }
  }, [searchOpen, searchFocusTick]);

  // Keep aria-expanded in sync with native popover state and position popover when CSS Anchor Positioning is unavailable
  useEffect(() => {
    const popover = filterPopoverRef.current;
    if (!popover) return;

    const positionFallback = () => {
      if (typeof CSS !== 'undefined' && CSS.supports('position-area', 'block-end')) {
        return;
      }
      const trigger = filterTriggerRef.current;
      if (!trigger) return;
      const triggerRect = trigger.getBoundingClientRect();
      const popRect = popover.getBoundingClientRect();
      const gap = 8;
      let top = triggerRect.bottom + gap;
      if (top + popRect.height > window.innerHeight - 12 && triggerRect.top - gap - popRect.height >= 12) {
        top = triggerRect.top - gap - popRect.height;
      }
      const left = Math.max(
        12,
        Math.min(triggerRect.right - popRect.width, window.innerWidth - popRect.width - 12),
      );
      popover.style.top = `${Math.round(top)}px`;
      popover.style.left = `${Math.round(left)}px`;
    };

    const onToggle = (e: Event) => {
      const toggleEvent = e as Event & { newState?: string };
      const isOpen = toggleEvent.newState === 'open';
      setFilterMenuOpen(isOpen);
      if (isOpen) {
        positionFallback();
      }
    };

    popover.addEventListener('toggle', onToggle);
    return () => {
      popover.removeEventListener('toggle', onToggle);
    };
  }, []);

  const reorderModalGroup = useMemo(() => {
    if (!reorderModalState || totalGlobalCount < 2) return null;
    return visibleGroups.find((g) => g.key === reorderModalState.groupKey) ?? null;
  }, [reorderModalState, totalGlobalCount, visibleGroups]);

  const reorderModalFilterNote = useMemo(() => {
    const parts: string[] = [];
    if (groupBy !== 'service' && providerFilter && selectedProviderLabel) {
      parts.push(selectedProviderLabel);
    }
    if (genreFilter) parts.push(genreFilter);
    if (mediaTypeFilter) parts.push(mediaTypeFilter === 'series' ? 'TV Series' : 'Movies');
    if (searchQuery.trim()) parts.push(`“${searchQuery.trim()}”`);
    return parts.length > 0 ? `Filtered to ${parts.join(' · ')}.` : undefined;
  }, [groupBy, providerFilter, selectedProviderLabel, genreFilter, mediaTypeFilter, searchQuery]);

  const copyShareText = useCallback(async (url: string): Promise<boolean> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        return true;
      }
    } catch {
      // Fall through to legacy fallback
    }
    return false;
  }, []);

  const markShareCopied = useCallback(() => {
    setShareCopied(true);
    if (shareTimerRef.current !== null) {
      window.clearTimeout(shareTimerRef.current);
    }
    shareTimerRef.current = window.setTimeout(() => {
      setShareCopied(false);
      shareTimerRef.current = null;
    }, 2500);
  }, []);

  useEffect(() => {
    return () => {
      if (shareTimerRef.current !== null) {
        window.clearTimeout(shareTimerRef.current);
      }
    };
  }, []);

  const handleShareWatchlist = async () => {
    setShareBusy(true);
    setError(null);
    try {
      const share = await api.getOrCreateWatchlistShare();
      const fullUrl = `${window.location.origin}${share.sharePath}`;
      setShareUrl(fullUrl);
      const copied = await copyShareText(fullUrl);
      if (copied) {
        markShareCopied();
        announce('Share link copied to clipboard.');
      } else {
        announce('Share link ready to copy.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create share link');
    } finally {
      setShareBusy(false);
    }
  };

  const summaryText = useMemo(() => {
    if (loading) return isWatched ? 'Watched' : 'Watchlist';
    if (hasClientFilters) {
      return `Showing ${visibleUniqueCount} of ${totalGlobalCount} ${totalGlobalCount === 1 ? 'title' : 'titles'}`;
    }
    if (isWatched) {
      return `You have watched ${totalGlobalCount} ${totalGlobalCount === 1 ? 'title' : 'titles'}`;
    }
    return `You want to see ${totalGlobalCount} ${totalGlobalCount === 1 ? 'title' : 'titles'}`;
  }, [loading, isWatched, hasClientFilters, visibleUniqueCount, totalGlobalCount]);

  const ungroupedReorderTarget =
    groupBy === 'none' && visibleGroups.length === 1 && visibleGroups[0]!.items.length > 1
      ? visibleGroups[0]!
      : null;

  const sortLabels: Record<SortOption, string> = {
    custom: 'Custom Order',
    score: 'Score',
    end_date: 'Completion Date',
    service: 'Service',
  };

  const groupLabels: Record<GroupByOption, string> = {
    none: 'None',
    service: 'Service',
    end_date: 'Completion Date',
  };

  const showActiveChips = activeControlCount > 0 || searchQuery.trim().length > 0;
  const searchLabel = isWatched
    ? 'Filter watched titles by title or note'
    : 'Filter watchlist by title or note';
  const searchPlaceholder = isWatched
    ? 'Filter watched titles by title or note…'
    : 'Filter watchlist by title or note…';
  const closeSearchLabel = isWatched ? 'Close watched search' : 'Close watchlist search';

  return (
    <section aria-label={isWatched ? 'Watched' : 'Watchlist'}>
      {(searchOpen || searchQuery.length > 0) && (
        <div className="watchlist-search-bar">
          <label htmlFor="wl-search" className="visually-hidden">
            {searchLabel}
          </label>
          <svg
            className="watchlist-search-icon"
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            ref={searchInputRef}
            id="wl-search"
            type="search"
            className="watchlist-search-input"
            placeholder={searchPlaceholder}
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onCloseSearch();
              }
            }}
          />
          <button
            type="button"
            className="btn-icon-subtle watchlist-search-close"
            aria-label={closeSearchLabel}
            onClick={onCloseSearch}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
              <path
                d="M4 4l8 8M12 4l-8 8"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      )}

      <div className="view-subheader">
        <span className="view-subheader-summary">{summaryText}</span>

        <div className="view-subheader-actions">
          {ungroupedReorderTarget && (
            <button
              type="button"
              className="subheader-btn group-reorder-btn"
              aria-label={`Reorder titles in ${ungroupedReorderTarget.label}`}
              title={`Reorder titles in ${ungroupedReorderTarget.label}`}
              onClick={() =>
                setReorderModalState({
                  groupKey: ungroupedReorderTarget.key,
                  focusItemId: null,
                })
              }
            >
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m7 15 5 5 5-5" />
                <path d="m7 9 5-5 5 5" />
              </svg>
              <span className="subheader-btn-label">Reorder</span>
            </button>
          )}

          <button
            type="button"
            className="subheader-icon-btn"
            disabled={shareBusy}
            aria-label={shareCopied ? 'Link Copied!' : shareBusy ? 'Preparing share link' : 'Share watchlist'}
            title={shareCopied ? 'Link Copied!' : 'Share read-only watchlist & watched list'}
            onClick={() => void handleShareWatchlist()}
          >
            {shareCopied ? (
              <svg
                viewBox="0 0 24 24"
                width="17"
                height="17"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M20 6 9 17l-5-5" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                width="17"
                height="17"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
                <polyline points="16 6 12 2 8 6" />
                <line x1="12" y1="2" x2="12" y2="15" />
              </svg>
            )}
          </button>

          <button
            ref={filterTriggerRef}
            type="button"
            className={`subheader-icon-btn filter-menu-trigger${activeControlCount > 0 ? ' has-active-filters' : ''}`}
            popoverTarget={filterMenuId}
            popoverTargetAction="toggle"
            aria-controls={filterMenuId}
            aria-expanded={filterMenuOpen}
            aria-label="Filters and sorting"
            title="Filters and sorting"
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="3" y1="8" x2="21" y2="8" />
              <circle cx="9" cy="8" r="2.2" fill="currentColor" />
              <line x1="3" y1="16" x2="21" y2="16" />
              <circle cx="15" cy="16" r="2.2" fill="currentColor" />
            </svg>
            {activeControlCount > 0 && (
              <span className="filter-badge" aria-hidden="true">
                {activeControlCount}
              </span>
            )}
          </button>

          <div
            ref={filterPopoverRef}
            id={filterMenuId}
            popover="auto"
            className="filter-popover"
            role="region"
            aria-label="Filter and sort options"
          >
            <div className="filter-menu-row">
              <label htmlFor="wl-sort" className="filter-menu-label">
                Sort by
              </label>
              <select
                id="wl-sort"
                className="filter-menu-select"
                value={sort}
                onChange={(e) => updateSort(e.target.value as SortOption)}
              >
                <option value="custom">Custom Order</option>
                <option value="score">Recommendation Score</option>
                <option value="end_date">Season Completion Date</option>
                <option value="service">Service Name</option>
              </select>
            </div>

            <div className="filter-menu-row">
              <label htmlFor="wl-groupby" className="filter-menu-label">
                Group by
              </label>
              <select
                id="wl-groupby"
                className="filter-menu-select"
                value={groupBy}
                onChange={(e) => updateGroupBy(e.target.value as GroupByOption)}
              >
                <option value="none">No Grouping</option>
                <option value="service">US Streaming Service</option>
                <option value="end_date">Season Completion Date</option>
              </select>
            </div>

            <div className="filter-menu-row">
              <label htmlFor="wl-provider" className="filter-menu-label">
                Service
              </label>
              <select
                id="wl-provider"
                className="filter-menu-select"
                value={providerFilter}
                onChange={(e) => updateProviderFilter(e.target.value)}
              >
                <option value="">All services</option>
                {providerOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="filter-menu-row">
              <label htmlFor="wl-genre" className="filter-menu-label">
                Genre
              </label>
              <select
                id="wl-genre"
                className="filter-menu-select"
                value={genreFilter}
                onChange={(e) => setGenreFilter(e.target.value)}
              >
                <option value="">All genres</option>
                {genreOptions.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </div>

            <div className="filter-menu-row">
              <label htmlFor="wl-media-type" className="filter-menu-label">
                Type
              </label>
              <select
                id="wl-media-type"
                className="filter-menu-select"
                value={mediaTypeFilter}
                onChange={(e) => setMediaTypeFilter(e.target.value as '' | MediaType)}
              >
                <option value="">All types</option>
                <option value="series">TV Series</option>
                <option value="movie">Movies</option>
              </select>
            </div>

            <div className="filter-menu-divider" />

            <label className="filter-menu-checkbox">
              <input
                type="checkbox"
                checked={includeAddons}
                onChange={(e) => updateIncludeAddons(e.target.checked)}
              />
              <span>Include add-on channels</span>
            </label>

            {activeControlCount > 0 && (
              <div className="filter-menu-footer">
                <button
                  type="button"
                  className="filter-reset-btn"
                  onClick={resetAllViewControls}
                >
                  Reset to defaults
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {showActiveChips && (
        <div className="active-filters-bar" aria-label="Active view controls">
          {groupBy !== DEFAULT_WATCHLIST_VIEW_PREFERENCES.groupBy && (
            <span className="filter-pill">
              Group: {groupLabels[groupBy]}
              <button
                type="button"
                aria-label="Clear grouping"
                onClick={() => updateGroupBy(DEFAULT_WATCHLIST_VIEW_PREFERENCES.groupBy)}
              >
                ×
              </button>
            </span>
          )}
          {sort !== DEFAULT_WATCHLIST_VIEW_PREFERENCES.sort && (
            <span className="filter-pill">
              Sort: {sortLabels[sort]}
              <button
                type="button"
                aria-label="Reset sort to Custom Order"
                onClick={() => updateSort(DEFAULT_WATCHLIST_VIEW_PREFERENCES.sort)}
              >
                ×
              </button>
            </span>
          )}
          {providerFilter && (
            <span className="filter-pill">
              Service: {selectedProviderLabel}
              <button
                type="button"
                aria-label={`Clear ${selectedProviderLabel} filter`}
                onClick={() => updateProviderFilter('')}
              >
                ×
              </button>
            </span>
          )}
          {genreFilter && (
            <span className="filter-pill">
              Genre: {genreFilter}
              <button
                type="button"
                aria-label={`Clear ${genreFilter} genre filter`}
                onClick={() => setGenreFilter('')}
              >
                ×
              </button>
            </span>
          )}
          {mediaTypeFilter && (
            <span className="filter-pill">
              Type: {mediaTypeFilter === 'series' ? 'TV Series' : 'Movies'}
              <button
                type="button"
                aria-label="Clear media type filter"
                onClick={() => setMediaTypeFilter('')}
              >
                ×
              </button>
            </span>
          )}
          {includeAddons && (
            <span className="filter-pill">
              Add-ons
              <button
                type="button"
                aria-label="Exclude add-on channels"
                onClick={() => updateIncludeAddons(false)}
              >
                ×
              </button>
            </span>
          )}
          {searchQuery.trim() && (
            <span className="filter-pill">
              Search: &ldquo;{searchQuery.trim()}&rdquo;
              <button
                type="button"
                aria-label="Clear search query"
                onClick={() => onSearchQueryChange('')}
              >
                ×
              </button>
            </span>
          )}
          <button
            type="button"
            className="filter-clear-all"
            onClick={resetAllViewControls}
          >
            Reset
          </button>
        </div>
      )}

      {shareUrl && (
        <div className="status-banner info share-banner" role="status">
          <span className="share-banner-label">
            {shareCopied ? 'Copied read-only link:' : 'Read-only share link:'}
          </span>
          <input
            type="text"
            className="share-url-input"
            value={shareUrl}
            readOnly
            aria-label="Read-only watchlist share URL"
            onFocus={(e) => e.currentTarget.select()}
          />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              void copyShareText(shareUrl).then((ok) => {
                if (ok) markShareCopied();
              });
            }}
          >
            {shareCopied ? 'Copied' : 'Copy'}
          </button>
          <a
            href={shareUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm share-open-link"
          >
            Open
          </a>
          <button
            type="button"
            className="btn-icon-subtle"
            aria-label="Dismiss share link"
            onClick={() => {
              setShareUrl(null);
              setShareCopied(false);
            }}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
              <path
                d="M4 4l8 8M12 4l-8 8"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      )}

      <p className="visually-hidden" role="status" aria-live="polite">
        {liveStatus}
      </p>

      {error && (
        <div className="status-banner error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <p className="card-meta">
          {isWatched ? 'Loading watched titles…' : 'Loading watchlist…'}
        </p>
      ) : error && groups.length === 0 ? (
        <div className="empty-state">
          <h3>{isWatched ? 'Could not load watched titles' : 'Could not load watchlist'}</h3>
          <p>
            {isWatched
              ? 'There was a problem fetching your watched titles. Please try again.'
              : 'There was a problem fetching your watchlist. Please try again.'}
          </p>
          <button type="button" className="btn btn-primary" onClick={() => void loadData()}>
            Retry
          </button>
        </div>
      ) : groups.length === 0 ? (
        isWatched ? (
          <div className="empty-state">
            <h3>No watched titles yet</h3>
            <p>Mark a title as Completed on your Watchlist to move it here.</p>
            {onGoToWatchlist && (
              <button type="button" className="btn btn-primary" onClick={onGoToWatchlist}>
                View Watchlist
              </button>
            )}
          </div>
        ) : (
          <div className="empty-state">
            <h3>Your watchlist is empty</h3>
            <p>Quick-add a series or movie, or configure RSS sources in Settings to populate your Inbox.</p>
            <button type="button" className="btn btn-primary" onClick={onOpenQuickAdd}>
              + Quick Add Title
            </button>
          </div>
        )
      ) : visibleGroups.length === 0 ? (
        <div className="empty-state">
          <h3>
            {providerFilter && !genreFilter && !mediaTypeFilter && !searchQuery.trim()
              ? `No titles match ${selectedProviderLabel}`
              : 'No titles match your current filters'}
          </h3>
          <p>
            {isWatched
              ? 'Try adjusting your filters or clear them to view all watched titles.'
              : 'Try adjusting your filters or clear them to view your full watchlist.'}
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={clearClientFilters}
          >
            Clear filters
          </button>
        </div>
      ) : (
        visibleGroups.map((group) => (
          <div className="group-section" key={group.key}>
            {groupBy !== 'none' && (
              <div className="group-header">
                <h2>{group.label}</h2>
                <div className="group-header-meta">
                  <span className="group-count">
                    {group.items.length} {group.items.length === 1 ? 'title' : 'titles'}
                  </span>
                  {group.items.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-sm group-reorder-btn"
                      aria-label={`Reorder titles in ${group.label}`}
                      onClick={() =>
                        setReorderModalState({ groupKey: group.key, focusItemId: null })
                      }
                    >
                      Reorder
                    </button>
                  )}
                </div>
              </div>
            )}

            <div
              className="card-grid"
              ref={(el) => {
                if (el) {
                  gridRefs.current.set(group.key, el);
                } else {
                  gridRefs.current.delete(group.key);
                }
              }}
            >
              {group.items.map((item, itemIndex) => {
                const activeAvail = item.availability.filter((a) => a.syncStatus !== 'removed');
                const hasSeriesFallback = activeAvail.some(
                  (a) => a.availabilityScope === 'series_fallback',
                );
                const isBusy = busyId === item.id;
                const canReorder = group.items.length > 1;
                const canEditGlobalRank = totalGlobalCount > 1;
                const displayRank = item.globalRank ?? itemIndex + 1;
                const isKeyboardGrabbed =
                  keyboardGrab !== null &&
                  keyboardGrab.groupKey === group.key &&
                  keyboardGrab.itemId === item.id;
                const selectedService = resolveSelectedService(
                  item,
                  groupBy,
                  group,
                  providers,
                  includeAddons,
                  providerFilter,
                );
                const isConfirmedEnd =
                  item.mediaType === 'series' &&
                  item.dateConfidence === 'confirmed' &&
                  Boolean(item.finaleDate);
                const showConfidenceBadge =
                  item.mediaType === 'series' &&
                  Boolean(item.dateConfidence) &&
                  !isConfirmedEnd;
                const showSeriesFallback = hasSeriesFallback && !item.providerOverrideName;
                const hasBadges =
                  showConfidenceBadge || Boolean(item.partSummary) || showSeriesFallback;

                return (
                  <article
                    className={`card${isKeyboardGrabbed ? ' is-keyboard-grabbed' : ''}`}
                    key={`${group.key}-${item.id}`}
                    data-item-id={item.id}
                  >
                    <div className="card-top watchlist-card-top">
                      <div className="card-order-rail">
                        {canEditGlobalRank ? (
                          <button
                            type="button"
                            className="rank-badge rank-badge-btn"
                            aria-label={`Global rank #${displayRank} of ${totalGlobalCount} for ${item.name}. Open batch reorder`}
                            title={`Global rank #${displayRank} — tap to edit order`}
                            onClick={() =>
                              setReorderModalState({
                                groupKey: group.key,
                                focusItemId: item.id,
                              })
                            }
                          >
                            #{displayRank}
                          </button>
                        ) : (
                          <span className="rank-badge" aria-label="Global rank #1 of 1">
                            #{displayRank}
                          </span>
                        )}
                        {canReorder && (
                          <button
                            type="button"
                            className="drag-handle"
                            aria-label={`Reorder ${item.name} in ${group.label}`}
                            aria-pressed={isKeyboardGrabbed}
                            title="Drag to reorder (or press Space and use arrow keys)"
                            onPointerDown={(e) =>
                              handleDragHandlePointerDown(e, group, item, itemIndex)
                            }
                            onKeyDown={(e) =>
                              handleDragHandleKeyDown(e, group, item, itemIndex)
                            }
                            onBlur={() => handleDragHandleBlur(group.key, item.id)}
                          >
                            <svg
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="currentColor"
                              aria-hidden="true"
                            >
                              <circle cx="5" cy="3" r="1.4" />
                              <circle cx="11" cy="3" r="1.4" />
                              <circle cx="5" cy="8" r="1.4" />
                              <circle cx="11" cy="8" r="1.4" />
                              <circle cx="5" cy="13" r="1.4" />
                              <circle cx="11" cy="13" r="1.4" />
                            </svg>
                          </button>
                        )}
                      </div>
                      <TitleThumbnail name={item.name} posterPath={item.posterPath} />
                      <div className="card-title-block">
                        <h3 className="card-title">
                          <TmdbTitleLink
                            name={item.name}
                            mediaType={item.mediaType}
                            tmdbId={item.tmdbId}
                          />
                        </h3>
                        <div className="card-subtitle">
                          {item.mediaType === 'series'
                            ? `Series${item.seasonNumber ? ` · Season ${item.seasonNumber}` : ''}`
                            : 'Movie'}
                          {item.releaseYear ? ` · ${item.releaseYear}` : ''}
                        </div>
                        {canReorder && (
                          <div className="reorder-hint" aria-hidden="true">
                            {isKeyboardGrabbed
                              ? 'Arrows to move · Space to drop · Esc to cancel'
                              : 'Space to reorder'}
                          </div>
                        )}
                      </div>
                      <div className="card-top-right">
                        {selectedService && (
                          <ServiceIcon
                            name={selectedService.name}
                            logoPath={selectedService.logoPath}
                          />
                        )}
                        <span className="score-pill" title="Deterministic fit score (0–100)">
                          {item.score.score}
                        </span>
                        <button
                          type="button"
                          className="btn-icon-danger"
                          disabled={isBusy}
                          aria-label={`Remove ${item.name}`}
                          title={`Remove ${item.name}`}
                          onClick={() => void handleDelete(item.id)}
                        >
                          <svg
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M3 6h18" />
                            <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                            <path d="M10 11v6" />
                            <path d="M14 11v6" />
                          </svg>
                        </button>
                      </div>
                      {(isConfirmedEnd || hasBadges) && (
                        <div className="card-status-row">
                          {isConfirmedEnd && item.finaleDate && (
                            <div className="card-ended">
                              Latest season {formatFinaleVerb(item.finaleDate)}{' '}
                              {item.finaleDate}
                            </div>
                          )}
                          {hasBadges && (
                            <div className="badge-row">
                              {showConfidenceBadge && (
                                <span className={confidenceBadgeClass(item.dateConfidence)}>
                                  {formatConfidenceLabel(item.dateConfidence)}
                                  {item.finaleDate
                                    ? ` · ${formatFinaleVerb(item.finaleDate, { capitalize: true })} ${item.finaleDate}`
                                    : ''}
                                </span>
                              )}
                              {item.partSummary && (
                                <span className="badge badge-warn">{item.partSummary}</span>
                              )}
                              {showSeriesFallback && (
                                <span
                                  className="badge"
                                  title="TMDB lacked season-level provider data"
                                >
                                  Series-level availability
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {item.notes && <div className="card-meta">Note: {item.notes}</div>}

                    <div className="card-controls">
                      <div className="card-controls-primary">
                        <select
                          aria-label={`State for ${item.name}`}
                          disabled={isBusy}
                          value={item.state}
                          onChange={(e) =>
                            void handlePatch(item, { state: e.target.value as WatchlistState })
                          }
                        >
                          <option value="queued">Queued</option>
                          <option value="watching">Watching</option>
                          <option value="completed">Completed</option>
                          <option value="dropped">Dropped</option>
                          <option value="dismissed">Dismissed</option>
                        </select>

                        <StarRating
                          label={`Rating for ${item.name}`}
                          disabled={isBusy}
                          value={item.userRating}
                          onChange={(rating) =>
                            void handlePatch(item, {
                              user_rating: rating,
                            })
                          }
                        />
                      </div>

                      <select
                        aria-label={`Provider override for ${item.name}`}
                        disabled={isBusy}
                        value={item.providerOverrideId ?? ''}
                        onChange={(e) =>
                          void handlePatch(item, {
                            provider_override_id: e.target.value || null,
                          })
                        }
                      >
                        <option value="">Auto provider</option>
                        {getSelectableProviders(item).map((p) => (
                          <option key={p.providerId} value={p.providerId}>
                            {p.providerName}
                          </option>
                        ))}
                      </select>

                      {canReorder && (
                        <div className="card-quick-move">
                          <button
                            type="button"
                            className="btn-icon-subtle"
                            disabled={isBusy || itemIndex === 0}
                            aria-label={`Move ${item.name} to top of ${group.label}`}
                            title={
                              groupBy === 'none'
                                ? 'Move to #1 overall'
                                : `Move to top of ${group.label}`
                            }
                            onClick={() => handleQuickMoveEdge(group, item, itemIndex, 'top')}
                          >
                            <svg
                              width="15"
                              height="15"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M5 5h14" />
                              <path d="M12 19V9" />
                              <path d="m7 14 5-5 5 5" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            className="btn-icon-subtle"
                            disabled={isBusy || itemIndex === group.items.length - 1}
                            aria-label={`Move ${item.name} to bottom of ${group.label}`}
                            title={
                              groupBy === 'none'
                                ? `Move to #${totalGlobalCount} overall`
                                : `Move to bottom of ${group.label}`
                            }
                            onClick={() => handleQuickMoveEdge(group, item, itemIndex, 'bottom')}
                          >
                            <svg
                              width="15"
                              height="15"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M5 19h14" />
                              <path d="M12 5v10" />
                              <path d="m7 10 5 5 5-5" />
                            </svg>
                          </button>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        ))
      )}

      <WatchlistReorderModal
        group={reorderModalGroup}
        globalOrderedIds={globalOrderedIds}
        initialFocusItemId={reorderModalState?.focusItemId ?? null}
        filterNote={reorderModalFilterNote}
        onClose={() => setReorderModalState(null)}
        onApply={handleApplyBatchOrder}
      />
    </section>
  );
}
