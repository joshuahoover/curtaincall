import { useCallback, useEffect, useState } from 'react';
import { formatFinaleVerb } from '../domain/dates';
import type { InboxItem } from '../domain/types';
import { api } from './api';
import { TmdbTitleLink } from './TmdbTitleLink';

interface InboxViewProps {
  refreshSignal: number;
  onApproved: () => void;
}

export function InboxView({ refreshSignal, onApproved }: InboxViewProps) {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadInbox = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getInbox('pending');
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load inbox');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox, refreshSignal]);

  const handleDecision = async (id: string, decision: 'approved' | 'dismissed') => {
    setBusyId(id);
    setError(null);
    try {
      await api.decideInbox(id, decision);
      await loadInbox();
      if (decision === 'approved') {
        onApproved();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section aria-label="Suggested from sources inbox">
      <div className="view-subheader">
        <span className="view-subheader-summary">
          {loading
            ? 'Inbox'
            : `${items.length} pending ${items.length === 1 ? 'suggestion' : 'suggestions'}`}
        </span>
      </div>

      {error && (
        <div className="status-banner error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <p className="card-meta">Loading inbox…</p>
      ) : error && items.length === 0 ? (
        <div className="empty-state">
          <h3>Could not load inbox</h3>
          <p>There was a problem fetching your inbox. Please try again.</p>
          <button type="button" className="btn btn-primary" onClick={() => void loadInbox()}>
            Retry
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <h3>No pending suggestions</h3>
          <p>
            Configure RSS/Atom feeds or web URLs in Settings and run a refresh to discover titles
            mentioned by your sources.
          </p>
        </div>
      ) : (
        <div className="card-grid">
          {items.map((item) => {
            const isBusy = busyId === item.id;
            return (
              <article className="card" key={item.id}>
                <div className="card-top">
                  <div>
                    <h3 className="card-title">
                      <TmdbTitleLink
                        name={item.title.name}
                        mediaType={item.title.mediaType}
                        tmdbId={item.title.tmdbId}
                      />
                    </h3>
                    <div className="card-subtitle">
                      {item.title.mediaType === 'series'
                        ? `Series${item.season ? ` · Season ${item.season.seasonNumber}` : ''}`
                        : 'Movie'}
                      {item.title.releaseYear ? ` · ${item.title.releaseYear}` : ''}
                    </div>
                  </div>
                  <span className="score-pill">{item.score.score}</span>
                </div>

                <div className="badge-row">
                  <span className="badge badge-info">{item.sourceName}</span>
                  {item.season?.finaleDate && (
                    <span className="badge badge-ok">
                      {formatFinaleVerb(item.season.finaleDate, { capitalize: true })}{' '}
                      {item.season.finaleDate} ({item.season.dateConfidence})
                    </span>
                  )}
                  {item.season?.partSummary && (
                    <span className="badge badge-warn">{item.season.partSummary}</span>
                  )}
                  {item.availability.map((a) => (
                    <span className="badge" key={`${a.providerId}-${a.monetizationType}`}>
                      {a.providerName}
                    </span>
                  ))}
                </div>

                <p className="card-meta" style={{ margin: 0 }}>
                  {item.shortAttribution}
                </p>

                <div className="card-meta">
                  Source:{' '}
                  <a href={item.itemUrl} target="_blank" rel="noopener noreferrer">
                    {item.itemTitle}
                  </a>
                </div>

                <details className="score-details">
                  <summary>Score breakdown</summary>
                  <ul>
                    {item.score.reasons.map((r, idx) => (
                      <li key={idx}>
                        <strong>{r.delta >= 0 ? `+${r.delta}` : r.delta}</strong>: {r.detail}
                      </li>
                    ))}
                  </ul>
                </details>

                <div className="card-controls">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={isBusy}
                    onClick={() => void handleDecision(item.id, 'approved')}
                  >
                    Approve to Watchlist
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isBusy}
                    onClick={() => void handleDecision(item.id, 'dismissed')}
                  >
                    Dismiss
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
