import { type CSSProperties, useCallback, useEffect, useId, useRef, useState } from 'react';

interface StarRatingProps {
  value: number | null;
  disabled?: boolean;
  label: string;
  onChange: (rating: number | null) => void;
}

function formatRatingText(val: number): string {
  if (val <= 0) return 'Not rated';
  return val === 1 ? '1 out of 5 stars' : `${val} out of 5 stars`;
}

function formatRatingShort(val: number): string {
  return Number.isInteger(val) ? `${val}.0` : String(val);
}

export function StarRating({ value, disabled = false, label, onChange }: StarRatingProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isPointerDraggingRef = useRef(false);
  const committedValue = value ?? 0;
  const [draftValue, setDraftValue] = useState<number>(committedValue);
  const draftValueRef = useRef<number>(committedValue);

  useEffect(() => {
    if (!isPointerDraggingRef.current) {
      setDraftValue(committedValue);
      draftValueRef.current = committedValue;
    }
  }, [committedValue]);

  const clearPreview = useCallback(() => {
    inputRef.current?.style.removeProperty('--pointer-x');
  }, []);

  useEffect(() => {
    window.addEventListener('blur', clearPreview);
    return () => {
      window.removeEventListener('blur', clearPreview);
    };
  }, [clearPreview]);

  const commit = useCallback(
    (nextVal: number) => {
      const normalized = nextVal <= 0 ? null : nextVal;
      if (normalized !== value) {
        onChange(normalized);
      }
    },
    [onChange, value],
  );

  const handlePointerMove = (e: React.PointerEvent<HTMLInputElement>) => {
    if (e.pointerType === 'touch' || disabled) return;
    const el = e.currentTarget;
    const { left, right, width } = el.getBoundingClientRect();
    if (width <= 0) return;
    const x = getComputedStyle(el).direction === 'rtl' ? right - e.clientX : e.clientX - left;
    el.style.setProperty('--pointer-x', String(Math.min(1, Math.max(0, x / width))));
  };

  const handlePointerDown = () => {
    isPointerDraggingRef.current = true;
  };

  const handlePointerEnd = () => {
    if (!isPointerDraggingRef.current) return;
    isPointerDraggingRef.current = false;
    clearPreview();
    commit(draftValueRef.current);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    clearPreview();
    const nextVal = Number(e.target.value);
    setDraftValue(nextVal);
    draftValueRef.current = nextVal;
    if (!isPointerDraggingRef.current) {
      commit(nextVal);
    }
  };

  const handleClear = () => {
    clearPreview();
    setDraftValue(0);
    draftValueRef.current = 0;
    commit(0);
    inputRef.current?.focus();
  };

  const ratingStyle = {
    '--min': 0,
    '--max': 5,
    '--step': 0.5,
    '--control-value': draftValue,
  } as CSSProperties;

  return (
    <div className="star-rating">
      <div className="star-rating-track-wrap">
        <input
          ref={inputRef}
          id={id}
          type="range"
          className="rating"
          min={0}
          max={5}
          step={0.5}
          value={draftValue}
          disabled={disabled}
          aria-label={label}
          aria-valuetext={formatRatingText(draftValue)}
          style={ratingStyle}
          onPointerMove={handlePointerMove}
          onPointerLeave={clearPreview}
          onPointerCancel={handlePointerEnd}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerEnd}
          onBlur={clearPreview}
          onChange={handleChange}
        />
      </div>
      {draftValue > 0 ? (
        <>
          <output htmlFor={id} className="star-rating-value" aria-hidden="true">
            {formatRatingShort(draftValue)}
          </output>
          <button
            type="button"
            className="btn-icon-subtle star-rating-clear"
            disabled={disabled}
            aria-label={`Clear ${label.toLowerCase()}`}
            title="Clear rating"
            onClick={handleClear}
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
        </>
      ) : (
        <span className="star-rating-empty-hint" aria-hidden="true">
          Rate
        </span>
      )}
    </div>
  );
}
