import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  UNAVAILABLE_SERVICE_GROUP,
  type DateConfidence,
  type GroupByOption,
  type SortOption,
  type WatchlistGroup,
  type WatchlistItemView,
  type WatchlistState,
} from '../domain/types';
import {
  filterWatchlistGroupsByProvider,
  getSelectableProviders,
  getWatchlistProviderOptions,
} from '../domain/grouping';
import { api, ProviderDto } from './api';

interface WatchlistViewProps {
  refreshSignal: number;
  onOpenQuickAdd: () => void;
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

export function WatchlistView({ refreshSignal, onOpenQuickAdd }: WatchlistViewProps) {
  const [groupBy, setGroupBy] = useState<GroupByOption>('service');
  const [sort, setSort] = useState<SortOption>('score');
  const [providerFilter, setProviderFilter] = useState<string>('');
  const [includeAddons, setIncludeAddons] = useState(false);
  const [includeInactive, setIncludeInactive] = useState(false);

  const [groups, setGroups] = useState<WatchlistGroup[]>([]);
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);

  const loadData = useCallback(
    async (options?: { skipProviders?: boolean }) => {
      const requestId = ++requestSeqRef.current;
      if (!hasLoadedRef.current) {
        setLoading(true);
      }
      setError(null);
      try {
        if (options?.skipProviders && hasLoadedRef.current) {
          const wlRes = await api.getWatchlist({
            groupBy,
            sort,
            includeAddons,
            includeInactive,
          });
          if (requestId !== requestSeqRef.current) return;
          setGroups(wlRes.groups);
        } else {
          const [wlRes, provRes] = await Promise.all([
            api.getWatchlist({ groupBy, sort, includeAddons, includeInactive }),
            api.getProviders(),
          ]);
          if (requestId !== requestSeqRef.current) return;
          setGroups(wlRes.groups);
          setProviders(provRes.providers);
        }
        hasLoadedRef.current = true;
      } catch (err) {
        if (requestId !== requestSeqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load watchlist');
      } finally {
        if (requestId === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [groupBy, sort, includeAddons, includeInactive],
  );

  useEffect(() => {
    void loadData();
  }, [loadData, refreshSignal]);

  const handlePatch = async (
    item: WatchlistItemView,
    patch: {
      state?: WatchlistState;
      user_rating?: number | null;
      provider_override_id?: string | null;
    },
  ) => {
    setBusyId(item.id);
    setError(null);
    try {
      await api.updateWatchlistItem(item.id, patch);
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

  const selectedProviderLabel = useMemo(() => {
    if (!providerFilter) return '';
    return (
      providerOptions.find((opt) => opt.id === providerFilter)?.label ?? providerFilter
    );
  }, [providerFilter, providerOptions]);

  const visibleGroups = useMemo(
    () =>
      filterWatchlistGroupsByProvider(groups, providerFilter, {
        groupBy,
        includeAddons,
      }),
    [groups, providerFilter, groupBy, includeAddons],
  );

  return (
    <section aria-label="Watchlist">
      <div className="toolbar">
        <div className="control-group">
          <label htmlFor="wl-groupby">Group by</label>
          <select
            id="wl-groupby"
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value as GroupByOption)}
          >
            <option value="service">US Streaming Service</option>
            <option value="end_date">Season Completion Date</option>
          </select>
        </div>

        <div className="control-group">
          <label htmlFor="wl-sort">Sort by</label>
          <select
            id="wl-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortOption)}
          >
            <option value="score">Recommendation Score</option>
            <option value="end_date">Season Completion Date</option>
            <option value="service">Service Name</option>
          </select>
        </div>

        <div className="control-group">
          <label htmlFor="wl-provider">Service</label>
          <select
            id="wl-provider"
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
          >
            <option value="">All services</option>
            {providerOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={includeAddons}
            onChange={(e) => setIncludeAddons(e.target.checked)}
          />
          Include add-on channels
        </label>

        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={includeInactive}
            onChange={(e) => setIncludeInactive(e.target.checked)}
          />
          Show completed / dropped
        </label>
      </div>

      {error && (
        <div className="status-banner error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <p className="card-meta">Loading watchlist…</p>
      ) : error && groups.length === 0 ? (
        <div className="empty-state">
          <h3>Could not load watchlist</h3>
          <p>There was a problem fetching your watchlist. Please try again.</p>
          <button type="button" className="btn btn-primary" onClick={() => void loadData()}>
            Retry
          </button>
        </div>
      ) : groups.length === 0 ? (
        <div className="empty-state">
          <h3>Your watchlist is empty</h3>
          <p>Quick-add a series or movie, or configure RSS sources in Settings to populate your Inbox.</p>
          <button type="button" className="btn btn-primary" onClick={onOpenQuickAdd}>
            + Quick Add Title
          </button>
        </div>
      ) : visibleGroups.length === 0 ? (
        <div className="empty-state">
          <h3>No titles match {selectedProviderLabel}</h3>
          <p>Try choosing another service provider or clear the filter to view your full watchlist.</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setProviderFilter('')}
          >
            Clear filter
          </button>
        </div>
      ) : (
        visibleGroups.map((group) => (
          <div className="group-section" key={group.key}>
            <div className="group-header">
              <h2>{group.label}</h2>
              <span className="group-count">
                {group.items.length} {group.items.length === 1 ? 'title' : 'titles'}
              </span>
            </div>

            <div className="card-grid">
              {group.items.map((item) => {
                const activeAvail = item.availability.filter((a) => a.syncStatus !== 'removed');
                const hasSeriesFallback = activeAvail.some(
                  (a) => a.availabilityScope === 'series_fallback',
                );
                const isBusy = busyId === item.id;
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
                  <article className="card" key={`${group.key}-${item.id}`}>
                    <div className="card-top">
                      <div className="card-header-main">
                        <TitleThumbnail name={item.name} posterPath={item.posterPath} />
                        <div className="card-title-block">
                          <h3 className="card-title">{item.name}</h3>
                          <div className="card-subtitle">
                            {item.mediaType === 'series'
                              ? `Series${item.seasonNumber ? ` · Season ${item.seasonNumber}` : ''}`
                              : 'Movie'}
                            {item.releaseYear ? ` · ${item.releaseYear}` : ''}
                          </div>
                          {isConfirmedEnd && (
                            <div className="card-ended">
                              Latest season ended {item.finaleDate}
                            </div>
                          )}
                        </div>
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
                    </div>

                    {hasBadges && (
                      <div className="badge-row">
                        {showConfidenceBadge && (
                          <span className={confidenceBadgeClass(item.dateConfidence)}>
                            {formatConfidenceLabel(item.dateConfidence)}
                            {item.finaleDate ? ` · Ends ${item.finaleDate}` : ''}
                          </span>
                        )}
                        {item.partSummary && (
                          <span className="badge badge-warn">{item.partSummary}</span>
                        )}
                        {showSeriesFallback && (
                          <span className="badge" title="TMDB lacked season-level provider data">
                            Series-level availability
                          </span>
                        )}
                      </div>
                    )}

                    {item.notes && <div className="card-meta">Note: {item.notes}</div>}

                    <div className="card-controls">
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

                      <select
                        aria-label={`Rating for ${item.name}`}
                        disabled={isBusy}
                        value={item.userRating ?? ''}
                        onChange={(e) =>
                          void handlePatch(item, {
                            user_rating: e.target.value ? Number(e.target.value) : null,
                          })
                        }
                      >
                        <option value="">No rating</option>
                        <option value="5">★★★★★ (5)</option>
                        <option value="4">★★★★ (4)</option>
                        <option value="3">★★★ (3)</option>
                        <option value="2">★★ (2)</option>
                        <option value="1">★ (1)</option>
                      </select>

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
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        ))
      )}
    </section>
  );
}
