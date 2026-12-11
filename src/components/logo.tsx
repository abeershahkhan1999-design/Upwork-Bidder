// Qualix wordmark, redrawn as vector from the brand logo so it stays sharp
// at any size and works on white: purple Q mark, "ualix" in ink, and the
// purple square dot on the i. "Scout" sits beside it as the product name.

export const BRAND_PURPLE = "#6f6afc";

export function QualixMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden focusable="false" style={{ display: "block", flexShrink: 0 }}>
      <path
        className="mark-stroke"
        pathLength={100}
        d="M27 43.5H12A7.5 7.5 0 0 1 4.5 36V12A7.5 7.5 0 0 1 12 4.5h24A7.5 7.5 0 0 1 43.5 12v15.5"
        fill="none"
        stroke={BRAND_PURPLE}
        strokeWidth="7"
      />
      <path className="mark-tail" d="M21 29h9.5l17 17H37.5z" fill={BRAND_PURPLE} />
    </svg>
  );
}

export function Logo({ size = 26, product = true }: { size?: number; product?: boolean }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 12 }}>
      <span className="wordmark" style={{ fontSize: size }} role="img" aria-label="Qualix">
        <QualixMark size={Math.round(size * 0.78)} />
        <span className="wordmark-text" aria-hidden>
          ual
          <span className="wordmark-i">
            ı<span className="wordmark-dot" />
          </span>
          x
        </span>
      </span>
      {product && <span className="product-name">Scout</span>}
    </span>
  );
}
