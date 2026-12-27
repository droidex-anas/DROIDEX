import { motion } from 'framer-motion';
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Backspace, PanelLeft } from '@droidex/icons';
import { cn } from '../../components/ui/cn';
import './scenes.css';

/**
 * Draws a scene at the size it was designed for and scales it as one picture to
 * the room it gets, so nothing inside it ever wraps differently.
 */
export function SceneScale({
  width,
  height,
  max,
  children,
}: {
  width: number;
  height: number;
  /** How far past its own size it may grow. */
  max: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const fit = () => {
      setScale(Math.min(max, box.clientWidth / width, box.clientHeight / height));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => {
      observer.disconnect();
    };
  }, [height, max, width]);
  return (
    <div ref={ref} className="grid size-full place-items-center overflow-hidden">
      <div className="relative" style={{ width: width * scale, height: height * scale }}>
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{ width, height, transform: `scale(${String(scale)})` }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** The Mac's menu bar with DROIDEX in front, across the top of the wallpaper. */
export function SceneMenuBar() {
  return (
    <div className="scene-menu-bar text-caption">
      <span className="font-semibold">DROIDEX</span>
      {['File', 'Edit', 'View', 'Window', 'Help'].map((menu) => (
        <span key={menu}>{menu}</span>
      ))}
      <span className="ml-auto flex items-center gap-3">
        <Battery className="h-3 w-auto" />
        <Wifi className="h-2.5 w-auto" />
        <span className="tabular-nums">9:41</span>
      </span>
    </div>
  );
}

/** A Mac window as DROIDEX opens it: the lights lie on the content, with no title bar of their own. */
export function SceneWindow({
  sidebar,
  title,
  className,
  style,
  children,
}: {
  /** Runs the window's full height, under the lights. */
  sidebar?: ReactNode;
  title?: ReactNode;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div className={cn('scene-window flex overflow-hidden', className)} style={style}>
      {sidebar && (
        <div className="flex w-48 shrink-0 flex-col bg-surface px-2 pt-12">{sidebar}</div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="scene-title flex shrink-0 items-center px-6 text-body-strong text-secondary">
          {title}
        </div>
        <div className="relative min-h-0 flex-1">{children}</div>
      </div>
      <div className="scene-lights">
        <span className="scene-light scene-light-close" />
        <span className="scene-light scene-light-minimize" />
        <span className="scene-light scene-light-zoom" />
        {sidebar && <PanelLeft className="ml-2 size-icon-md text-muted" />}
      </div>
    </div>
  );
}

// An iPhone Pro's body in its own points: a 402 by 874 screen inside 16 of bezel and metal.
const PHONE_WIDTH_PT = 434;

/** An iPhone, every part of it to scale at any width. Its height follows from the width. */
export function ScenePhone({
  width,
  className,
  style,
  children,
}: {
  width: number;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const pt = { '--pt': `${String(width / PHONE_WIDTH_PT)}px` } as CSSProperties;
  return (
    <div className={cn('scene-phone', className)} style={{ ...pt, ...style }}>
      <span className="scene-phone-button scene-phone-action" />
      <span className="scene-phone-button scene-phone-volume-up" />
      <span className="scene-phone-button scene-phone-volume-down" />
      <span className="scene-phone-button scene-phone-side" />
      <div className="scene-phone-body" />
      <div className="scene-phone-screen">
        {children}
        <div className="scene-status">
          <span>9:41</span>
          <span className="scene-status-icons">
            <Signal />
            <Wifi />
            <Battery />
          </span>
        </div>
        <span className="scene-home" />
        <span className="scene-island" />
      </div>
    </div>
  );
}

const KEYS = [
  ['1', ''],
  ['2', 'ABC'],
  ['3', 'DEF'],
  ['4', 'GHI'],
  ['5', 'JKL'],
  ['6', 'MNO'],
  ['7', 'PQRS'],
  ['8', 'TUV'],
  ['9', 'WXYZ'],
] as const;

/** The iPhone's number keyboard at the foot of a `ScenePhone`, typing by itself. */
export function SceneKeyboard({
  presses,
}: {
  /** Each key with when it goes down, in seconds from when the keyboard shows. */
  presses: readonly { key: string; at: number }[];
}) {
  const key = (digit: string, letters: string) => {
    const press = presses.find((each) => each.key === digit);
    return (
      <span key={digit} className="scene-key">
        {press && (
          <motion.span
            className="scene-key-press"
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, 1, 0] }}
            transition={{ duration: 0.28, times: [0, 0.2, 1], delay: press.at }}
          />
        )}
        {digit}
        <small>{letters}</small>
      </span>
    );
  };
  return (
    <div className="scene-keyboard">
      {KEYS.map(([digit, letters]) => key(digit, letters))}
      <span />
      {key('0', '')}
      <span className="scene-key-plain">
        <Backspace />
      </span>
    </div>
  );
}

// The system's own status glyphs, which the DROIDEX icon set has no part in.
function Signal() {
  return (
    <svg viewBox="0 0 19 12" fill="currentColor" aria-hidden="true">
      <rect y="8" width="3.2" height="4" rx="1" />
      <rect x="5.2" y="5.6" width="3.2" height="6.4" rx="1" />
      <rect x="10.4" y="2.9" width="3.2" height="9.1" rx="1" />
      <rect x="15.6" width="3.2" height="12" rx="1" />
    </svg>
  );
}

function Wifi({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 17 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      className={className}
      aria-hidden="true"
    >
      <path d="M1.2 4.4a10.4 10.4 0 0 1 14.6 0M4.1 7.4a6.3 6.3 0 0 1 8.8 0" />
      <path d="M8.5 12 6.2 9.6a3.3 3.3 0 0 1 4.6 0z" fill="currentColor" stroke="none" />
    </svg>
  );
}

function Battery({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 27 13" className={className} aria-hidden="true">
      <rect
        x="0.5"
        y="0.5"
        width="23.6"
        height="12"
        rx="3.8"
        fill="none"
        stroke="currentColor"
        opacity="0.4"
      />
      <path d="M25.4 4.5v4a2.2 2.2 0 0 0 0-4" fill="currentColor" opacity="0.5" />
      <rect x="2" y="2" width="20.6" height="9" rx="2.5" fill="currentColor" />
    </svg>
  );
}
