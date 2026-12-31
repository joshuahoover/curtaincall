import { FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { WatchlistGroup } from '../domain/types';
import {
  type BatchRankEntry,
  computeBatchReorderedIds,
  computeQuickEdgeRankValue,
  parseSortRankInput,
} from '../domain/ordering';

interface WatchlistReorderModalProps {
  group: WatchlistGroup | null;
  globalOrderedIds: string[];
  initialFocusItemId: string | null;
  filterNote?: string;
  onClose: () => void;
  onApply: (groupLabel: string, orderedGlobalIds: string[]) => Promise<string | null>;
}

function buildInitialRanks(
  group: WatchlistGroup | null,
  globalIndexById: Map<string, number>,
): Record<string, string> {
  if (!group) return {};
  const next: Record<string, string> = {};
  for (let i = 0; i < group.items.length; i++) {
    const item = group.items[i]!;
    const globalIdx = globalIndexById.get(item.id);
    next[item.id] = String(
      globalIdx !== undefined ? globalIdx + 1 : (item.globalRank ?? i + 1),
    );
  }
  return next;
}

export function WatchlistReorderModal({
  group,
  globalOrderedIds,
  initialFocusItemId,
  filterNote,
  onClose,
  onApply,
}: WatchlistReorderModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const discardButtonRef = useRef<HTMLButtonElement | null>(null);
  const headingId = useId();
  const instructionsId = useId();
  const filterInputId = useId();
  const discardNoticeId = useId();

  const globalIndexById = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < globalOrderedIds.length; i++) {
      map.set(globalOrderedIds[i]!, i);
    }
    return map;
  }, [globalOrderedIds]);

  const [rankValues, setRankValues] = useState<Record<string, string>>(() =>
    buildInitialRanks(group, globalIndexById),
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [filterQuery, setFilterQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);

  const open = group !== null;
  const openGroupKey = group?.key ?? null;
  const latestGroupRef = useRef(group);
  const latestGlobalIndexRef = useRef(globalIndexById);
  latestGroupRef.current = group;
  latestGlobalIndexRef.current = globalIndexById;

  // Reset local draft state whenever a group modal opens or switches group
  useEffect(() => {
    if (!openGroupKey || !latestGroupRef.current) return;
    setRankValues(buildInitialRanks(latestGroupRef.current, latestGlobalIndexRef.current));
    setFieldErrors({});
    setFilterQuery('');
    setSaving(false);
    setSubmitError(null);
    setShowDiscardConfirm(false);
  }, [openGroupKey]);

  const allEntries: BatchRankEntry[] = useMemo(() => {
    if (!group) return [];
    return globalOrderedIds.map((id, originalIndex) => ({
      id,
      originalIndex,
      rawRank: rankValues[id] ?? String(originalIndex + 1),
    }));
  }, [group, globalOrderedIds, rankValues]);

  const editedCount = useMemo(() => {
    if (!group) return 0;
    let count = 0;
    for (let i = 0; i < group.items.length; i++) {
      const item = group.items[i]!;
      const startRank =
        (globalIndexById.get(item.id) ?? (item.globalRank ? item.globalRank - 1 : i)) + 1;
      const current = (rankValues[item.id] ?? String(startRank)).trim();
      if (current !== String(startRank)) {
        count += 1;
      }
    }
    return count;
  }, [group, globalIndexById, rankValues]);

  const hasDirtyEdits = editedCount > 0;

  const previewResult = useMemo(() => {
    if (!group || allEntries.length === 0) return null;
    return computeBatchReorderedIds(allEntries);
  }, [group, allEntries]);

  const dirtyRef = useRef(hasDirtyEdits);
  const savingRef = useRef(saving);
  useEffect(() => {
    dirtyRef.current = hasDirtyEdits;
  }, [hasDirtyEdits]);
  useEffect(() => {
    savingRef.current = saving;
  }, [saving]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
      if (initialFocusItemId) {
        window.requestAnimationFrame(() => {
          const targetInput = inputRefs.current.get(initialFocusItemId);
          if (targetInput) {
            targetInput.scrollIntoView({ block: 'center', inline: 'nearest' });
            targetInput.focus();
            targetInput.select();
          }
        });
      }
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, initialFocusItemId]);

  // Guard Esc / cancel when there are unsaved changes or a save is in flight
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const onCancel = (e: Event) => {
      if (savingRef.current) {
        e.preventDefault();
        return;
      }
      if (dirtyRef.current) {
        e.preventDefault();
        setShowDiscardConfirm(true);
        window.requestAnimationFrame(() => {
          discardButtonRef.current?.focus();
        });
      }
    };

    dialog.addEventListener('cancel', onCancel);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
    };
  }, []);

  // Native light-dismiss fallback when clean for browsers without <dialog closedby="any">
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
      if (pressedOutside && isOutside(e) && !dirtyRef.current && !savingRef.current) {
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

  const handleDialogClose = () => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
    }
    setShowDiscardConfirm(false);
    setSubmitError(null);
    onClose();
  };

  const requestClose = () => {
    if (saving) return;
    if (hasDirtyEdits) {
      setShowDiscardConfirm(true);
      window.requestAnimationFrame(() => {
        discardButtonRef.current?.focus();
      });
      return;
    }
    dialogRef.current?.close();
  };

  const handleDiscardAndClose = () => {
    setShowDiscardConfirm(false);
    dialogRef.current?.close();
  };

  const handleReset = () => {
    if (!group || saving) return;
    setRankValues(buildInitialRanks(group, globalIndexById));
    setFieldErrors({});
    setSubmitError(null);
    setShowDiscardConfirm(false);
  };

  const handleRankChange = (itemId: string, nextValue: string) => {
    setRankValues((prev) => ({ ...prev, [itemId]: nextValue }));
    setShowDiscardConfirm(false);
    setSubmitError(null);
    setFieldErrors((prev) => {
      if (!(itemId in prev)) return prev;
      const copy = { ...prev };
      delete copy[itemId];
      return copy;
    });
  };

  const handleRankBlur = (itemId: string, startRank: number) => {
    const raw = rankValues[itemId] ?? String(startRank);
    if (raw.trim() === String(startRank)) {
      return;
    }
    const parsed = parseSortRankInput(raw);
    if (!parsed.valid) {
      setFieldErrors((prev) => ({ ...prev, [itemId]: parsed.error }));
    }
  };

  const handleQuickEdge = (itemId: string, edge: 'top' | 'bottom') => {
    if (!group || saving) return;
    const nextRank = computeQuickEdgeRankValue(allEntries, itemId, edge);
    handleRankChange(itemId, nextRank);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!group || saving) return;

    const result = computeBatchReorderedIds(allEntries);
    if (!result.ok) {
      setFieldErrors(result.errors);
      setSubmitError('Fix the highlighted rank numbers before applying.');
      if (filterQuery.trim() !== '') {
        setFilterQuery('');
      }
      window.requestAnimationFrame(() => {
        const invalidEl = inputRefs.current.get(result.firstInvalidId);
        if (invalidEl) {
          invalidEl.scrollIntoView({ block: 'center', inline: 'nearest' });
          invalidEl.focus();
          invalidEl.select();
        }
      });
      return;
    }

    if (!result.changed) {
      dialogRef.current?.close();
      return;
    }

    setSaving(true);
    setSubmitError(null);
    try {
      const errorMessage = await onApply(group.label, result.orderedIds);
      if (errorMessage === null) {
        setShowDiscardConfirm(false);
        dialogRef.current?.close();
      } else {
        setSubmitError(errorMessage || 'Could not save the new order. Please try again.');
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to save custom order');
    } finally {
      setSaving(false);
    }
  };

  const normalizedFilter = filterQuery.trim().toLowerCase();
  const visibleEntries = useMemo(() => {
    if (!group) return [];
    return group.items
      .map((item, localIndex) => {
        const globalIndex =
          globalIndexById.get(item.id) ??
          (item.globalRank !== undefined ? item.globalRank - 1 : localIndex);
        return { item, globalRank: globalIndex + 1 };
      })
      .filter(({ item }) =>
        normalizedFilter ? item.name.toLowerCase().includes(normalizedFilter) : true,
      );
  }, [group, globalIndexById, normalizedFilter]);

  const groupCount = group?.items.length ?? 0;
  const globalCount = globalOrderedIds.length;
  const isSubsetOfGlobal = groupCount < globalCount;

  return (
    <dialog
      ref={dialogRef}
      className="reorder-dialog"
      aria-labelledby={headingId}
      aria-describedby={instructionsId}
      onClose={handleDialogClose}
      {...({ closedby: hasDirtyEdits ? 'none' : 'any' } as Record<string, string>)}
    >
      {group && (
        <>
          <div className="modal-header reorder-modal-header">
            <div className="reorder-modal-heading">
              <h1 id={headingId}>Reorder {group.label}</h1>
              <p id={instructionsId} className="reorder-modal-subtitle">
                Edit global rank numbers (1–{globalCount}, decimals like 2.5 work) or use Top /
                Bottom, then tap Apply Order.
                {filterNote ? ` ${filterNote}` : ''}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-sm reorder-close-btn"
              onClick={requestClose}
              disabled={saving}
              aria-label="Close reorder dialog"
            >
              ✕
            </button>
          </div>

          {groupCount >= 8 && (
            <search className="reorder-search" aria-label={`Filter titles in ${group.label}`}>
              <label htmlFor={filterInputId} className="visually-hidden">
                Filter titles in {group.label}
              </label>
              <input
                id={filterInputId}
                type="search"
                className="reorder-search-input"
                placeholder={`Filter ${groupCount} titles…`}
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
              {normalizedFilter && (
                <span className="reorder-search-count">
                  {visibleEntries.length} of {groupCount}
                </span>
              )}
            </search>
          )}

          <form
            className="reorder-form"
            aria-labelledby={headingId}
            onSubmit={(e) => void handleSubmit(e)}
            noValidate
          >
            {submitError && (
              <div className="status-banner error reorder-banner" role="alert">
                {submitError}
              </div>
            )}

            <div
              className={`reorder-discard-bar${showDiscardConfirm ? ' is-visible' : ''}`}
              aria-hidden={!showDiscardConfirm}
            >
              <span id={discardNoticeId} className="reorder-discard-text">
                Discard unsaved rank changes?
              </span>
              <div className="reorder-discard-actions">
                <button
                  ref={discardButtonRef}
                  type="button"
                  className="btn btn-sm btn-danger"
                  tabIndex={showDiscardConfirm ? 0 : -1}
                  aria-describedby={discardNoticeId}
                  onClick={handleDiscardAndClose}
                >
                  Discard
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  tabIndex={showDiscardConfirm ? 0 : -1}
                  onClick={() => setShowDiscardConfirm(false)}
                >
                  Keep editing
                </button>
              </div>
            </div>

            <div className="reorder-list-scroll">
              {visibleEntries.length === 0 ? (
                <p className="reorder-empty-filter">
                  No titles match &ldquo;{filterQuery.trim()}&rdquo;.{' '}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setFilterQuery('')}
                  >
                    Clear filter
                  </button>
                </p>
              ) : (
                <ol className="reorder-list">
                  {visibleEntries.map(({ item, globalRank }) => {
                    const rawRank = rankValues[item.id] ?? String(globalRank);
                    const isEdited = rawRank.trim() !== String(globalRank);
                    const fieldError = fieldErrors[item.id];
                    const previewIndex =
                      previewResult && previewResult.ok
                        ? previewResult.previewIndexById[item.id]
                        : undefined;
                    const previewRank =
                      previewIndex !== undefined ? previewIndex + 1 : undefined;
                    const willMove =
                      previewRank !== undefined && previewRank !== globalRank;
                    const isAtPreviewTop = previewIndex === 0;
                    const isAtPreviewBottom = previewIndex === globalCount - 1;
                    const inputId = `reorder-rank-${item.id}`;
                    const errorId = `reorder-err-${item.id}`;

                    return (
                      <li
                        key={item.id}
                        className={`reorder-row${isEdited ? ' is-edited' : ''}${fieldError ? ' is-invalid' : ''}`}
                      >
                        <div className="reorder-row-main">
                          <div className="reorder-input-wrap">
                            <label htmlFor={inputId} className="visually-hidden">
                              Global rank for {item.name}
                            </label>
                            <input
                              ref={(el) => {
                                if (el) {
                                  inputRefs.current.set(item.id, el);
                                } else {
                                  inputRefs.current.delete(item.id);
                                }
                              }}
                              id={inputId}
                              name={`rank-${item.id}`}
                              type="text"
                              inputMode="decimal"
                              enterKeyHint="done"
                              autoCorrect="off"
                              autoCapitalize="none"
                              spellCheck={false}
                              disabled={saving}
                              className="reorder-rank-input"
                              value={rawRank}
                              aria-invalid={fieldError ? 'true' : undefined}
                              aria-describedby={fieldError ? errorId : undefined}
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) => handleRankChange(item.id, e.target.value)}
                              onBlur={() => handleRankBlur(item.id, globalRank)}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing) return;
                              }}
                            />
                          </div>

                          <div className="reorder-row-info">
                            <div className="reorder-row-title-line">
                              <span className="reorder-row-title">{item.name}</span>
                              {willMove && (
                                <span
                                  className="reorder-preview-pill"
                                  aria-label={`Will move from global rank ${globalRank} to ${previewRank}`}
                                >
                                  #{globalRank} → #{previewRank}
                                </span>
                              )}
                            </div>
                            <div className="reorder-row-meta">
                              {item.mediaType === 'series'
                                ? `Series${item.seasonNumber ? ` · S${item.seasonNumber}` : ''}`
                                : 'Movie'}
                              {item.releaseYear ? ` · ${item.releaseYear}` : ''}
                              {` · Score ${item.score.score}`}
                            </div>
                          </div>

                          <div className="reorder-row-actions">
                            <button
                              type="button"
                              className="btn-icon-subtle"
                              disabled={saving || isAtPreviewTop}
                              aria-label={`Move ${item.name} to global rank #1`}
                              title="Move to #1 overall"
                              onClick={() => handleQuickEdge(item.id, 'top')}
                            >
                              <svg
                                width="16"
                                height="16"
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
                              disabled={saving || isAtPreviewBottom}
                              aria-label={`Move ${item.name} to bottom (global rank #${globalCount})`}
                              title={`Move to #${globalCount} overall`}
                              onClick={() => handleQuickEdge(item.id, 'bottom')}
                            >
                              <svg
                                width="16"
                                height="16"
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
                        </div>

                        {fieldError && (
                          <p id={errorId} className="reorder-field-error">
                            {fieldError}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            <div className="reorder-footer">
              <div className="reorder-footer-status">
                <span className="reorder-summary-text">
                  {editedCount > 0
                    ? `${editedCount} edited`
                    : isSubsetOfGlobal
                      ? `${groupCount} of ${globalCount} titles`
                      : `${globalCount} titles`}
                </span>
                {hasDirtyEdits && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={saving}
                    onClick={handleReset}
                  >
                    Reset
                  </button>
                )}
              </div>

              <div className="reorder-footer-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={saving}
                  onClick={requestClose}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? 'Applying…' : 'Apply Order'}
                </button>
              </div>
            </div>
          </form>
        </>
      )}
    </dialog>
  );
}
