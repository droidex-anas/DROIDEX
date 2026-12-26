import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useState, type CSSProperties } from 'react';
import { ChevronDown } from '@droidex/icons';
import type { RemoteProfile } from '../../../packages/remote/src/desktop';
import { CopyButton, QrTile } from '../../components/RemotePairing';
import { Expand } from '../../components/transcript/primitives';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { TRANSITION } from '../../lib/motion';
import { ProfileAvatar, profileSeed } from '../profile/ProfileAvatar';
import { RemotePhone } from './RemoteFilm';
import { useRemoteQr } from './useRemoteQr';
import type { RemoteSetupSecret } from './useRemoteSetup';
import '../../components/ui/announcement.css';

// The avatar follows the typing once it pauses, so a fast typist sees one
// redraw rather than one per key.
function useSettled<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSettled(value);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [value, delayMs]);
  return settled;
}

/** Step 1: what is being claimed. The avatar is drawn from the username. */
export function IdentityPreview({ profile, host }: { profile: RemoteProfile; host: string }) {
  const seed = useSettled(profileSeed(profile), 120);
  const name = profile.displayName.trim();
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center justify-center px-4 text-center">
      <span className="grid">
        <AnimatePresence initial={false}>
          <motion.span
            key={seed}
            className="col-start-1 row-start-1"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={TRANSITION.quick}
          >
            <ProfileAvatar seed={seed} photo={profile.photo} size={96} />
          </motion.span>
        </AnimatePresence>
      </span>
      <span
        className={cn(
          'mt-2 max-w-full truncate text-body-strong',
          name ? 'text-primary' : 'text-muted',
        )}
      >
        {name || 'Your name'}
      </span>
      {/* The host gives way first, so a long address keeps both of its ends. */}
      <span className="mt-1 flex max-w-full rounded-full bg-active px-2 py-0.5 text-caption text-muted">
        <span className="min-w-0 truncate">{host}</span>
        <span className="shrink-0">/{profile.username || 'username'}</span>
      </span>
    </div>
  );
}

function groupedKey(secret: string): string {
  return (secret.replace(/\s+/g, '').match(/.{1,4}/g) ?? []).join(' ');
}

function SetupKey({ secret, onError }: { secret: string; onError: (message: string) => void }) {
  return (
    <div className="flex items-center gap-1">
      <span className="w-36 select-text font-mono text-code text-secondary">
        {groupedKey(secret)}
      </span>
      <CopyButton value={secret} label="Copy setup key" onError={onError} />
    </div>
  );
}

/**
 * Step 2: the code the authenticator app scans, and the same secret as text.
 * `stacked` is the narrow arrangement, where the preview is a band of fixed
 * height above the form: the tile is smaller and the key opens in a layer of
 * its own instead of growing the band.
 */
export function AuthenticatorPreview({
  secret,
  stacked,
  onRetry,
  onError,
}: {
  secret: RemoteSetupSecret;
  stacked: boolean;
  onRetry: () => void;
  onError: (message: string) => void;
}) {
  const setup = secret.status === 'ready' ? secret.setup : null;
  const qr = useRemoteQr(setup?.uri ?? '', onError);
  const [showKey, setShowKey] = useState(false);

  if (secret.status === 'failed') {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
        <p role="alert" className="text-caption text-danger">
          {secret.message}
        </p>
        {/* The zone is `elevated`, where the secondary button's own fill would vanish. */}
        <Button variant="raised" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }

  const disclosure = (
    <Button
      variant="ghost"
      size="sm"
      aria-expanded={showKey}
      disabled={!setup}
      className="touch-target"
      labelClassName="flex items-center gap-1"
      onClick={() => {
        setShowKey((shown) => !shown);
      }}
    >
      Can’t scan? Show the key
      <ChevronDown
        className={cn(
          'size-icon-sm shrink-0 transition-transform duration-quick ease-out',
          showKey && !stacked && 'rotate-180',
        )}
        aria-hidden="true"
      />
    </Button>
  );

  if (stacked) {
    return (
      <div className="flex flex-1 items-center justify-center gap-1 px-2">
        <QrTile image={qr} alt="Authenticator setup QR" compact />
        {disclosure}
        {showKey && setup && (
          <Dialog
            onClose={() => {
              setShowKey(false);
            }}
          >
            <DialogTitle>Setup key</DialogTitle>
            <DialogBody className="flex flex-col gap-3 pt-2">
              <p className="text-body text-secondary">
                Enter this key in your authenticator app instead of scanning the code.
              </p>
              <SetupKey secret={setup.secret} onError={onError} />
            </DialogBody>
            <DialogActions>
              <Button
                variant="ghost"
                className="-mr-3"
                onClick={() => {
                  setShowKey(false);
                }}
              >
                Done
              </Button>
            </DialogActions>
          </Dialog>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col items-center px-4 pt-4">
      <QrTile image={qr} alt="Authenticator setup QR" />
      <div className="mt-2">{disclosure}</div>
      <Expand open={showKey}>
        {setup && <SetupKey secret={setup.secret} onError={onError} />}
      </Expand>
    </div>
  );
}

/** Step 3: what turning Remote on gives, a chat on the phone itself. */
export function PhonePreview() {
  return (
    <div
      inert
      aria-hidden="true"
      className="announcement-sky relative flex flex-1 justify-center overflow-hidden"
      style={{ '--sky': 'var(--presence-teal)', aspectRatio: 'auto' } as CSSProperties}
    >
      <RemotePhone className="mt-8 shrink-0" />
    </div>
  );
}
