export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 64 64" width={size} height={size} fill="none" focusable="false">
        <defs>
          <clipPath id="cc-brand-clip">
            <rect x="6" y="8" width="52" height="48" rx="11" />
          </clipPath>
        </defs>
        <g clipPath="url(#cc-brand-clip)">
          <rect x="6" y="8" width="52" height="48" fill="var(--brand-stage)" />
          <path
            d="M6 8H28V15C24 27 19.5 39.5 15 56H6V8Z"
            fill="var(--brand-curtain)"
          />
          <path
            d="M58 8H36V15C40 27 44.5 39.5 49 56H58V8Z"
            fill="var(--brand-curtain)"
          />
          <path
            d="M6 16.5C15 22.5 23 22.5 32 15C41 22.5 49 22.5 58 16.5V8H6V16.5Z"
            fill="var(--brand-curtain-deep)"
          />
          <path
            d="M23.5 38.5L29.5 44.5L41.5 30.5"
            stroke="var(--brand-check)"
            strokeWidth="5.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      </svg>
    </span>
  );
}
