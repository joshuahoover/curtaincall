import { useCallback, useEffect, useId, useRef, useState } from 'react';

interface StarRatingProps {
  value: number | null;
  disabled?: boolean;
  label: string;
  onChange: (rating: number | null) => void;
}

const STAR_PATH =
  'M12 2.75l2.85 5.77 6.37.93-4.61 4.49 1.09 6.34L12 17.28l-5.7 3 1.09-6.34-4.61-4.49 6.37-.93L12 2.75z';

function StarRow({ filled }: { filled: boolean }) {
  return (
    <span className={filled ? 'star-rating-layer star-rating-filled' : 'star-rating-layer star-rating-empty'}>
      {[0, 1, 2, 3, 4].map((index) => (
        <svg
          key={index}
          viewBox="0 0 24 24"
          className="star-rating-icon"
          aria-hidden="true"
        >
          <path
            d={STAR_PATH}
            fill={filled ? 'currentColor' : 'none'}
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
        </svg>
      ))}
    </span>
  );
}

function formatRatingText(val: number): string {
  if (val <= 0) return 'Not rated';
  return val === 1 ? '1 out of 5 stars' : `${val} out of 5 stars`;
}

function formatRatingShort(val: number): string {
  return Number.isInteger(val) ? `${val}.0` : String(val);
}

function computeHalfStarFromPointer(el: HTMLElement, clientX: number): number {
  const { left, right, width } = el.getBoundingClientRect();
  if (width <= 0) return 0.5;
  const isRtl = getComputedStyle(el).direction === 'rtl';
  const offset = isRtl ? right - clientX : clientX - left;
  const fraction = Math.min(1, Math.max(0, offset / width));
  if (fraction <= 0) return 0.5;
  return Math.min(5, Math.max(0.5, Math.ceil(fraction * 10) / 2));
}

export function ReadOnlyStarRating({ value }: { value: number }) {
  const clamped = Math.min(5, Math.max(0, value));
  const fillPercent = `${(clamped / 5) * 100}%`;
  return (
    <div
      className="star-rating star-rating-readonly"
      role="img"
      aria-label={`Rated ${formatRatingText(clamped)}`}
    >
      <div className="star-rating-control">
        <StarRow filled={false} />
        <div className="star-rating-fill-clip" style={{ width: fillPercent }} aria-hidden="true">
          <StarRow filled />
        </div>
      </div>
      <span className="star-rating-value" aria-hidden="true">
        {formatRatingShort(clamped)}
      </span>
    </div>
  );
}

