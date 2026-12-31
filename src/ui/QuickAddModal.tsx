import { FormEvent, KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { formatFinaleVerb } from '../domain/dates';
import type { SearchResult, TitlePreview } from '../domain/types';
import { api } from './api';
import { TmdbTitleLink } from './TmdbTitleLink';
import { useTitleSearch } from './useTitleSearch';

interface QuickAddModalProps {
  open: boolean;
  onClose: () => void;
  onAdded: () => void;
}

export function QuickAddModal({ open, onClose, onAdded }: QuickAddModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const headingId = useId();
  const searchInputId = useId();
  const listboxId = useId();

  const [preview, setPreview] = useState<TitlePreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState<number>(-1);

  const {
    query,
    setQuery,
    results,
    searching,
    hasSearched,
    searchedQuery,
    error: searchError,
    setError: setSearchError,
    searchNow,
    reset: resetSearch,
  } = useTitleSearch({ enabled: open && !preview, limit: 8 });

  useEffect(() => {
    setActiveIndex(-1);
  }, [results]);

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
    setActionError(null);
    setSearchError(null);
    onClose();
  };

  const handleSearchSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (query.trim().length < 2) return;
    setActionError(null);
    setPreview(null);
    await searchNow();
  };

  const handlePreview = async (item: SearchResult) => {
    setLoadingPreview(true);
    setActionError(null);
    try {
      const res = await api.previewTitle(item.mediaType, item.tmdbId);
      setPreview(res.preview);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Preview failed');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || preview || results.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? results.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && activeIndex >= 0 && activeIndex < results.length) {
      e.preventDefault();
      const selected = results[activeIndex];
      if (selected) {
        void handlePreview(selected);
      }
    } else if (e.key === 'Escape' && activeIndex >= 0) {
      e.preventDefault();
      e.stopPropagation();
      setActiveIndex(-1);
    }
  };

  const handleSave = async () => {
    if (!preview) return;
    setSaving(true);
    setActionError(null);
    try {
      await api.addToWatchlist({
        tmdb_id: preview.tmdbId,
        media_type: preview.mediaType,
        notes: notes.trim() || undefined,
      });
      resetSearch();
      setPreview(null);
      setNotes('');
      onAdded();
      dialogRef.current?.close();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save title');
    } finally {
      setSaving(false);
    }
  };

  const displayError = actionError ?? searchError;
  const showSuggestions = !preview && results.length > 0;
  const activeOptionId =
    showSuggestions && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined;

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
        <form className="form-row" onSubmit={(e) => void handleSearchSubmit(e)}>
          <label htmlFor={searchInputId} className="visually-hidden">
            Search TV series or movies
          </label>
          <input
            id={searchInputId}
            type="search"
            style={{ flex: 1 }}
            placeholder="Start typing a TV series or movie…"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={showSuggestions}
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (preview) setPreview(null);
              if (actionError) setActionError(null);
            }}
            onKeyDown={handleInputKeyDown}
            autoFocus
            required
            minLength={2}
          />
          <button type="submit" className="btn btn-primary" disabled={searching}>
            {searching ? 'Searching…' : 'Search'}
          </button>
        </form>

        {displayError && (
          <div className="status-banner error" role="alert">
            {displayError}
          </div>
        )}

        {loadingPreview && <p className="card-meta">Loading US service &amp; season dates…</p>}

        {preview && (
          <div className="preview-box">
            <div>
              <strong>
                <TmdbTitleLink
                  name={preview.name}
                  mediaType={preview.mediaType}
                  tmdbId={preview.tmdbId}
                />
              </strong>{' '}
              <span className="card-meta">
                ({preview.mediaType === 'series' ? 'Series' : 'Movie'}
                {preview.releaseYear ? ` · ${preview.releaseYear}` : ''})
              </span>
            </div>

            {preview.season && (
              <div className="badge-row">
                <span className="badge badge-ok">
                  Season {preview.season.seasonNumber} · {preview.season.dateConfidence}
                  {preview.season.finaleDate
                    ? ` · ${formatFinaleVerb(preview.season.finaleDate, { capitalize: true })} ${preview.season.finaleDate}`
                    : ''}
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

        {!preview && (
          <div className="visually-hidden" role="status" aria-live="polite">
            {searching
              ? 'Searching titles…'
              : hasSearched && results.length > 0
                ? `${results.length} suggestions found`
                : hasSearched && results.length === 0
                  ? `No titles found for ${searchedQuery}`
                  : ''}
          </div>
        )}

        {showSuggestions && (
          <div
            id={listboxId}
            className="source-list"
            role="listbox"
            aria-label="Title suggestions"
          >
            {results.map((r, idx) => {
              const isSelected = idx === activeIndex;
              return (
                <button
                  key={`${r.mediaType}-${r.tmdbId}`}
                  id={`${listboxId}-opt-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`search-result-item search-result-btn${isSelected ? ' active' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => void handlePreview(r)}
                >
                  <div className="search-result-info">
                    <strong>{r.name}</strong>
                    <div className="card-meta">
                      {r.mediaType === 'series' ? 'Series' : 'Movie'}
                      {r.releaseYear ? ` · ${r.releaseYear}` : ''}
                      {r.voteAverage ? ` · TMDB ${r.voteAverage.toFixed(1)}` : ''}
                    </div>
                  </div>
                  <span className="btn btn-sm">Preview</span>
                </button>
              );
            })}
          </div>
        )}

        {!preview &&
          !searching &&
          hasSearched &&
          results.length === 0 &&
          !displayError && (
            <div className="empty-state" style={{ padding: '20px 16px' }}>
              <p style={{ margin: 0 }}>
                No matching titles found for &ldquo;{searchedQuery}&rdquo;. Try fewer words or
                check the spelling.
              </p>
            </div>
          )}
      </div>
    </dialog>
  );
}
