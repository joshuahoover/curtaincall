import { useCallback, useEffect, useState } from 'react';
import type { SharedWatchlistItemView, WatchlistState } from '../domain/types';
import { api } from './api';
import { ReadOnlyStarRating } from './StarRating';
import { TmdbTitleLink } from './TmdbTitleLink';

const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p';

function formatStateLabel(state: WatchlistState): string {
  switch (state) {
    case 'queued':
      return 'Queued';
    case 'watching':
      return 'Watching';
    case 'completed':
      return 'Completed';
    case 'dropped':
      return 'Dropped';
    case 'dismissed':
      return 'Dismissed';
  }
}

function stateBadgeClass(state: WatchlistState): string {
  switch (state) {
    case 'watching':
      return 'badge badge-info';
    case 'completed':
      return 'badge badge-ok';
    case 'dropped':
    case 'dismissed':
      return 'badge badge-muted';
    default:
      return 'badge';
  }
}

function SharedThumbnail({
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

function SharedServiceBadge({
  name,
  logoPath,
}: {
  name: string;
  logoPath: string | null;
}) {
  const [failed, setFailed] = useState(false);

  return (
    <span className="shared-provider">
      {!logoPath || failed ? (
        <span className="service-icon service-icon-fallback" aria-hidden="true">
          {serviceInitials(name)}
        </span>
      ) : (
        <img
          className="service-icon"
          src={`${TMDB_IMAGE_BASE}/w45${logoPath}`}
          srcSet={`${TMDB_IMAGE_BASE}/w45${logoPath} 45w, ${TMDB_IMAGE_BASE}/w92${logoPath} 92w`}
          sizes="22px"
          width={22}
          height={22}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      )}
      <span>{name}</span>
    </span>
  );
}

interface SharedWatchlistViewProps {
  token: string;
}

export function SharedWatchlistView({ token }: SharedWatchlistViewProps) {
  const [items, setItems] = useState<SharedWatchlistItemView[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Shared Watchlist — CurtainCall';

    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);

    return () => {
      document.title = prevTitle;
      meta.remove();
    };
  }, []);

  const loadShared = useCallback(async () => {
    setLoading(true);
    setError(null);
    setNotFound(false);
    try {
      const data = await api.getSharedWatchlist(token);
      setItems(data.items);
      setUpdatedAt(data.updatedAt);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load shared watchlist';
      if (message.toLowerCase().includes('not found')) {
        setNotFound(true);
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadShared();
  }, [loadShared]);

  const formattedUpdated =
    updatedAt && !Number.isNaN(Date.parse(updatedAt))
      ? new Intl.DateTimeFormat(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        }).format(new Date(updatedAt))
      : null;

  return (
    <div className="app-frame">
      <header className="site-header shared-header">
        <div className="site-header-inner">
          <div className="brand shared-brand">
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 36 16" width="32" height="14" focusable="false">
                <circle cx="8" cy="8" r="6" fill="var(--brand-dot-1)" />
                <circle cx="18" cy="8" r="6" fill="var(--brand-dot-2)" />
                <circle cx="28" cy="8" r="6" fill="var(--brand-dot-3)" />
              </svg>
            </span>
            <h1 className="brand-name">CurtainCall</h1>
            <span className="brand-tag">Shared Watchlist</span>
          </div>
          {!loading && !notFound && !error && (
            <div className="shared-header-meta">
              <span className="group-count">
                {items.length} {items.length === 1 ? 'title' : 'titles'}
              </span>
              {formattedUpdated && (
                <span className="shared-updated">Updated {formattedUpdated}</span>
              )}
            </div>
          )}
        </div>
      </header>

      <div className="app-shell">
        <main className="main-content">
        {loading ? (
          <p className="card-meta">Loading shared watchlist…</p>
        ) : notFound ? (
          <div className="empty-state">
            <h3>Shared watchlist not found</h3>
            <p>This share link may be invalid or no longer available.</p>
          </div>
        ) : error ? (
          <div className="empty-state">
            <h3>Could not load shared watchlist</h3>
            <p>{error}</p>
            <button type="button" className="btn btn-primary" onClick={() => void loadShared()}>
              Retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="empty-state">
            <h3>This watchlist is empty</h3>
            <p>No titles have been added yet.</p>
          </div>
        ) : (
          <ol className="shared-list" aria-label="Shared watchlist ranked list">
            {items.map((item) => {
              const trimmedNotes = item.notes?.trim() ?? '';
              return (
                <li
                  key={`${item.mediaType}-${item.tmdbId}-${item.rank}`}
                  className="card shared-card"
                >
                  <div className="shared-card-layout">
                    <span className="rank-badge" aria-label={`Rank ${item.rank}`}>
                      #{item.rank}
                    </span>

                    <SharedThumbnail name={item.name} posterPath={item.posterPath} />

                    <div className="shared-card-body">
                      <div className="shared-card-title-row">
                        <h2 className="card-title">
                          <TmdbTitleLink
                            name={item.name}
                            mediaType={item.mediaType}
                            tmdbId={item.tmdbId}
                          />
                        </h2>
                        <span className={stateBadgeClass(item.state)}>
                          {formatStateLabel(item.state)}
                        </span>
                      </div>

                      <div className="shared-card-meta">
                        <span className="badge">
                          {item.mediaType === 'series' ? 'TV Series' : 'Movie'}
                        </span>
                        {item.releaseYear && <span>{item.releaseYear}</span>}
                        {item.mediaType === 'series' && item.seasonNumber !== null && (
                          <span>Season {item.seasonNumber}</span>
                        )}
                        {item.providerName && (
                          <SharedServiceBadge
                            name={item.providerName}
                            logoPath={item.providerLogoPath}
                          />
                        )}
                      </div>

                      {item.userRating !== null && (
                        <div className="shared-card-rating">
                          <ReadOnlyStarRating value={item.userRating} />
                        </div>
                      )}

                      {trimmedNotes.length > 0 && (
                        <p className="shared-card-notes">{trimmedNotes}</p>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </main>

        <footer className="app-footer">
          <span>
            This product uses the TMDB API but is not endorsed or certified by TMDB.
          </span>
          <span>US streaming watch provider data powered by JustWatch via TMDB.</span>
        </footer>
      </div>
    </div>
  );
}
