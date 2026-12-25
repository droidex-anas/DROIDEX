import { cn } from '../ui/cn';

/** A blank photo print, where a picture is gone or could not be loaded. */
export function MissingPicture({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      className={cn('shrink-0 drop-shadow-sm', className)}
    >
      <g transform="rotate(-4 16 16)">
        <rect
          x="5"
          y="2.5"
          width="22"
          height="27"
          rx="1.8"
          strokeWidth=".5"
          className="fill-surface stroke-text/15 dark:fill-text/70"
        />
        <rect
          x="7"
          y="4.5"
          width="18"
          height="19"
          rx=".8"
          className="fill-text/25 dark:fill-bg/80"
        />
        {/* The light across its gloss. */}
        <path d="M7 5.3q0-.8.8-.8H25L7 23.5Z" className="fill-surface/35 dark:fill-text/10" />
      </g>
    </svg>
  );
}
