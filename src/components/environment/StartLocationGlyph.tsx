// Custom composer-bar glyph (16x16, currentColor) for the Local/machine pill.
export function LocalGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="2.5" y="3.5" width="11" height="8" rx="1.5" />
      <path d="M5 13h6" />
      <path d="M8 11.5V13" />
    </svg>
  );
}
