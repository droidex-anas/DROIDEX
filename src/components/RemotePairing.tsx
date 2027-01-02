import { useEffect, useState } from 'react';
import { Copy } from '@droidex/icons';
import { CheckSwap } from '../features/remote/CheckSwap';
import { Button } from './ui/Button';
import { cn } from './ui/cn';

// The QR sits on a white tile so it scans in either theme; the tile is the
// quiet zone, so it needs no border. Until the image arrives the same box is a
// skeleton, never an empty white tile.
export function QrTile({
  image,
  alt,
  compact = false,
}: {
  image: string;
  alt: string;
  /** The smaller tile that fits the phone's preview band. */
  compact?: boolean;
}) {
  const box = compact ? 'size-36' : 'size-48';
  if (!image) {
    return (
      <div
        role="status"
        aria-label="Preparing code"
        className={cn(
          box,
          'shrink-0 animate-pulse rounded-lg bg-active motion-reduce:animate-none',
        )}
      />
    );
  }
  return (
    <div className={cn(box, 'shrink-0 rounded-lg bg-qr-tile p-3')}>
      <img src={image} alt={alt} className="droid-rise size-full" />
    </div>
  );
}

export function CopyButton({
  value,
  label,
  showLabel = false,
  onError,
}: {
  value: string;
  label: string;
  showLabel?: boolean;
  onError: (message: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => {
      setCopied(false);
    }, 1200);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [copied]);
  return (
    <Button
      variant={showLabel ? undefined : 'ghost'}
      size={showLabel ? undefined : 'sm'}
      aria-label={label}
      className="touch-target"
      icon={
        <CheckSwap swapped={copied} checkClassName="size-icon-md">
          <Copy className="size-icon-md" aria-hidden="true" />
        </CheckSwap>
      }
      onClick={() => {
        navigator.clipboard.writeText(value).then(
          () => {
            setCopied(true);
          },
          () => {
            onError('Could not copy. Scan the code instead.');
          },
        );
      }}
    >
      {showLabel ? label : null}
    </Button>
  );
}
