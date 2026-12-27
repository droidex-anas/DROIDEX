import { useEffect, useRef, useState, type ComponentProps, type CSSProperties } from 'react';
import { motion } from 'framer-motion';
import { ArrowUp } from '@droidex/icons';
import { Button } from '../../../ui/Button';
import { pushEscapeLayer } from '../../../ui/escapeStack';
import { useWelcomeLayout, type WelcomeLayout } from '../welcomeLayout';
import { useFilmSound } from './useFilmSound';

/** In the order they play. The film stops at `send` and `merge`, looping, until you press. */
const CLIPS = ['to-send', 'send', 'to-merge', 'merge', 'to-end'] as const;
const PRESSES_ITSELF_MS = 5000;

const FILES = import.meta.glob<string>('./clips/*.webm', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
});

// Everything below is in pixels of the picture. The part a 16:9 window shows is
// 1080 high, and there is as much again to spare as a 4:3 window needs.
const PICTURE = { width: 1920, height: 1440, seen: 1080 };
/** Where the bot stands in the last frame: the middle of its square, and its size. */
const LAST_FACE = { x: 960, y: 663, size: 348 };
const SEND = { left: 1603.5, top: 911.4, width: 32, height: 32, scale: 4.29 };
const MERGE = { left: 764, top: 1044, width: 64, height: 32, scale: 3 };

/** Fills the window by the part that must be seen, and never lifts off its bottom edge. */
function inWindow(): string {
  const { innerWidth, innerHeight } = window;
  const scale = Math.min(innerWidth / PICTURE.width, innerHeight / PICTURE.seen);
  const left = (innerWidth - PICTURE.width * scale) / 2;
  const spare = innerHeight - PICTURE.height * scale;
  return moveTo(left, Math.max(spare / 2, spare), scale);
}

/** Brings the last frame's bot to where the first step has it. */
function onFace({ size, top, across }: WelcomeLayout['face']): string {
  const scale = size / LAST_FACE.size;
  return moveTo(
    window.innerWidth * across - LAST_FACE.x * scale,
    top + size / 2 - LAST_FACE.y * scale,
    scale,
  );
}

function moveTo(x: number, y: number, scale: number): string {
  return `translate(${String(x)}px, ${String(y)}px) scale(${String(scale)})`;
}

/**
 * How the bot came to join your team, up to its place in the first step. You do
 * the two things in it that you do for real: send the text, and press Merge.
 */
export default function WelcomeFilm({
  landed,
  onLanded,
  onOver,
}: {
  /** The bot stands where the first step has it, and that step is beneath. */
  landed: boolean;
  onLanded: () => void;
  onOver: () => void;
}) {
  const { face } = useWelcomeLayout();
  const [at, setAt] = useState(0);
  const givesWay = useStepBotDrawn(landed);
  const videos = useRef<(HTMLVideoElement | null)[]>([]);
  const { muted, hush, play } = useFilmSound();
  const clip = CLIPS[at];
  const waiting = clip === 'send' || clip === 'merge';
  const press = () => {
    setAt(at + 1);
  };

  useEffect(() => pushEscapeLayer(onOver), [onOver]);

  useEffect(() => {
    // Leaving the film cuts play() short, which is no failure.
    videos.current[at]?.play().catch(() => undefined);
    if (!waiting) return;
    const timer = setTimeout(() => {
      setAt(at + 1);
    }, PRESSES_ITSELF_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [at, waiting]);

  const theme = document.documentElement.dataset.theme ?? 'dark';
  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Meet your bot"
      className="absolute inset-0 overflow-hidden bg-bg"
      inert={landed}
      initial={false}
      animate={{ opacity: givesWay ? 0 : 1 }}
      transition={{ duration: 0.2 }}
      onAnimationComplete={() => {
        if (givesWay) onOver();
      }}
    >
      <header data-electron-drag-region className="window-strip" />
      <div
        className="bot-film"
        data-ending={clip === 'to-end' || undefined}
        style={{ transform: clip === 'to-end' ? onFace(face) : inWindow() }}
      >
        {CLIPS.map((name, index) => (
          <video
            key={name}
            ref={(video) => {
              videos.current[index] = video;
            }}
            src={FILES[`./clips/${theme}-${name}.webm`]}
            data-shown={index === at || undefined}
            loop={name === 'send' || name === 'merge'}
            muted
            playsInline
            preload="auto"
            aria-hidden="true"
            onPlaying={(event) => {
              void play('music', event.currentTarget);
              void play(name, event.currentTarget);
            }}
            onEnded={index === CLIPS.length - 1 ? onLanded : press}
            onError={onOver}
            onTransitionEnd={(event) => {
              // Faded out: a looping clip would play on unseen.
              if (index !== at) event.currentTarget.pause();
            }}
          />
        ))}
        <FilmButton
          shown={clip === 'send'}
          place={SEND}
          variant="primary"
          shape="round"
          icon={ArrowUp}
          aria-label="Send"
          onClick={press}
        />
        <FilmButton shown={clip === 'merge'} place={MERGE} variant="success" onClick={press}>
          Merge
        </FilmButton>
      </div>
      {!landed && (
        <div className="absolute bottom-3 right-3 flex">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              hush(!muted);
            }}
          >
            {muted ? 'Unmute' : 'Mute'}
          </Button>
          <Button variant="ghost" size="sm" onClick={onOver}>
            Skip intro
          </Button>
        </div>
      )}
    </motion.div>
  );
}

/** The step's bot is blank until its pictures are decoded, and only then gets a face. */
function useStepBotDrawn(watching: boolean): boolean {
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    if (!watching) return;
    let frame = requestAnimationFrame(function look() {
      if (document.querySelector('.bot-welcome-face .bot-look')) setDrawn(true);
      else frame = requestAnimationFrame(look);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [watching]);
  return drawn;
}

/** The app's own button, exactly where the picture leaves room for it, and as large. */
function FilmButton({
  shown,
  place,
  ...button
}: { shown: boolean; place: CSSProperties } & ComponentProps<typeof Button>) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (shown) ref.current?.focus({ preventScroll: true });
  }, [shown]);
  return (
    <div className="bot-film-button" style={place} data-shown={shown || undefined} inert={!shown}>
      <Button ref={ref} {...button} />
    </div>
  );
}
