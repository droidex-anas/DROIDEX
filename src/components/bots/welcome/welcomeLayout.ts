import { useLayoutEffect, useState, type RefObject } from 'react';

/** The stage the welcome is drawn for; a larger one enlarges everything alike. */
const DRAWN_FOR = { width: 1280, height: 800 };
const MAX_SCALE = 1.7;
/** From here down it takes its short sizes; the same line as Tailwind's `short:`. */
const SHORT = 720;
/** The bot takes no more of a narrow stage than this. */
const FACE_SHARE = 0.23;
/** How far out the furthest agent stands, and what it needs beside that. */
const REACH = 404;
const REACH_MARGIN = 78;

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
  /** How far to the sides there is room, as a share of what the agents like. */
  reach: number;
  actionTop: number;
}

/**
 * Where everything in the welcome stands on a stage this large. Nothing here
 * depends on the step, so the bot, the words and the button never move between
 * them. The intro film ends with the bot idle, on `--bg`, in `face`.
 */
function welcomeLayout(width: number, height: number): WelcomeLayout {
  const fit = Math.min(width / DRAWN_FOR.width, height / DRAWN_FOR.height);
  const scale = Math.min(MAX_SCALE, Math.max(1, fit));
  const drawnHeight = height / scale;
  const drawnWidth = width / scale;
  const short = height <= SHORT;
  const title = short ? TITLE.short : TITLE.tall;
  const gap = short ? { title: 8, scene: 12, action: 14 } : { title: 16, scene: 20, action: 32 };
  const tall = Math.max(148, 148 + (drawnHeight - 600) * 0.42);
  const size = Math.min(248, tall, Math.max(148, drawnWidth * FACE_SHARE));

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
    reach: Math.min(1, (drawnWidth / 2 - REACH_MARGIN) / REACH),
    actionTop: sceneTop + SCENE + gap.action,
  };
}

/** For the welcome on `stage`, or over the whole window. */
export function useWelcomeLayout(stage?: RefObject<HTMLElement | null>): WelcomeLayout {
  const [size, setSize] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  useLayoutEffect(() => {
    const element = stage?.current ?? document.documentElement;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      setSize((was) => (was.width === width && was.height === height ? was : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [stage]);
  return welcomeLayout(size.width, size.height);
}
