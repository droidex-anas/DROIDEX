import { MotionConfig, motion } from 'framer-motion';
import type { ReactNode } from 'react';
import { Lock } from '@droidex/icons';
import { BrandMark } from '../../src/components/BrandMark';
import { Button, type ButtonProps } from '../../src/components/ui/Button';
import { cn } from '../../src/components/ui/cn';
import { ProfileAvatar, profileSeed } from '../../src/features/profile/ProfileAvatar';
import { JourneySteps } from '../../src/features/remote/RemoteJourney';
import './gates.css';

export const EASE_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1];

const JOURNEY = ['Pair', 'Code', 'Allow'] as const;

/** Where a browser is on its way in; past the last step means connected. */
export type GateStep = 0 | 1 | 2 | 3;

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
 * the app. The laptop and the steps stay put while the words change. When the
 * visible height is short, as with the keyboard up, the laptop and footer step
 * aside so the field and its action stay in view (index.css).
 */
export function GateLayout({
  label = 'Remote',
  handle,
  step,
  footer,
  children,
}: {
  label?: string;
  /** The laptop this browser opens, shown so nobody unlocks the wrong one. */
  handle?: string;
  /** Left out on screens that sit outside the journey, such as offline. */
  step?: GateStep;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <MotionConfig reducedMotion="user">
      <motion.main
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.22, ease: EASE_OUT }}
        className="remote-gate fixed inset-0 z-tooltip flex flex-col overflow-y-auto bg-bg text-primary"
      >
        <GateHeader label={label} />
        <div className="remote-gate-body mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-10">
          {handle && (
            <div className="remote-gate-laptop flex items-center gap-3">
              <ProfileAvatar seed={profileSeed({ username: handle, displayName: '' })} size={44} />
              <div className="min-w-0">
                <p className="truncate text-body-strong text-primary">@{handle}</p>
                <p className="text-caption text-muted">Your laptop</p>
              </div>
            </div>
          )}
          {step !== undefined && (
            <JourneySteps label="Connecting this browser" steps={JOURNEY} current={step} />
          )}
          {children}
        </div>
        <footer className="remote-gate-bottom remote-gate-footer flex shrink-0 items-center justify-center gap-1.5 px-6 text-caption text-muted">
          {footer ?? (
            <>
              <Lock className="size-icon-sm" aria-hidden="true" />
              End-to-end encrypted to your laptop
            </>
          )}
        </footer>
      </motion.main>
    </MotionConfig>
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
      className="flex flex-col gap-6"
    >
      <div className="flex flex-col gap-2">
        <h1 className="text-balance text-headline text-primary">{title}</h1>
        <p className="text-pretty text-body text-secondary">{line}</p>
      </div>
      {children}
    </motion.section>
  );
}