export function StarRating({ value, disabled = false, label, onChange }: StarRatingProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pointerActiveRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);
  const pointerRatingRef = useRef<number | null>(null);
  const suppressNativeChangeRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const [hoverRating, setHoverRating] = useState<number | null>(null);
  const committedValue = value ?? 0;
  const displayValue = hoverRating ?? committedValue;
  const fillPercent = `${(Math.min(5, Math.max(0, displayValue)) / 5) * 100}%`;

  const clearSuppressTimer = useCallback(() => {
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
    }
  }, []);

  const scheduleSuppressRelease = useCallback(() => {
    clearSuppressTimer();
    suppressTimerRef.current = window.setTimeout(() => {
      suppressNativeChangeRef.current = false;
      suppressTimerRef.current = null;
    }, 0);
  }, [clearSuppressTimer]);

  useEffect(() => clearSuppressTimer, [clearSuppressTimer]);

  const releaseCaptureSafely = (el: HTMLInputElement, pointerId: number | null) => {
    if (pointerId === null) return;
    try {
      if (el.hasPointerCapture(pointerId)) {
        el.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore if pointer capture is unsupported or already released
    }
  };

  const commit = useCallback(
    (nextVal: number | null) => {
      if (nextVal !== value) {
        onChange(nextVal);
      }
    },
    [onChange, value],
  );

  const handlePointerMove = (e: React.PointerEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.pointerType === 'touch' && !pointerActiveRef.current) return;
    if (pointerActiveRef.current && pointerIdRef.current !== e.pointerId) return;
    const next = computeHalfStarFromPointer(e.currentTarget, e.clientX);
    setHoverRating(next);
    if (pointerActiveRef.current) {
      pointerRatingRef.current = next;
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (pointerActiveRef.current) return;
    clearSuppressTimer();
    pointerActiveRef.current = true;
    pointerIdRef.current = e.pointerId;
    suppressNativeChangeRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }
    const next = computeHalfStarFromPointer(e.currentTarget, e.clientX);
    pointerRatingRef.current = next;
    setHoverRating(next);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLInputElement>) => {
    if (!pointerActiveRef.current || pointerIdRef.current !== e.pointerId) return;
    const next = pointerRatingRef.current;
    releaseCaptureSafely(e.currentTarget, pointerIdRef.current);
    pointerActiveRef.current = false;
    pointerIdRef.current = null;
    pointerRatingRef.current = null;
    setHoverRating(null);
    scheduleSuppressRelease();
    if (next !== null) {
      // Match Letterboxd: pressing the currently selected rating clears it
      commit(next === value ? null : next);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLInputElement>) => {
    if (pointerIdRef.current !== null && e.pointerId !== pointerIdRef.current) return;
    releaseCaptureSafely(e.currentTarget, pointerIdRef.current);
    pointerActiveRef.current = false;
    pointerIdRef.current = null;
    pointerRatingRef.current = null;
    setHoverRating(null);
    scheduleSuppressRelease();
  };

  const handlePointerLeave = () => {
    if (pointerActiveRef.current) return;
    setHoverRating(null);
  };

  const handleBlur = () => {
    if (pointerActiveRef.current && inputRef.current) {
      releaseCaptureSafely(inputRef.current, pointerIdRef.current);
      pointerActiveRef.current = false;
      pointerIdRef.current = null;
      pointerRatingRef.current = null;
      scheduleSuppressRelease();
    }
    setHoverRating(null);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // Ignore trailing native range snapping from pointer clicks; our pointer handler commits exact half-stars
    if (pointerActiveRef.current || suppressNativeChangeRef.current) return;
    const raw = Number(e.target.value);
    commit(raw <= 0 ? null : raw);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      commit(null);
    }
  };

  const handleClear = () => {
    setHoverRating(null);
    commit(null);
    inputRef.current?.focus();
  };

  const canClear = committedValue > 0;

  return (
    <div className="star-rating">
      <div className="star-rating-control" data-disabled={disabled ? '' : undefined}>
        <StarRow filled={false} />
        <div className="star-rating-fill-clip" style={{ width: fillPercent }} aria-hidden="true">
          <StarRow filled />
        </div>
        <input
          ref={inputRef}
          id={id}
          type="range"
          className="star-rating-input"
          min={0}
          max={5}
          step={0.5}
          value={committedValue}
          disabled={disabled}
          aria-label={label}
          aria-valuetext={formatRatingText(committedValue)}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onPointerLeave={handlePointerLeave}
          onBlur={handleBlur}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
        />
      </div>
      <output
        htmlFor={id}
        className={`star-rating-value${displayValue > 0 ? '' : ' is-empty'}`}
        aria-hidden="true"
      >
        {displayValue > 0 ? formatRatingShort(displayValue) : '0.0'}
      </output>
      <button
        type="button"
        className={`btn-icon-subtle star-rating-clear${canClear ? '' : ' is-empty'}`}
        disabled={disabled || !canClear}
        tabIndex={canClear ? undefined : -1}
        aria-hidden={canClear ? undefined : true}
        aria-label={`Clear ${label.toLowerCase()}`}
        title="Clear rating"
        onClick={handleClear}
      >
        <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
          <path
            d="M4 4l8 8M12 4l-8 8"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  );
}
