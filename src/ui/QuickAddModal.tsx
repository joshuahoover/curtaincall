import { FormEvent, useEffect, useId, useRef, useState } from 'react';
import type { SearchResult, TitlePreview } from '../domain/types';
import { api } from './api';

interface QuickAddModalProps {
  open: boolean;
  onClose: () => void;
  onAdded: () => void;
}

export function QuickAddModal({ open, onClose, onAdded }: QuickAddModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const headingId = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [preview, setPreview] = useState<TitlePreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Native light-dismiss fallback for browsers without <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
    };

    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const handleClose = () => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
    }
    setError(null);
    onClose();
  };

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (query.trim().length < 2) return;
    setSearching(true);
    setError(null);
    setPreview(null);
    try {
      const res = await api.searchTitles(query.trim());
      setResults(res.results);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSearching(false);
    }
  };

  const handlePreview = async (item: SearchResult) => {
    setLoadingPreview(true);
    setError(null);
    try {
      const res = await api.previewTitle(item.mediaType, item.tmdbId);
      setPreview(res.preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview failed');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleSave = async () => {
    if (!preview) return;
    setSaving(true);
    setError(null);
    try {
      await api.addToWatchlist({
        tmdb_id: preview.tmdbId,
        media_type: preview.mediaType,
        notes: notes.trim() || undefined,
      });
      setQuery('');
      setResults([]);
      setPreview(null);
      setNotes('');
      onAdded();
      dialogRef.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save title');
    } finally {
      setSaving(false);
    }
  };

  // Spread closedby="any" for progressive native light-dismiss
  const closedByProps = { closedby: 'any' } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={headingId}
      onClose={handleClose}
      {...closedByProps}
    >
      <div className="modal-header">
        <h1 id={headingId}>Quick Add Title</h1>
        <form method="dialog">
          <button type="submit" className="btn btn-sm" value="cancel">
            Close
          </button>
        </form>
      </div>

      <div className="modal-body">
        <form className="form-row" onSubmit={(e) => void handleSearch(e)}>
          <input
            type="search"
            style={{ flex: 1 }}
            placeholder="Search TV series or movies on TMDB…"
            aria-label="Search titles"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
            required
            minLength={2}
          />
          <button type="submit" className="btn btn-primary" disabled={searching}>
            {searching ? 'Searching…' : 'Search'}
          </button>
        </form>

        {error && (
          <div className="status-banner error" role="alert">
            {error}
          </div>
        )}

        {loadingPreview && <p className="card-meta">Loading US service & season dates…</p>}

        {preview && (
          <div className="preview-box">
            <div>
              <strong>{preview.name}</strong>{' '}
              <span className="card-meta">
                ({preview.mediaType === 'series' ? 'Series' : 'Movie'}
                {preview.releaseYear ? ` · ${preview.releaseYear}` : ''})
              </span>
            </div>

            {preview.season && (
              <div className="badge-row">
                <span className="badge badge-ok">
                  Season {preview.season.seasonNumber} · {preview.season.dateConfidence}
                  {preview.season.finaleDate ? ` · Ends ${preview.season.finaleDate}` : ''}
                </span>
                {preview.season.partSummary && (
                  <span className="badge badge-warn">{preview.season.partSummary}</span>
                )}
              </div>
            )}

            <div className="badge-row">
              {preview.providers.length === 0 ? (
                <span className="badge">No US streaming providers found</span>
              ) : (
                preview.providers
                  .filter((p) => p.monetizationType !== 'rent_buy_excluded')
                  .map((p) => (
                    <span
                      key={`${p.tmdbProviderId}-${p.monetizationType}`}
                      className={
                        p.monetizationType === 'add_on_channel'
                          ? 'badge badge-warn'
                          : 'badge badge-info'
                      }
                    >
                      {p.name}
                      {p.monetizationType === 'add_on_channel' ? ' (Add-on)' : ''}
                    </span>
                  ))
              )}
            </div>

            <textarea
              rows={2}
              placeholder="Optional note (e.g. heard on The Watch podcast)"
              aria-label="Watchlist notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />

            <div className="form-row" style={{ marginBottom: 0 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? 'Saving…' : 'Add to Watchlist'}
              </button>
              <button type="button" className="btn" onClick={() => setPreview(null)}>
                Back to results
              </button>
            </div>
          </div>
        )}

        {!preview && results.length > 0 && (
          <div className="source-list">
            {results.slice(0, 8).map((r) => (
              <div className="search-result-item" key={`${r.mediaType}-${r.tmdbId}`}>
                <div>
                  <strong>{r.name}</strong>
                  <div className="card-meta">
                    {r.mediaType === 'series' ? 'Series' : 'Movie'}
                    {r.releaseYear ? ` · ${r.releaseYear}` : ''}
                    {r.voteAverage ? ` · TMDB ${r.voteAverage.toFixed(1)}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handlePreview(r)}
                >
                  Preview
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </dialog>
  );
}
