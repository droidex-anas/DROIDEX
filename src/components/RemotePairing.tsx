import { useEffect, useState } from 'react';
import { Copy } from '@droidex/icons';
import { CheckSwap } from '../features/remote/CheckSwap';
import { useRemoteQr } from '../features/remote/useRemoteQr';
import { Button } from './ui/Button';
import { cn } from './ui/cn';
import { Dialog, DialogActions, DialogBody, DialogTitle } from './ui/Dialog';
import { Input } from './ui/Field';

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
  onError,
}: {
  value: string;
  label: string;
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
      variant="ghost"
      size="sm"
      aria-label={label}
      className="touch-target"
      icon={
        <CheckSwap swapped={copied} checkClassName="size-icon-md">
          <Copy className="size-icon-md" aria-hidden="true" />
        </CheckSwap>
      }
      onClick={() => {
        void navigator.clipboard
          .writeText(value)
          .then(() => {
            setCopied(true);
          })
          .catch(() => {
            onError('Could not copy. Scan the code instead.');
          });
      }}
    />
  );
}

/** The pairing code a new device scans, inside the dialog Add a device opens. */
export function PairingCodeDialog({
  pairingUrl,
  onClose,
  setError,
}: {
  pairingUrl: string;
  onClose: () => void;
  setError: (message: string) => void;
}) {
  const qr = useRemoteQr(pairingUrl, setError);
  return (
    <Dialog size="confirm" onClose={onClose}>
      <DialogTitle>Pair a device</DialogTitle>
      <DialogBody className="flex flex-col items-center gap-4 pt-3">
        <QrTile image={qr} alt="Remote pairing QR" />
        <Input
          readOnly
          aria-label="Pairing link"
          className="self-stretch"
          value={pairingUrl}
          actions={<CopyButton value={pairingUrl} label="Copy pairing link" onError={setError} />}
        />
        <p className="self-start text-caption text-muted">
          Works while Remote is on. Each device still needs approval on this laptop.
        </p>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" className="-mr-3" onClick={onClose}>
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
}
