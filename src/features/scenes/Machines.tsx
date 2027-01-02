import { useId, type ReactNode } from 'react';
import { cn } from '../../components/ui/cn';
import keyboard from './art/keyboard.svg';
import './machines.css';

/** How far two machines are: one waits for the other, the other is there and asks, or they are linked. */
export type LinkStage = 'waiting' | 'asking' | 'linked';

/** The sky behind the machines. It is a picture: the words beside it say the same. */
export function Horizon({
  stage,
  wide = false,
  children,
}: {
  stage: LinkStage;
  /** Across a page's card, and not a dialog. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      aria-hidden="true"
      inert
      data-stage={stage}
      className={cn('horizon select-none', wide && 'horizon-wide')}
    >
      <div className="horizon-sky" />
      <div className="horizon-sky horizon-sky-both" />
      <div className="horizon-stage">{children}</div>
    </div>
  );
}

/** DROIDEX itself, as it opens or with a finished chat. Without either the screen is off. */
function Screen({ shows }: { shows: 'new' | 'chat' | null }) {
  return (
    <div className="machine-screen">
      <div className={cn('machine-app', shows === 'new' && 'machine-app-shown')} />
      <div
        className={cn('machine-app machine-app-chat', shows === 'chat' && 'machine-app-shown')}
      />
    </div>
  );
}

/** This computer, on the left of every picture. */
export function MacBook({ shows }: { shows: 'new' | 'chat' }) {
  return (
    <div className="macbook">
      <div className="macbook-lid">
        <Screen shows={shows} />
      </div>
      <div className="macbook-hinge" />
      <div className="macbook-deck">
        <img src={keyboard} alt="" />
      </div>
    </div>
  );
}

/** Another computer. Its screen comes on once it is heard from. */
export function Display({ stage }: { stage: LinkStage }) {
  const id = useId();
  return (
    <div className="display">
      <div className="display-panel">
        <Screen shows={stage === 'waiting' ? null : 'new'} />
      </div>
      <svg className="display-stand" viewBox="0 0 92 38">
        <defs>
          <linearGradient id={`${id}neck`}>
            <stop stopColor="var(--metal-edge)" />
            <stop offset="0.2" stopColor="var(--metal-bright)" />
            <stop offset="0.75" stopColor="var(--metal)" />
            <stop offset="1" stopColor="var(--metal-edge)" />
          </linearGradient>
          <linearGradient id={`${id}shade`} x2="0" y2="1">
            <stop stopOpacity="0.55" />
            <stop offset="0.5" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path
          d="M14 24h64l10 8.5c1 .9.5 1.7-.8 1.7H4.8c-1.3 0-1.8-.8-.8-1.7z"
          fill="var(--metal-bright)"
        />
        <path
          d="M3.9 33.4h84.2c0 1.6-.7 2.2-1.9 2.2H5.8c-1.2 0-1.9-.6-1.9-2.2z"
          fill="var(--metal-edge)"
        />
        <path d="M30 0h32v27H30z" fill={`url(#${id}neck)`} />
        <path d="M30 0h32v27H30z" fill={`url(#${id}shade)`} />
      </svg>
    </div>
  );
}

// Apple's mark as it lies on the lid, seen from the same place as the rest.
const APPLE =
  'M60.2 26C59 26 57.2 25.4 55.4 25.4 52.9 25.4 50.6 26.1 49.2 27.1 46.5 29.1 48.4 32.2 50.9 33.9 52.1 34.7 53.6 35.7 55.6 35.6 57.5 35.6 58.3 35.1 60.6 35.1 62.9 35.1 63.6 35.6 65.6 35.6 67.7 35.6 69 34.8 70.2 33.9 71.6 32.9 72.2 32 72.2 31.9 72.2 31.9 68.2 31.3 68.1 29.2 68 27.5 71.1 26.7 71.2 26.7 69.4 25.5 66.8 25.4 65.8 25.4 63.4 25.3 61.3 26 60.2 26ZM64.3 24.3C65.3 23.8 66 23 65.8 22.3 64.3 22.3 62.6 22.7 61.5 23.2 60.6 23.7 59.7 24.5 60 25.2 61.6 25.3 63.3 24.9 64.3 24.3';

/** A worker: a Mac mini, projected from its real measures. Its light is on once it is linked. */
export function MacMini({ stage, width }: { stage: LinkStage; width?: number }) {
  const id = useId();
  return (
    <svg className="mac-mini" data-stage={stage} width={width} viewBox="0 0 120 100">
      <defs>
        <linearGradient id={`${id}body`}>
          <stop stopColor="var(--metal-edge)" />
          <stop offset="0.055" stopColor="var(--metal-bright)" />
          <stop offset="0.13" stopColor="var(--metal-shade)" />
          <stop offset="0.3" stopColor="var(--metal)" />
          <stop offset="0.7" stopColor="var(--metal)" />
          <stop offset="0.87" stopColor="var(--metal-shade)" />
          <stop offset="0.945" stopColor="var(--metal-bright)" />
          <stop offset="1" stopColor="var(--metal-edge)" />
        </linearGradient>
        <linearGradient id={`${id}top`} x1="0.1" y1="0" x2="0.6" y2="1">
          <stop stopColor="var(--metal-top)" />
          <stop offset="1" stopColor="var(--metal-top-far)" />
        </linearGradient>
        <filter id={`${id}cast`} x="-20%" y="-200%" width="140%" height="500%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
        <filter id={`${id}glow`} x="-200%" y="-200%" width="500%" height="500%">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
      </defs>
      <ellipse cx="60" cy="88" rx="52" ry="6" fill="var(--cast)" filter={`url(#${id}cast)`} />
      <path
        d="M2.5 42.5 4.4 74.9C3.1 82.7 14.2 89.2 29.3 89.2H90.7C105.8 89.2 116.9 82.7 115.6 74.9L117.5 42.5Z"
        fill={`url(#${id}body)`}
      />
      <path
        d="M2.5 42.5C1.1 49.8 12.6 55.9 28.2 55.9H91.8C107.4 55.9 118.9 49.8 117.5 42.5L112.5 16.2C111.4 10.5 99.9 6 86.8 6H33.2C20.1 6 8.6 10.5 7.5 16.2Z"
        fill={`url(#${id}top)`}
        stroke="var(--metal-rim)"
        strokeWidth="0.7"
      />
      <path d={APPLE} fill="var(--metal-mark)" />
      <rect x="23.9" y="73.8" width="2.8" height="6.9" rx="1.4" fill="var(--glass)" />
      <rect x="38" y="73.8" width="2.8" height="6.9" rx="1.4" fill="var(--glass)" />
      <ellipse cx="93.5" cy="77.3" rx="1.9" ry="1.6" fill="var(--glass)" />
      <ellipse cx="82.3" cy="77.3" rx="0.8" ry="0.7" fill="var(--metal-edge)" />
      <g className="mac-mini-light">
        <circle cx="82.3" cy="77.3" r="4" opacity="0.55" filter={`url(#${id}glow)`} />
        <ellipse cx="82.3" cy="77.3" rx="0.8" ry="0.7" />
      </g>
    </svg>
  );
}
