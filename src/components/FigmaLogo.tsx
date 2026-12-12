// Figma's own five-colour mark, for the places DROIDEX connects to Figma. The
// board's rail keeps the monochrome `Figma` icon, like the rest of its tools.

export function FigmaLogo({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={(size * 38) / 57}
      height={size}
      viewBox="0 0 38 57"
      className="shrink-0"
      aria-hidden
    >
      <path d="M19 28.5a9.5 9.5 0 1 1 19 0 9.5 9.5 0 0 1-19 0z" fill="#1ABCFE" />
      <path d="M0 47.5A9.5 9.5 0 0 1 9.5 38H19v9.5a9.5 9.5 0 1 1-19 0z" fill="#0ACF83" />
      <path d="M19 0v19h9.5a9.5 9.5 0 1 0 0-19H19z" fill="#FF7262" />
      <path d="M0 9.5A9.5 9.5 0 0 0 9.5 19H19V0H9.5A9.5 9.5 0 0 0 0 9.5z" fill="#F24E1E" />
      <path d="M0 28.5A9.5 9.5 0 0 0 9.5 38H19V19H9.5A9.5 9.5 0 0 0 0 28.5z" fill="#A259FF" />
    </svg>
  );
}
