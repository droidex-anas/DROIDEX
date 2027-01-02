import { useEffect, useState } from 'react';
import { Copy, ExternalLink } from '@droidex/icons';
import type { RemoteState } from '../../packages/remote/src/desktop';
import { CheckSwap } from '../features/remote/CheckSwap';
import { remoteClientHost } from '../features/remote/remoteAddress';
import { useRemoteQr } from '../features/remote/useRemoteQr';
import { openExternal } from '../lib/onboarding';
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

/**
 * The one link to this laptop, under the switch that lets phones in: open it
 * here, copy it, or scan it with a phone. It carries the laptop's public key
 * fingerprint, so it pairs a new browser and reopens a paired one alike.
 */
export function RemoteLink({
  state,
  url,
  setError,
}: {
  state: RemoteState;
  url: string;
  setError: (message: string) => void;
}) {
  const qr = useRemoteQr(url, setError);
  return (
    <div className="flex items-center gap-6 px-4 pb-4 pt-1">
      <div className="flex min-w-0 flex-1 flex-col items-start">
        <h3 className="text-label text-muted">Your link</h3>
        <button
          type="button"
          title={url}
          className="mt-1 max-w-full truncate rounded-md text-heading text-primary underline-offset-4 hover:underline"
          onClick={() => {
            void openExternal(url);
          }}
        >
          {remoteClientHost(state)}/{state.profile.username}
        </button>
        <p className="mt-2 text-pretty text-body text-muted">
          Open it in any browser, or scan the code with your phone. A new device needs your
          authenticator code and your approval here.
        </p>
        <div className="mt-4 flex gap-2">
          <Button
            variant="primary"
            icon={ExternalLink}
            onClick={() => {
              void openExternal(url);
            }}
          >
            Open
          </Button>
          <CopyButton value={url} label="Copy link" showLabel onError={setError} />
        </div>
      </div>
      <div className="phone:hidden">
        <QrTile image={qr} alt="QR code of your Remote link" compact />
      </div>
    </div>
  );
}
