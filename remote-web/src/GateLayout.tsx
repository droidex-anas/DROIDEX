import { MotionConfig, motion } from 'framer-motion';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Lock } from '@droidex/icons';
import { BrandMark } from '../../src/components/BrandMark';
import { Button, type ButtonProps } from '../../src/components/ui/Button';
import { cn } from '../../src/components/ui/cn';
import { ProfileAura } from '../../src/features/profile/ProfileAura';
import { readKnownProfile } from '../../src/features/profile/knownProfile';
import { ProfileAvatar, profileSeed } from '../../src/features/profile/ProfileAvatar';
import { RemoteScene, type RemoteSceneKind } from '../../src/features/remote/RemoteScene';
import '../../src/components/ui/announcement.css';
import { currentDeviceName } from './deviceName';
import './gates.css';

const SKY = { '--sky': 'var(--presence-teal)' } as CSSProperties;

export const EASE_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1];

/** The brand lockup at the top of every Remote and public profile screen. */
export function GateHeader({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <header className="remote-gate-top flex shrink-0 items-center justify-between gap-4 px-6 pb-2">
      <p className="flex items-center gap-2">
        <BrandMark size={13} className="text-primary" />
        <span className="text-label text-muted">{label}</span>
      </p>
      {children}
    </header>
  );
}

/** A gate's action: as wide as its form, and as tall as a thumb on a phone. */
export function GateButton({ className, ...rest }: ButtonProps) {
  return <Button {...rest} className={cn('w-full phone:h-control-touch', className)} />;
}

/**
 * The full-screen frame for every Remote screen shown before, or instead of,
 * the app. At desk width the words stand on the left and the other device they
 * are about fills the right, as in first-run setup. On a phone the picture
 * moves on top, and what you tap sits at the bottom, by the thumb (gates.css).
 */
export function GateLayout({
  label = 'Remote',
  handle,
  scene,
  action,
  footer,
  children,
}: {
  label?: string;
  /** The laptop this browser opens, shown so nobody unlocks the wrong one. */
  handle?: string;
  scene?: RemoteSceneKind;
  /** A quiet way out, across from the brand. */
  action?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const device = useDeviceName();
  return (
    <MotionConfig reducedMotion="user">
      <motion.main
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.22, ease: EASE_OUT }}
        data-scene={scene}
        className="remote-gate fixed inset-0 z-tooltip bg-bg text-primary"
      >
        <div className="remote-gate-frame">
          <GateHeader label={label}>{action}</GateHeader>
          {scene && (
            <div
              className="remote-gate-stage announcement-sky relative overflow-hidden rounded-lg"
              style={SKY}
            >
              <RemoteScene kind={scene} handle={handle ?? ''} device={device} />
            </div>
          )}
          <div className="remote-gate-body">
            {handle && <GateLaptop handle={handle} />}
            {children}
          </div>
          <footer className="remote-gate-bottom remote-gate-footer flex items-center gap-1.5 text-caption text-muted">
            {footer ?? (
              <>
                <Lock className="size-icon-sm" aria-hidden="true" />
                End-to-end encrypted to your laptop
              </>
            )}
          </footer>
        </div>
      </motion.main>
    </MotionConfig>
  );
}

function useDeviceName(): string {
  const [name, setName] = useState('');
  useEffect(() => {
    void currentDeviceName().then(setName);
  }, []);
  return name;
}

function GateLaptop({ handle }: { handle: string }) {
  const seed = profileSeed({ username: handle, displayName: '' });
  const [photo] = useState(() => {
    const known = readKnownProfile();
    return known?.username === handle ? known.photo : undefined;
  });
  return (
    <div className="remote-gate-laptop">
      <ProfileAura seed={seed} />
      <div className="relative">
        <ProfileAvatar seed={seed} photo={photo} size={56} />
      </div>
      <p className="relative min-w-0 truncate text-body-strong text-secondary">@{handle}</p>
    </div>
  );
}

/**
 * One gate screen: a headline, one line, then the single thing to do. Keyed
 * by its caller, so a change of screen cross-fades.
 */
export function GateScreen({
  title,
  line,
  children,
}: {
  title: string;
  line: ReactNode;
  children?: ReactNode;
}) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }}
      transition={{ duration: 0.24, ease: EASE_OUT }}
      // Its field and action rise above the phone's keyboard as it comes up.
      data-keyboard-motion="avoid"
      className="remote-gate-screen"
    >
      <div className="flex flex-col gap-2">
        <h1 className="text-balance text-headline text-primary">{title}</h1>
        <p className="text-pretty text-body text-secondary">{line}</p>
      </div>
      {children}
    </motion.section>
  );
}
