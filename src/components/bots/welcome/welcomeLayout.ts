import { useSyncExternalStore } from 'react';

/** The window the welcome is drawn for; a larger one enlarges everything alike. */
const DRAWN_FOR = { width: 1280, height: 800 };
const MAX_SCALE = 1.7;
/** From here down it takes its short sizes; the same line as Tailwind's `short:`. */
const SHORT_WINDOW = 720;

const TITLE_BAR = 36;
const TITLE = { tall: 52, short: 36 };
const SPEECH = 40;
const SPEECH_TAIL = 9;
/** Ears and hats rise this far above the face's square, as a share of its size. */
const HEADROOM = 0.3;
/** A body ends this far above the bottom of its square. */
const FOOTROOM = 0.075;
const SCENE = 200;
const ACTION = 36;

export interface WelcomeLayout {
  /** The bot's square, in px: centred across the window, `top` down from its top edge. */
  face: { size: number; top: number };
  /** How much larger than drawn everything but the face is. The rest is in drawn px. */
  scale: number;
  titleTop: number;
  speechTop: number;
  sceneTop: number;
  /** How far above the scene the bot's feet are, for what stands beside it. */
  feet: number;
  actionTop: number;
}

/**
 * Where everything in the welcome stands in a window this large. Nothing here
 * depends on the step, so the bot, the words and the button never move between
 * them. The intro film ends with the bot idle, on `--bg`, in `face`.
 */
function welcomeLayout(width: number, height: number): WelcomeLayout {
  const fit = Math.min(width / DRAWN_FOR.width, height / DRAWN_FOR.height);
  const scale = Math.min(MAX_SCALE, Math.max(1, fit));
  const drawnHeight = height / scale;
  const short = height <= SHORT_WINDOW;
  const title = short ? TITLE.short : TITLE.tall;
  const gap = short ? { title: 8, scene: 12, action: 14 } : { title: 16, scene: 20, action: 32 };
  const size = Math.min(248, Math.max(148, 148 + (drawnHeight - 600) * 0.42));

  const overFace = title + gap.title + SPEECH + SPEECH_TAIL + size * HEADROOM;
  const total = overFace + size + gap.scene + SCENE + gap.action + ACTION;
  const titleTop = Math.round(TITLE_BAR + (drawnHeight - TITLE_BAR - total) / 2);
  const faceTop = titleTop + overFace;
  const sceneTop = Math.round(faceTop + size + gap.scene);
  return {
    face: { size: Math.round(size * scale), top: Math.round(faceTop * scale) },
    scale,
    titleTop,
    speechTop: titleTop + title + gap.title,
    sceneTop,
    feet: Math.round(gap.scene + size * FOOTROOM),
    actionTop: sceneTop + SCENE + gap.action,
  };
}

function subscribe(listener: () => void): () => void {
  window.addEventListener('resize', listener);
  return () => {
    window.removeEventListener('resize', listener);
  };
}

export function useWelcomeLayout(): WelcomeLayout {
  const width = useSyncExternalStore(subscribe, () => window.innerWidth);
  const height = useSyncExternalStore(subscribe, () => window.innerHeight);
  return welcomeLayout(width, height);
}
